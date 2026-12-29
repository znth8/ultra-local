import path from "node:path";
import { resolveLocalAssetPath, validateVideoProject } from "./video-project.js";

function seconds(value) {
  return Number(value).toFixed(3);
}

/**
 * Compile a validated project into a deterministic FFmpeg argv plan.
 * Only typed edit parameters are accepted; callers cannot inject arbitrary filters or shell text.
 */
export function buildFfmpegRenderPlan(project, resolvedAssets, outputPath, options = {}) {
  const validation = validateVideoProject(project);
  if (!validation.valid) {
    const error = new Error("Video project is invalid.");
    error.code = "INVALID_VIDEO_PROJECT";
    error.issues = validation.issues;
    throw error;
  }
  if (!resolvedAssets || typeof resolvedAssets !== "object" || Array.isArray(resolvedAssets)) {
    throw new TypeError("resolvedAssets must map asset IDs to absolute local paths.");
  }
  const destination = resolveLocalAssetPath(outputPath, "outputPath");
  const crf = options.crf ?? 18;
  const preset = options.preset ?? "medium";
  const allowedPresets = new Set(["ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow"]);
  const threads = options.threads ?? 0;
  const decoderThreads = options.decoderThreads ?? threads;
  const filterThreads = options.filterThreads ?? threads;
  if (!Number.isInteger(threads) || threads < 0 || threads > 64) throw new RangeError("threads must be an integer from 0 to 64; zero selects FFmpeg automatic threading.");
  if (!Number.isInteger(decoderThreads) || decoderThreads < 0 || decoderThreads > 64) throw new RangeError("decoderThreads must be an integer from 0 to 64; zero selects FFmpeg automatic threading.");
  if (!Number.isInteger(filterThreads) || filterThreads < 0 || filterThreads > 64) throw new RangeError("filterThreads must be an integer from 0 to 64; zero selects FFmpeg automatic threading.");
  if (!Number.isInteger(crf) || crf < 0 || crf > 51) throw new RangeError("crf must be an integer from 0 to 51.");
  if (!allowedPresets.has(preset)) throw new RangeError("preset must be a supported x264 speed preset.");
  if (options.overwrite !== undefined && typeof options.overwrite !== "boolean") throw new TypeError("overwrite must be a boolean.");
  if (options.ffmpegPath !== undefined && (typeof options.ffmpegPath !== "string" || options.ffmpegPath.trim() === "")) throw new TypeError("ffmpegPath must be a non-empty executable name or path.");
  const videoTrack = project.timeline.tracks.find((track) => track.type === "video");
  const audioTracks = project.timeline.tracks.filter((track) => track.type === "audio");
  const inputs = [];
  const graph = [];
  const videoLabels = [];
  const args = ["-hide_banner", "-nostdin"];

  const addInput = (item, inputType) => {
    const assetPath = resolveLocalAssetPath(resolvedAssets[item.asset_id], `resolved asset ${item.asset_id}`);
    if (assetPath === destination) throw new Error("Output path must not overwrite a source asset.");
    const duration = item.end_seconds - item.start_seconds;
    if (inputType === "image") {
      args.push("-loop", "1", "-framerate", "1", "-t", "1", "-i", assetPath);
    } else {
      args.push("-ss", seconds(item.start_seconds), "-t", seconds(duration));
      if (decoderThreads > 0) args.push("-threads", String(decoderThreads));
      args.push("-i", assetPath);
    }
    const index = inputs.length;
    inputs.push({ asset_id: item.asset_id, input_type: inputType, path: assetPath, source_start_seconds: item.start_seconds, source_end_seconds: item.end_seconds });
    return index;
  };

  videoTrack.items.forEach((item, index) => {
    const mediaType = item.media_type ?? "video";
    const inputIndex = addInput(item, mediaType === "image" ? "image" : "video");
    const width = project.output.width;
    const height = project.output.height;
    const fit = item.fit ?? "contain";
    const scale = fit === "cover"
      ? `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`
      : `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`;
    const label = `v${index}`;
    const duration = item.end_seconds - item.start_seconds;
    if (mediaType === "image") {
      const frameCount = Math.max(1, Math.round(duration * project.output.fps));
      const motion = item.motion ?? "none";
      const zoom = motion === "slow_zoom_in" ? "min(zoom+0.001,1.12)" : "1";
      graph.push(`[${inputIndex}:v:0]${scale},zoompan=z='${zoom}':d=${frameCount}:s=${width}x${height}:fps=${seconds(project.output.fps)},setsar=1,format=yuv420p[${label}]`);
    } else {
      graph.push(`[${inputIndex}:v:0]trim=duration=${seconds(duration)},setpts=PTS-STARTPTS,${scale},fps=${seconds(project.output.fps)},setsar=1,format=yuv420p[${label}]`);
    }
    videoLabels.push(`[${label}]`);
  });
  graph.push(`${videoLabels.join("")}concat=n=${videoLabels.length}:v=1:a=0[outv]`);

  let audioLabel = null;
  if (audioTracks.length > 0) {
    const labels = [];
    audioTracks.forEach((track, trackIndex) => {
      track.items.forEach((item, itemIndex) => {
        const inputIndex = addInput(item, "audio");
        const label = `a${trackIndex}_${itemIndex}`;
        const gain = item.gain ?? 1;
        graph.push(`[${inputIndex}:a:0]atrim=duration=${seconds(validation.duration_seconds)},asetpts=PTS-STARTPTS,volume=${seconds(gain)}[${label}]`);
        labels.push(`[${label}]`);
      });
    });
    if (labels.length === 1) {
      audioLabel = labels[0];
    } else {
      graph.push(`${labels.join("")}amix=inputs=${labels.length}:duration=longest:dropout_transition=0,atrim=duration=${seconds(validation.duration_seconds)}[outa]`);
      audioLabel = "[outa]";
    }
  }

  const output = project.output;
  const videoCodec = output.container === "webm" ? "libvpx-vp9" : "libx264";
  const audioCodec = output.container === "webm" ? "libopus" : "aac";
  if (filterThreads > 0) args.push("-filter_complex_threads", String(filterThreads));
  args.push("-filter_complex", graph.join(";"), "-map", "[outv]");
  if (audioLabel) args.push("-map", audioLabel, "-c:a", audioCodec, "-b:a", "192k");
  else args.push("-an");
  args.push("-c:v", videoCodec, "-threads:v", String(threads), "-r", seconds(output.fps), "-pix_fmt", "yuv420p");
  if (videoCodec === "libx264") args.push("-crf", String(crf), "-preset", preset);
  else args.push("-crf", String(options.crf ?? 32), "-b:v", "0");
  if (output.container === "mp4") args.push("-movflags", "+faststart");
  args.push(options.overwrite === true ? "-y" : "-n", destination);

  return {
    schema_version: "ultra.ffmpeg-render-plan.v1",
    executable: options.ffmpegPath ?? "ffmpeg",
    args,
    inputs,
    output_path: destination,
    expected: { width: output.width, height: output.height, fps: output.fps, container: output.container, duration_seconds: validation.duration_seconds },
    editing: { mode: "non_destructive_source_preserving", encoder_preset: videoCodec === "libx264" ? preset : null, crf, encoder_threads: threads, decoder_threads: decoderThreads, filter_threads: filterThreads, video_segments: videoTrack.items.length, audio_segments: audioTracks.reduce((count, track) => count + track.items.length, 0), transitions: "hard_cut" }
  };
}
