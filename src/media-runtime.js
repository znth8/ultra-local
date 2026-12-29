import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { link, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { buildFfmpegRenderPlan } from "./editing.js";
import { resolveLocalAssetPath } from "./video-project.js";
import { evaluateVideoQuality } from "./quality.js";
import { studyMediaProbe } from "./study.js";
import { analyzeTimelineIntegrity } from "./timeline-qc.js";

function parseOptionalSeconds(value) {
  if (value === undefined || value === null || value === "N/A") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseRate(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return null;
  const parts = value.split("/").map(Number);
  if (parts.length === 1 && Number.isFinite(parts[0])) return parts[0];
  if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]) && parts[1] !== 0) return parts[0] / parts[1];
  return null;
}

function runProcess(binary, args, { spawnImpl = spawn, timeoutMs = 120_000, maxStdoutBytes = 8 * 1024 * 1024, maxStderrBytes = 256 * 1024, signal } = {}) {
  if (typeof binary !== "string" || binary.trim() === "" || !Array.isArray(args) ||
      args.some((arg) => typeof arg !== "string" || arg.includes("\0"))) {
    return Promise.reject(new TypeError("A process binary and an array of safe string arguments are required."));
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return Promise.reject(new TypeError("timeoutMs must be positive."));
  if (signal !== undefined && (!signal || typeof signal.addEventListener !== "function" || typeof signal.removeEventListener !== "function" || typeof signal.aborted !== "boolean")) {
    return Promise.reject(new TypeError("signal must be an AbortSignal."));
  }
  if (signal?.aborted) {
    const error = new Error("Process was cancelled before it started.");
    error.code = "PROCESS_ABORTED";
    return Promise.reject(error);
  }
  return new Promise((resolve, reject) => {
    let child;
    let stdoutChunks = [];
    let stdoutBytes = 0;
    let stderrChunks = [];
    let stderrBytes = 0;
    let settled = false;
    let timedOut = false;
    let outputExceeded = false;
    let aborted = false;
    let timer = null;
    let onAbort = () => {};
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve(value);
    };
    try {
      child = spawnImpl(binary, args, { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) { finish(error); return; }
    const killChild = () => { try { child.kill?.("SIGKILL"); } catch {} };
    onAbort = () => {
      aborted = true;
      killChild();
    };
    timer = setTimeout(() => { timedOut = true; killChild(); }, timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
    child.stdout?.on("data", (chunk) => {
      const buffer = Buffer.from(chunk);
      stdoutBytes += buffer.length;
      if (stdoutBytes > maxStdoutBytes) { outputExceeded = true; killChild(); }
      else stdoutChunks.push(buffer);
    });
    child.stderr?.on("data", (chunk) => {
      const buffer = Buffer.from(chunk);
      stderrChunks.push(buffer);
      stderrBytes += buffer.length;
      while (stderrBytes > maxStderrBytes && stderrChunks.length > 0) stderrBytes -= stderrChunks.shift().length;
    });
    child.on("error", (error) => finish(error));
    child.on("close", (code, signal) => {
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      if (aborted) {
        const error = new Error("Process was cancelled.");
        error.code = "PROCESS_ABORTED";
        finish(error);
      } else if (timedOut) {
        const error = new Error(`Process timed out after ${timeoutMs} ms.`); error.code = "PROCESS_TIMEOUT"; finish(error);
      } else if (outputExceeded) {
        const error = new Error("Process stdout exceeded the configured limit."); error.code = "PROCESS_OUTPUT_LIMIT"; finish(error);
      } else if (code !== 0) {
        const error = new Error(`${binary} exited with code ${code ?? "unknown"} (signal ${signal ?? "none"}).`);
        error.code = "PROCESS_FAILED"; error.stderr = stderr; finish(error);
      } else finish(null, { stdout: Buffer.concat(stdoutChunks).toString("utf8"), stderr });
    });
  });
}

async function sha256File(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

function makeTemporaryOutputPath(outputPath, container) {
  const parsed = path.parse(outputPath);
  const extension = parsed.ext || `.${container}`;
  const stem = parsed.name || "ultra-output";
  return path.join(parsed.dir, `.${stem}.ultra-${randomUUID()}.tmp${extension}`);
}

async function publishVerifiedOutput(temporaryPath, outputPath, overwrite) {
  if (overwrite) {
    await rename(temporaryPath, outputPath);
    return;
  }
  // A hard-link creation is atomic and fails with EEXIST, avoiding a check-then-write race.
  await link(temporaryPath, outputPath);
}

/** Detect visual scene cuts with FFmpeg's scene score; this is not semantic scene understanding. */
export async function detectSceneChanges(filePath, options = {}) {
  const input = resolveLocalAssetPath(filePath, "filePath");
  const threshold = options.threshold ?? 0.35;
  const maxScenes = options.maxScenes ?? 500;
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) throw new TypeError("threshold must be between 0 and 1.");
  if (!Number.isInteger(maxScenes) || maxScenes < 1 || maxScenes > 5000) throw new TypeError("maxScenes must be an integer from 1 to 5000.");
  const filter = `select='gt(scene,${threshold.toFixed(3)})',showinfo`;
  const { stderr } = await runProcess(options.ffmpegPath ?? "ffmpeg", [
    "-hide_banner", "-nostdin", "-i", input, "-vf", filter, "-an", "-f", "null", "-"
  ], { ...options, timeoutMs: options.timeoutMs ?? 10 * 60 * 1000, maxStdoutBytes: 1024 * 1024, maxStderrBytes: options.maxStderrBytes ?? 1024 * 1024 });
  const timecodes = [];
  const pattern = /pts_time:([0-9]+(?:\.[0-9]+)?)/g;
  for (const match of stderr.matchAll(pattern)) {
    const seconds = Number(match[1]);
    if (Number.isFinite(seconds) && seconds >= 0 && timecodes.at(-1) !== seconds) timecodes.push(seconds);
    if (timecodes.length >= maxScenes) break;
  }
  return {
    schema_version: "ultra.scene-detection.v1",
    method: "ffmpeg_scene_score",
    threshold,
    scenes_detected: timecodes.length,
    scene_start_seconds: timecodes,
    semantic_labels: "not_available"
  };
}

function filterNumber(line, field) {
  const match = line.match(new RegExp(`(?:^|\\s|\\.)${field}:\\s*(-?(?:\\d+(?:\\.\\d*)?|\\.\\d+))`));
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

/**
 * Detect long black intervals and unusually static intervals using FFmpeg filters.
 * These are technical signal warnings only; they do not determine whether a black/frozen
 * interval is intentional or whether the video is semantically correct.
 */
export async function analyzeVisualAnomalies(filePath, options = {}) {
  const input = resolveLocalAssetPath(filePath, "filePath");
  const blackDurationSeconds = options.blackDurationSeconds ?? 0.5;
  const blackPixelThreshold = options.blackPixelThreshold ?? 0.10;
  const freezeDurationSeconds = options.freezeDurationSeconds ?? 2;
  const freezeNoiseDb = options.freezeNoiseDb ?? -50;
  const maxEvents = options.maxEvents ?? 500;

  if (!Number.isFinite(blackDurationSeconds) || blackDurationSeconds <= 0 || blackDurationSeconds > 30) {
    throw new TypeError("blackDurationSeconds must be greater than 0 and no greater than 30.");
  }
  if (!Number.isFinite(blackPixelThreshold) || blackPixelThreshold < 0 || blackPixelThreshold > 1) {
    throw new TypeError("blackPixelThreshold must be between 0 and 1.");
  }
  if (!Number.isFinite(freezeDurationSeconds) || freezeDurationSeconds <= 0 || freezeDurationSeconds > 120) {
    throw new TypeError("freezeDurationSeconds must be greater than 0 and no greater than 120.");
  }
  if (!Number.isFinite(freezeNoiseDb) || freezeNoiseDb < -100 || freezeNoiseDb > 0) {
    throw new TypeError("freezeNoiseDb must be between -100 and 0.");
  }
  if (!Number.isInteger(maxEvents) || maxEvents < 1 || maxEvents > 5000) {
    throw new TypeError("maxEvents must be an integer from 1 to 5000.");
  }

  const filter = [
    `blackdetect=d=${blackDurationSeconds.toFixed(3)}:pix_th=${blackPixelThreshold.toFixed(3)}`,
    `freezedetect=n=${freezeNoiseDb.toFixed(1)}dB:d=${freezeDurationSeconds.toFixed(3)}`
  ].join(",");
  const { stderr } = await runProcess(options.ffmpegPath ?? "ffmpeg", [
    "-hide_banner", "-nostdin", "-i", input, "-vf", filter, "-an", "-f", "null", "-"
  ], {
    ...options,
    timeoutMs: options.timeoutMs ?? 10 * 60 * 1000,
    maxStdoutBytes: 1024 * 1024,
    maxStderrBytes: options.maxStderrBytes ?? 2 * 1024 * 1024
  });

  const durationMatch = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const mediaDurationSeconds = durationMatch
    ? Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3])
    : null;

  const blackSegments = [];
  const frozenSegments = [];
  let pendingBlackStart = null;
  let pendingFreezeStart = null;
  let pendingFreezeDuration = null;
  let truncated = false;
  const addEvent = (collection, event) => {
    if (collection.length < maxEvents) collection.push(event);
    else truncated = true;
  };

  for (const line of stderr.split(/\r?\n/)) {
    const blackStart = filterNumber(line, "black_start");
    const blackEnd = filterNumber(line, "black_end");
    const blackDuration = filterNumber(line, "black_duration");
    if (blackStart !== null) pendingBlackStart = blackStart;
    if (blackEnd !== null && pendingBlackStart !== null) {
      addEvent(blackSegments, {
        start_seconds: pendingBlackStart,
        end_seconds: blackEnd,
        duration_seconds: blackDuration ?? Math.max(0, blackEnd - pendingBlackStart)
      });
      pendingBlackStart = null;
    }

    const freezeStart = filterNumber(line, "freeze_start");
    const freezeEnd = filterNumber(line, "freeze_end");
    const freezeDuration = filterNumber(line, "freeze_duration");
    if (freezeStart !== null) {
      if (pendingFreezeStart !== null) {
        addEvent(frozenSegments, {
          start_seconds: pendingFreezeStart,
          end_seconds: null,
          duration_seconds: pendingFreezeDuration
        });
      }
      pendingFreezeStart = freezeStart;
      pendingFreezeDuration = null;
    }
    if (freezeDuration !== null) pendingFreezeDuration = freezeDuration;
    if (freezeEnd !== null) {
      const start = pendingFreezeStart;
      const duration = pendingFreezeDuration ?? (start === null ? null : Math.max(0, freezeEnd - start));
      addEvent(frozenSegments, {
        start_seconds: start,
        end_seconds: freezeEnd,
        duration_seconds: duration
      });
      pendingFreezeStart = null;
      pendingFreezeDuration = null;
    }
  }

  if (pendingBlackStart !== null) {
    addEvent(blackSegments, {
      start_seconds: pendingBlackStart,
      end_seconds: mediaDurationSeconds,
      duration_seconds: mediaDurationSeconds === null ? null : Math.max(0, mediaDurationSeconds - pendingBlackStart)
    });
  }
  if (pendingFreezeStart !== null) {
    addEvent(frozenSegments, {
      start_seconds: pendingFreezeStart,
      end_seconds: mediaDurationSeconds,
      duration_seconds: pendingFreezeDuration ?? (
        mediaDurationSeconds === null ? null : Math.max(0, mediaDurationSeconds - pendingFreezeStart)
      )
    });
  }

  const issues = [
    ...blackSegments.map((segment) => ({
      severity: "warning",
      code: "black_segment_detected",
      message: "A sustained black interval was detected; review whether it is intentional.",
      segment
    })),
    ...frozenSegments.map((segment) => ({
      severity: "warning",
      code: "frozen_segment_detected",
      message: "A sustained low-motion interval was detected; review whether it is intentional.",
      segment
    }))
  ];

  return {
    schema_version: "ultra.visual-anomaly-report.v1",
    analysis_method: "ffmpeg_blackdetect_and_freezedetect",
    media_duration_seconds: mediaDurationSeconds,
    parameters: { blackDurationSeconds, blackPixelThreshold, freezeDurationSeconds, freezeNoiseDb },
    black_segments: blackSegments,
    frozen_segments: frozenSegments,
    summary: {
      black_segment_count: blackSegments.length,
      frozen_segment_count: frozenSegments.length,
      has_black_segments: blackSegments.length > 0,
      has_frozen_segments: frozenSegments.length > 0,
      events_truncated: truncated
    },
    issues,
    semantic_review: "not_performed"
  };
}

/** Probe media metadata using ffprobe. This inspects technical streams, not semantic content. */
export async function probeMedia(filePath, options = {}) {
  const input = resolveLocalAssetPath(filePath, "filePath");
  const binary = options.ffprobePath ?? "ffprobe";
  const { stdout } = await runProcess(binary, ["-v", "error", "-show_streams", "-show_format", "-of", "json", input], options);
  let raw;
  try { raw = JSON.parse(stdout); } catch { throw new Error("ffprobe returned invalid JSON."); }
  if (!raw || !Array.isArray(raw.streams) || !raw.format) throw new Error("ffprobe response is missing stream or format metadata.");
  const videoStreams = raw.streams.filter((stream) => stream.codec_type === "video");
  const video = videoStreams[0] ?? null;
  const audio = raw.streams.filter((stream) => stream.codec_type === "audio");
  const duration = parseOptionalSeconds(raw.format.duration) ?? parseOptionalSeconds(video?.duration) ?? parseOptionalSeconds(audio[0]?.duration);
  const size = Number(raw.format.size);
  const bitrate = Number(raw.format.bit_rate);
  return {
    schema_version: "ultra.media-probe.v1",
    file_path: input,
    container: raw.format.format_name ?? null,
    video_stream_count: videoStreams.length,
    audio_stream_count: audio.length,
    duration_seconds: typeof duration === "number" && duration > 0 ? duration : null,
    size_bytes: Number.isFinite(size) && size > 0 ? size : null,
    bitrate_bits_per_second: Number.isFinite(bitrate) && bitrate > 0 ? bitrate : null,
    video: video ? {
      stream_index: Number.isInteger(video.index) ? video.index : null,
      codec: video.codec_name ?? null,
      width: Number.isInteger(video.width) ? video.width : null,
      height: Number.isInteger(video.height) ? video.height : null,
      fps: parseRate(video.avg_frame_rate ?? video.r_frame_rate),
      start_time_seconds: parseOptionalSeconds(video.start_time),
      duration_seconds: parseOptionalSeconds(video.duration),
      pixel_format: video.pix_fmt ?? null
    } : null,
    audio: audio.map((stream) => ({
      stream_index: Number.isInteger(stream.index) ? stream.index : null,
      codec: stream.codec_name ?? null,
      sample_rate: Number(stream.sample_rate) || null,
      channels: Number(stream.channels) || null,
      channel_layout: stream.channel_layout ?? null,
      start_time_seconds: parseOptionalSeconds(stream.start_time),
      duration_seconds: parseOptionalSeconds(stream.duration)
    }))
  };
}


function decodeFailureIssue(error) {
  if (error.code === "PROCESS_TIMEOUT") {
    return { code: "decoder_timeout", message: error.message };
  }
  if (error.code === "PROCESS_OUTPUT_LIMIT") {
    return { code: "decoder_output_limit", message: error.message };
  }
  if (error.code === "PROCESS_FAILED") {
    return {
      code: "decoder_error",
      message: error.message,
      diagnostics: String(error.stderr ?? "").slice(-16_000)
    };
  }
  if (error.code === "ENOENT") {
    return { code: "decoder_unavailable", message: "The local FFmpeg executable could not be found." };
  }
  return {
    code: "decoder_runtime_error",
    message: error.message ?? "The local decoder process failed."
  };
}

async function validateMediaDecodeWithProbe(input, fileSize, probe, options = {}) {
  const videoStreamCount = probe.video_stream_count ?? (probe.video ? 1 : 0);
  const audioStreamCount = probe.audio_stream_count ?? probe.audio.length;
  const base = {
    schema_version: "ultra.media-decode-validation.v1",
    file_path: input,
    file_size_bytes: fileSize,
    decoder: options.ffmpegPath ?? "ffmpeg",
    decode_mode: "full_audio_video_streams",
    video_stream_count: videoStreamCount,
    audio_stream_count: audioStreamCount,
    full_decode: true
  };

  if (videoStreamCount + audioStreamCount === 0) {
    return {
      ...base,
      status: "failed",
      issues: [{
        severity: "error",
        code: "no_decodable_audio_video_streams",
        message: "The source contains no audio or video streams that ULTRA can decode."
      }]
    };
  }

  try {
    const timeoutMs = options.decodeTimeoutMs ?? options.timeoutMs ?? 30 * 60 * 1000;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2 * 60 * 60 * 1000) {
      throw new TypeError("decodeTimeoutMs must be greater than 0 and no greater than 7200000.");
    }
    const args = [
      "-hide_banner",
      "-nostdin",
      "-v", "error",
      "-xerror",
      "-err_detect", "explode",
      "-i", input,
      "-map", "0:v?",
      "-map", "0:a?",
      "-sn",
      "-dn",
      "-f", "null",
      "-"
    ];
    const result = await runProcess(options.ffmpegPath ?? "ffmpeg", args, {
      ...options,
      timeoutMs,
      maxStdoutBytes: 1024 * 1024,
      maxStderrBytes: options.maxStderrBytes ?? 256 * 1024
    });
    return {
      ...base,
      status: "passed",
      issues: [],
      diagnostics: result.stderr ? result.stderr.slice(-16_000) : null
    };
  } catch (error) {
    if (error.code === "PROCESS_ABORTED") throw error;
    if (error instanceof TypeError && error.message.includes("decodeTimeoutMs")) throw error;
    return {
      ...base,
      status: "failed",
      issues: [decodeFailureIssue(error)]
    };
  }
}

/**
 * Fully decode all audio and video streams to a local null sink without creating a media
 * artifact. FFprobe metadata is checked first; FFmpeg then reads every A/V stream to EOF.
 * Subtitle, data and attachment streams are intentionally excluded.
 */
export async function validateMediaDecode(filePath, options = {}) {
  const input = resolveLocalAssetPath(filePath, "filePath");
  let file;
  try {
    file = await stat(input);
  } catch (error) {
    return {
      schema_version: "ultra.media-decode-validation.v1",
      status: "failed",
      file_path: input,
      decoder: options.ffmpegPath ?? "ffmpeg",
      decode_mode: "full_audio_video_streams",
      full_decode: true,
      issues: [{
        severity: "error",
        code: "source_file_unavailable",
        message: error.message
      }]
    };
  }
  if (!file.isFile() || file.size <= 0) {
    return {
      schema_version: "ultra.media-decode-validation.v1",
      status: "failed",
      file_path: input,
      file_size_bytes: file.size,
      decoder: options.ffmpegPath ?? "ffmpeg",
      decode_mode: "full_audio_video_streams",
      full_decode: true,
      issues: [{
        severity: "error",
        code: file.isFile() ? "source_file_empty" : "source_not_regular_file",
        message: file.isFile() ? "Source file is empty." : "Source path is not a regular file."
      }]
    };
  }
  let probe;
  try {
    probe = await probeMedia(input, options);
  } catch (error) {
    return {
      schema_version: "ultra.media-decode-validation.v1",
      status: "failed",
      file_path: input,
      file_size_bytes: file.size,
      decoder: options.ffmpegPath ?? "ffmpeg",
      decode_mode: "full_audio_video_streams",
      full_decode: true,
      issues: [{
        severity: "error",
        code: "source_probe_failed",
        message: error.message
      }]
    };
  }
  return validateMediaDecodeWithProbe(input, file.size, probe, options);
}


function validateAvSyncOptions(options) {
  const startOffsetWarningSeconds = options.startOffsetWarningSeconds ?? 0.1;
  const durationMismatchWarningSeconds = options.durationMismatchWarningSeconds ?? 0.25;
  if (!Number.isFinite(startOffsetWarningSeconds) || startOffsetWarningSeconds < 0 || startOffsetWarningSeconds > 10) {
    throw new TypeError("startOffsetWarningSeconds must be between 0 and 10.");
  }
  if (!Number.isFinite(durationMismatchWarningSeconds) || durationMismatchWarningSeconds < 0 || durationMismatchWarningSeconds > 30) {
    throw new TypeError("durationMismatchWarningSeconds must be between 0 and 30.");
  }
  return { startOffsetWarningSeconds, durationMismatchWarningSeconds };
}

function analyzeAvSyncWithProbe(probe, parameters) {
  const video = probe.video;
  const audio = Array.isArray(probe.audio) ? probe.audio : [];
  if (!video || audio.length === 0) {
    return {
      schema_version: "ultra.av-sync-report.v1",
      status: "not_applicable",
      reason: !video ? "no_video_stream" : "no_audio_stream",
      video_present: Boolean(video),
      audio_present: audio.length > 0,
      audio_streams: [],
      summary: {
        audio_stream_count: audio.length,
        streams_with_warnings: 0,
        start_offset_warning_count: 0,
        duration_mismatch_warning_count: 0,
        has_sync_warnings: false
      },
      issues: [],
      semantic_review: "not_performed"
    };
  }

  const videoStart = video.start_time_seconds;
  const videoDuration = typeof video.duration_seconds === "number" && video.duration_seconds > 0
    ? video.duration_seconds
    : null;
  const audioStreams = [];
  const issues = [];
  let startOffsetWarningCount = 0;
  let durationMismatchWarningCount = 0;

  audio.forEach((stream, index) => {
    const audioStart = stream.start_time_seconds;
    const audioDuration = typeof stream.duration_seconds === "number" && stream.duration_seconds > 0
      ? stream.duration_seconds
      : null;
    const startOffsetSeconds = typeof videoStart === "number" && typeof audioStart === "number"
      ? audioStart - videoStart
      : null;
    const durationDeltaSeconds = typeof videoDuration === "number" && typeof audioDuration === "number"
      ? audioDuration - videoDuration
      : null;
    const streamIssues = [];

    if (startOffsetSeconds !== null && Math.abs(startOffsetSeconds) > parameters.startOffsetWarningSeconds) {
      startOffsetWarningCount += 1;
      const issue = {
        severity: "warning",
        code: "audio_video_start_offset",
        audio_stream_index: stream.stream_index ?? index,
        measured_offset_seconds: startOffsetSeconds,
        threshold_seconds: parameters.startOffsetWarningSeconds,
        message: "The audio stream starts noticeably earlier or later than the video stream."
      };
      issues.push(issue);
      streamIssues.push(issue.code);
    }
    if (durationDeltaSeconds !== null && Math.abs(durationDeltaSeconds) > parameters.durationMismatchWarningSeconds) {
      durationMismatchWarningCount += 1;
      const issue = {
        severity: "warning",
        code: "audio_video_duration_mismatch",
        audio_stream_index: stream.stream_index ?? index,
        measured_delta_seconds: durationDeltaSeconds,
        threshold_seconds: parameters.durationMismatchWarningSeconds,
        message: "The audio and video stream durations differ beyond the configured tolerance."
      };
      issues.push(issue);
      streamIssues.push(issue.code);
    }

    audioStreams.push({
      stream_index: stream.stream_index ?? index,
      codec: stream.codec ?? null,
      start_time_seconds: audioStart ?? null,
      duration_seconds: audioDuration,
      start_offset_seconds: startOffsetSeconds,
      duration_delta_seconds: durationDeltaSeconds,
      warnings: streamIssues
    });
  });

  return {
    schema_version: "ultra.av-sync-report.v1",
    status: "analyzed",
    video_present: true,
    audio_present: true,
    video_stream: {
      stream_index: video.stream_index ?? null,
      start_time_seconds: videoStart ?? null,
      duration_seconds: videoDuration
    },
    audio_streams: audioStreams,
    parameters,
    summary: {
      audio_stream_count: audio.length,
      streams_with_warnings: audioStreams.filter((stream) => stream.warnings.length > 0).length,
      start_offset_warning_count: startOffsetWarningCount,
      duration_mismatch_warning_count: durationMismatchWarningCount,
      has_sync_warnings: issues.length > 0
    },
    issues,
    semantic_review: "not_performed"
  };
}

/**
 * Compare FFprobe audio/video stream start times and durations. This is a technical
 * alignment check, not a perceptual lip-sync or semantic review.
 */
export async function analyzeAvSync(filePath, options = {}) {
  const input = resolveLocalAssetPath(filePath, "filePath");
  const parameters = validateAvSyncOptions(options);
  const probe = await probeMedia(input, options);
  return analyzeAvSyncWithProbe(probe, parameters);
}


function validateFrameIntegrityOptions(options) {
  const maxFrames = options.maxFrames ?? 180_000;
  const maxEvents = options.maxEvents ?? 500;
  const timestampGapWarningSeconds = options.timestampGapWarningSeconds ?? 0.5;
  if (!Number.isInteger(maxFrames) || maxFrames < 1 || maxFrames > 180_000) {
    throw new TypeError("maxFrames must be an integer from 1 to 180000.");
  }
  if (!Number.isInteger(maxEvents) || maxEvents < 1 || maxEvents > 5000) {
    throw new TypeError("maxEvents must be an integer from 1 to 5000.");
  }
  if (!Number.isFinite(timestampGapWarningSeconds) || timestampGapWarningSeconds < 0.01 || timestampGapWarningSeconds > 60) {
    throw new TypeError("timestampGapWarningSeconds must be between 0.01 and 60.");
  }
  return { maxFrames, maxEvents, timestampGapWarningSeconds };
}

function parseFrameHash(stdout) {
  const timeBases = new Map();
  const frames = [];
  for (const line of stdout.split(/\r?\n/)) {
    const timeBaseMatch = /^#tb\s+(\d+):\s*(\d+)\/(\d+)/.exec(line.trim());
    if (timeBaseMatch) {
      const numerator = Number(timeBaseMatch[2]);
      const denominator = Number(timeBaseMatch[3]);
      if (numerator > 0 && denominator > 0) {
        timeBases.set(Number(timeBaseMatch[1]), numerator / denominator);
      }
      continue;
    }
    if (!line || line.startsWith("#")) continue;
    const fields = line.split(",").map((field) => field.trim());
    if (fields.length < 6 || !/^\d+$/.test(fields[0]) || !/^[a-f0-9]{8,128}$/i.test(fields[5])) continue;
    const streamIndex = Number(fields[0]);
    const pts = fields[2] === "N/A" ? null : Number(fields[2]);
    const duration = fields[3] === "N/A" ? null : Number(fields[3]);
    if (pts !== null && !Number.isFinite(pts)) continue;
    frames.push({ stream_index: streamIndex, pts, duration, hash: fields[5].toLowerCase() });
  }
  return { frames, timeBases };
}

async function analyzeFrameIntegrityWithProbe(input, probe, options, parameters) {
  const base = {
    schema_version: "ultra.frame-integrity-report.v1",
    file_path: input,
    analysis_method: "ffmpeg_decoded_frame_sha256",
    decoder: options.ffmpegPath ?? "ffmpeg",
    video_stream_count: probe.video_stream_count ?? (probe.video ? 1 : 0),
    scanned_stream: probe.video?.stream_index ?? null,
    source_duration_seconds: probe.duration_seconds ?? null,
    parameters
  };
  if (!probe.video) {
    return {
      ...base,
      status: "no_video_stream",
      frame_count: 0,
      scan_complete: false,
      duplicate_frame_count: 0,
      duplicate_runs: [],
      timestamp_anomalies: [],
      issues: [],
      semantic_review: "not_performed"
    };
  }

  try {
    const timeoutMs = options.frameTimeoutMs ?? options.timeoutMs ?? 15 * 60 * 1000;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2 * 60 * 60 * 1000) {
      throw new TypeError("frameTimeoutMs must be greater than 0 and no greater than 7200000.");
    }
    const maxOutputBytes = options.maxOutputBytes ?? 32 * 1024 * 1024;
    if (!Number.isInteger(maxOutputBytes) || maxOutputBytes < 1024 * 1024 || maxOutputBytes > 64 * 1024 * 1024) {
      throw new TypeError("maxOutputBytes must be an integer from 1048576 to 67108864.");
    }
    const args = [
      "-hide_banner", "-nostdin", "-v", "error",
      "-xerror", "-err_detect", "explode",
      "-i", input,
      "-map", "0:v:0",
      "-an", "-sn", "-dn",
      "-frames:v", String(parameters.maxFrames),
      "-f", "framehash", "-hash", "sha256", "-"
    ];
    const result = await runProcess(options.ffmpegPath ?? "ffmpeg", args, {
      ...options,
      timeoutMs,
      maxStdoutBytes: maxOutputBytes,
      maxStderrBytes: options.maxStderrBytes ?? 512 * 1024
    });
    const parsed = parseFrameHash(result.stdout);
    const frames = parsed.frames;
    if (frames.length === 0) {
      return {
        ...base,
        status: "failed",
        frame_count: 0,
        scan_complete: false,
        duplicate_frame_count: 0,
        duplicate_runs: [],
        timestamp_anomalies: [],
        issues: [{
          severity: "error",
          code: "no_video_frames_decoded",
          message: "FFmpeg completed without producing any decoded video frame hashes."
        }],
        diagnostics: result.stderr ? result.stderr.slice(-16_000) : null,
        semantic_review: "not_performed"
      };
    }

    const duplicateRuns = [];
    const timestampAnomalies = [];
    let duplicateFrameCount = 0;
    let truncatedEvents = false;
    let activeDuplicateRun = null;
    let previousTimestamp = null;
    const addEvent = (items, event) => {
      if (items.length < parameters.maxEvents) items.push(event);
      else truncatedEvents = true;
    };

    frames.forEach((frame, index) => {
      const timeBase = parsed.timeBases.get(frame.stream_index);
      const timestampSeconds = frame.pts === null || timeBase === undefined ? null : frame.pts * timeBase;
      frame.timestamp_seconds = timestampSeconds;

      const previous = frames[index - 1];
      if (previous && frame.hash === previous.hash) {
        duplicateFrameCount += 1;
        if (!activeDuplicateRun) {
          activeDuplicateRun = {
            first_frame_index: index - 1,
            last_frame_index: index,
            first_timestamp_seconds: previous.timestamp_seconds,
            last_timestamp_seconds: timestampSeconds,
            repeated_frame_count: 1,
            hash_prefix: frame.hash.slice(0, 16)
          };
          addEvent(duplicateRuns, activeDuplicateRun);
        } else {
          activeDuplicateRun.last_frame_index = index;
          activeDuplicateRun.last_timestamp_seconds = timestampSeconds;
          activeDuplicateRun.repeated_frame_count += 1;
        }
      } else {
        activeDuplicateRun = null;
      }

      if (timestampSeconds !== null && previousTimestamp !== null) {
        const delta = timestampSeconds - previousTimestamp.timestamp_seconds;
        if (Math.abs(delta) < 0.000000001) {
          addEvent(timestampAnomalies, {
            severity: "warning",
            code: "duplicate_presentation_timestamp",
            frame_index: index,
            timestamp_seconds: timestampSeconds
          });
        } else if (delta < 0) {
          addEvent(timestampAnomalies, {
            severity: "warning",
            code: "non_monotonic_presentation_timestamp",
            frame_index: index,
            previous_timestamp_seconds: previousTimestamp.timestamp_seconds,
            timestamp_seconds: timestampSeconds,
            delta_seconds: delta
          });
        } else if (delta > parameters.timestampGapWarningSeconds) {
          addEvent(timestampAnomalies, {
            severity: "warning",
            code: "presentation_timestamp_gap",
            frame_index: index,
            previous_timestamp_seconds: previousTimestamp.timestamp_seconds,
            timestamp_seconds: timestampSeconds,
            gap_seconds: delta
          });
        }
      }
      if (timestampSeconds !== null) previousTimestamp = { timestamp_seconds: timestampSeconds };
    });

    const scanComplete = frames.length < parameters.maxFrames;
    const issues = [
      ...duplicateRuns.map((run) => ({
        severity: "warning",
        code: "consecutive_identical_frames",
        message: "Consecutive decoded frames have identical pixel hashes; a freeze, repeated frame or intentional static shot may explain this.",
        run
      })),
      ...timestampAnomalies,
      ...(scanComplete ? [] : [{
        severity: "info",
        code: "frame_scan_limit_reached",
        message: "The configured frame limit was reached; the remaining video frames were not scanned.",
        max_frames: parameters.maxFrames
      }])
    ];

    return {
      ...base,
      status: "analyzed",
      frame_count: frames.length,
      scan_complete: scanComplete,
      duplicate_frame_count: duplicateFrameCount,
      duplicate_runs: duplicateRuns,
      timestamp_anomalies: timestampAnomalies,
      summary: {
        identical_consecutive_frame_count: duplicateFrameCount,
        duplicate_run_count: duplicateRuns.length,
        duplicate_timestamp_count: timestampAnomalies.filter((item) => item.code === "duplicate_presentation_timestamp").length,
        non_monotonic_timestamp_count: timestampAnomalies.filter((item) => item.code === "non_monotonic_presentation_timestamp").length,
        timestamp_gap_count: timestampAnomalies.filter((item) => item.code === "presentation_timestamp_gap").length,
        events_truncated: truncatedEvents
      },
      issues,
      diagnostics: result.stderr ? result.stderr.slice(-16_000) : null,
      semantic_review: "not_performed"
    };
  } catch (error) {
    if (error.code === "PROCESS_ABORTED") throw error;
    if (error instanceof TypeError && /frameTimeoutMs|maxOutputBytes/.test(error.message)) throw error;
    let code = "frame_decoder_runtime_error";
    if (error.code === "PROCESS_TIMEOUT") code = "frame_analysis_timeout";
    else if (error.code === "PROCESS_OUTPUT_LIMIT") code = "frame_hash_output_limit";
    else if (error.code === "PROCESS_FAILED") code = "frame_decode_error";
    else if (error.code === "ENOENT") code = "frame_decoder_unavailable";
    return {
      ...base,
      status: "failed",
      frame_count: 0,
      scan_complete: false,
      duplicate_frame_count: 0,
      duplicate_runs: [],
      timestamp_anomalies: [],
      issues: [{
        severity: "error",
        code,
        message: error.message ?? "Frame integrity analysis failed.",
        ...(error.stderr ? { diagnostics: String(error.stderr).slice(-16_000) } : {})
      }],
      semantic_review: "not_performed"
    };
  }
}

/**
 * Hash decoded frames with local FFmpeg to identify exact consecutive duplicates and
 * presentation-timestamp anomalies. This is warning-only signal analysis, not semantic QC.
 */
export async function analyzeFrameIntegrity(filePath, options = {}) {
  const input = resolveLocalAssetPath(filePath, "filePath");
  const parameters = validateFrameIntegrityOptions(options);
  let probe;
  try {
    probe = await probeMedia(input, options);
  } catch (error) {
    return {
      schema_version: "ultra.frame-integrity-report.v1",
      file_path: input,
      status: "failed",
      analysis_method: "ffmpeg_decoded_frame_sha256",
      issues: [{ severity: "error", code: "frame_source_probe_failed", message: error.message }],
      semantic_review: "not_performed"
    };
  }
  return analyzeFrameIntegrityWithProbe(input, probe, options, parameters);
}


function parseBoundaryBlackSegments(stderr) {
  const segments = [];
  let pendingStart = null;
  for (const line of stderr.split(/\r?\n/)) {
    const start = filterNumber(line, "black_start");
    const end = filterNumber(line, "black_end");
    const duration = filterNumber(line, "black_duration");
    if (start !== null) pendingStart = start;
    if (end !== null && pendingStart !== null) {
      segments.push({
        start_seconds: pendingStart,
        end_seconds: end,
        duration_seconds: duration ?? Math.max(0, end - pendingStart)
      });
      pendingStart = null;
    }
  }
  if (pendingStart !== null) {
    segments.push({ start_seconds: pendingStart, end_seconds: null, duration_seconds: null });
  }
  return segments;
}

function validateSegmentBoundaryOptions(boundaries, options) {
  if (!Array.isArray(boundaries)) throw new TypeError("boundaries must be an array of boundary timestamps or objects.");
  if (boundaries.length > 100) throw new RangeError("At most 100 segment boundaries can be checked in one analysis.");
  const windowSeconds = options.windowSeconds ?? 0.5;
  const blackDurationSeconds = options.blackDurationSeconds ?? 0.04;
  const blackPixelThreshold = options.blackPixelThreshold ?? 0.10;
  const maxGapFactor = options.maxGapFactor ?? 1.5;
  const boundaryTimeoutMs = options.boundaryTimeoutMs ?? options.timeoutMs ?? 120_000;
  const maxBoundaryOutputBytes = options.maxBoundaryOutputBytes ?? 2 * 1024 * 1024;
  if (!Number.isFinite(windowSeconds) || windowSeconds < 0.1 || windowSeconds > 5) {
    throw new TypeError("windowSeconds must be between 0.1 and 5.");
  }
  if (!Number.isFinite(blackDurationSeconds) || blackDurationSeconds < 0.01 || blackDurationSeconds > 1) {
    throw new TypeError("blackDurationSeconds must be between 0.01 and 1.");
  }
  if (!Number.isFinite(blackPixelThreshold) || blackPixelThreshold < 0 || blackPixelThreshold > 1) {
    throw new TypeError("blackPixelThreshold must be between 0 and 1.");
  }
  if (!Number.isFinite(maxGapFactor) || maxGapFactor < 1 || maxGapFactor > 10) {
    throw new TypeError("maxGapFactor must be between 1 and 10.");
  }
  if (!Number.isInteger(boundaryTimeoutMs) || boundaryTimeoutMs < 1 || boundaryTimeoutMs > 7_200_000) {
    throw new TypeError("boundaryTimeoutMs must be an integer from 1 to 7200000.");
  }
  if (!Number.isInteger(maxBoundaryOutputBytes) || maxBoundaryOutputBytes < 1024 || maxBoundaryOutputBytes > 16 * 1024 * 1024) {
    throw new TypeError("maxBoundaryOutputBytes must be an integer from 1024 to 16777216.");
  }
  const normalized = boundaries.map((boundary, index) => {
    const value = typeof boundary === "number"
      ? { timeline_seconds: boundary }
      : boundary;
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        !Number.isFinite(value.timeline_seconds) || value.timeline_seconds <= 0) {
      throw new TypeError("Each segment boundary must have a positive finite timeline_seconds value.");
    }
    const boundaryId = value.boundary_id ?? `boundary-${index + 1}`;
    if (typeof boundaryId !== "string" || boundaryId.trim() === "" || boundaryId.length > 128) {
      throw new TypeError("boundary_id must be a non-empty string no longer than 128 characters.");
    }
    return {
      boundary_id: boundaryId,
      timeline_seconds: value.timeline_seconds,
      left_asset_id: typeof value.left_asset_id === "string" ? value.left_asset_id : null,
      right_asset_id: typeof value.right_asset_id === "string" ? value.right_asset_id : null
    };
  });
  const ids = new Set();
  for (const item of normalized) {
    if (ids.has(item.boundary_id)) throw new TypeError("Segment boundary IDs must be unique.");
    ids.add(item.boundary_id);
  }
  normalized.sort((a, b) => a.timeline_seconds - b.timeline_seconds);
  for (let index = 1; index < normalized.length; index += 1) {
    if (normalized[index].timeline_seconds - normalized[index - 1].timeline_seconds < 0.001) {
      throw new TypeError("Segment boundary timestamps must be at least 1 ms apart.");
    }
  }
  return { normalized, parameters: { windowSeconds, blackDurationSeconds, blackPixelThreshold, maxGapFactor, boundaryTimeoutMs, maxBoundaryOutputBytes } };
}

/**
 * Inspect short decoded-frame windows around edit joins. Black/duplicate/timestamp findings
 * are warnings only; a hard cut or repeated still frame may be intentional.
 */
export async function analyzeSegmentBoundaries(filePath, boundaries, options = {}) {
  const input = resolveLocalAssetPath(filePath, "filePath");
  const { normalized, parameters } = validateSegmentBoundaryOptions(boundaries, options);
  const base = {
    schema_version: "ultra.segment-boundary-report.v1",
    file_path: input,
    analysis_method: "local_ffmpeg_framehash_and_blackdetect",
    parameters,
    boundary_count: normalized.length,
    boundaries: [],
    issues: [],
    render_gate: "not_applied",
    semantic_review: "not_performed"
  };
  if (normalized.length === 0) {
    return {
      ...base,
      status: "not_applicable",
      reason: "no_segment_boundaries",
      summary: { checked: 0, duplicate_frame_boundaries: 0, black_boundaries: 0, timestamp_gap_boundaries: 0 }
    };
  }

  let probe;
  try {
    probe = await probeMedia(input, options);
  } catch (error) {
    return {
      ...base,
      status: "failed",
      issues: [{ severity: "error", code: "boundary_source_probe_failed", message: error.message }],
      summary: { checked: 0, duplicate_frame_boundaries: 0, black_boundaries: 0, timestamp_gap_boundaries: 0 }
    };
  }
  if (!probe.video) {
    return {
      ...base,
      status: "not_applicable",
      reason: "no_video_stream",
      summary: { checked: 0, duplicate_frame_boundaries: 0, black_boundaries: 0, timestamp_gap_boundaries: 0 }
    };
  }

  const fps = probe.video.fps;
  const expectedFrameSeconds = typeof fps === "number" && fps > 0 ? 1 / fps : null;
  const mediaStart = probe.video.start_time_seconds ?? 0;
  const allIssues = [];
  const results = [];
  let failedBoundaryCount = 0;

  for (const boundary of normalized) {
    const absoluteBoundary = mediaStart + boundary.timeline_seconds;
    const startSeconds = Math.max(mediaStart, absoluteBoundary - parameters.windowSeconds);
    const durationSeconds = absoluteBoundary + parameters.windowSeconds - startSeconds;
    const boundaryReport = {
      ...boundary,
      absolute_timestamp_seconds: absoluteBoundary,
      sampled_frame_count: 0,
      left_frame: null,
      right_frame: null,
      timestamp_delta_seconds: null,
      expected_frame_interval_seconds: expectedFrameSeconds,
      duplicate_boundary_frame: false,
      black_detected_near_boundary: false,
      black_segments: [],
      issues: []
    };

    if (durationSeconds <= 0 || (probe.duration_seconds !== null && absoluteBoundary >= mediaStart + probe.duration_seconds)) {
      boundaryReport.issues.push({
        severity: "warning",
        code: "boundary_outside_media",
        message: "The requested boundary is outside the measured video duration."
      });
      boundaryReport.status = "not_applicable";
      results.push(boundaryReport);
      allIssues.push(...boundaryReport.issues.map((item) => ({ ...item, boundary_id: boundary.boundary_id })));
      continue;
    }

    try {
      const args = [
        "-hide_banner", "-nostdin", "-v", "info",
        "-copyts",
        "-ss", startSeconds.toFixed(6),
        "-i", input,
        "-t", durationSeconds.toFixed(6),
        "-map", "0:v:0",
        "-vf", `blackdetect=d=${parameters.blackDurationSeconds.toFixed(3)}:pix_th=${parameters.blackPixelThreshold.toFixed(3)}`,
        "-an", "-sn", "-dn",
        "-fps_mode", "passthrough",
        "-f", "framehash", "-hash", "sha256", "-"
      ];
      const result = await runProcess(options.ffmpegPath ?? "ffmpeg", args, {
        ...options,
        timeoutMs: parameters.boundaryTimeoutMs,
        maxStdoutBytes: parameters.maxBoundaryOutputBytes,
        maxStderrBytes: options.maxStderrBytes ?? 512 * 1024
      });
      const parsed = parseFrameHash(result.stdout);
      const frames = parsed.frames.map((frame) => {
        const timeBase = parsed.timeBases.get(frame.stream_index);
        return {
          hash: frame.hash,
          timestamp_seconds: frame.pts === null || timeBase === undefined ? null : frame.pts * timeBase
        };
      }).filter((frame) => frame.timestamp_seconds !== null)
        .sort((a, b) => a.timestamp_seconds - b.timestamp_seconds);
      boundaryReport.sampled_frame_count = frames.length;

      const left = frames.filter((frame) => frame.timestamp_seconds < absoluteBoundary - 0.000001).at(-1) ?? null;
      const right = frames.find((frame) => frame.timestamp_seconds >= absoluteBoundary - 0.000001) ?? null;
      boundaryReport.left_frame = left ? { timestamp_seconds: left.timestamp_seconds, hash_prefix: left.hash.slice(0, 16) } : null;
      boundaryReport.right_frame = right ? { timestamp_seconds: right.timestamp_seconds, hash_prefix: right.hash.slice(0, 16) } : null;

      if (left && right) {
        const delta = right.timestamp_seconds - left.timestamp_seconds;
        boundaryReport.timestamp_delta_seconds = delta;
        boundaryReport.duplicate_boundary_frame = left.hash === right.hash;
        if (boundaryReport.duplicate_boundary_frame) {
          boundaryReport.issues.push({
            severity: "warning",
            code: "identical_frames_across_boundary",
            message: "The last frame before the join and the first frame after it have identical decoded pixels; a static shot or repeated frame may be intentional."
          });
        }
        const gapThreshold = expectedFrameSeconds === null
          ? 0.1
          : expectedFrameSeconds * parameters.maxGapFactor + 0.002;
        if (delta <= 0 || delta > gapThreshold) {
          boundaryReport.issues.push({
            severity: "warning",
            code: delta <= 0 ? "non_monotonic_boundary_timestamps" : "timestamp_gap_across_boundary",
            message: delta <= 0
              ? "Presentation timestamps do not advance across this segment boundary."
              : "The timestamp gap across this segment boundary exceeds the expected frame interval.",
            measured_delta_seconds: delta,
            maximum_expected_delta_seconds: gapThreshold
          });
        }
      } else {
        boundaryReport.issues.push({
          severity: "warning",
          code: "boundary_frame_pair_unavailable",
          message: "The analysis window did not contain both a frame before and a frame at or after the requested join."
        });
      }

      const blackSegments = parseBoundaryBlackSegments(result.stderr);
      boundaryReport.black_segments = blackSegments;
      const blackPadding = expectedFrameSeconds === null ? 0.05 : Math.max(0.025, expectedFrameSeconds);
      boundaryReport.black_detected_near_boundary = blackSegments.some((segment) =>
        segment.start_seconds <= absoluteBoundary + blackPadding &&
        (segment.end_seconds === null || segment.end_seconds >= absoluteBoundary - blackPadding)
      );
      if (boundaryReport.black_detected_near_boundary) {
        boundaryReport.issues.push({
          severity: "warning",
          code: "black_interval_at_boundary",
          message: "A sustained black interval overlaps the segment join; review whether the black transition is intentional."
        });
      }
      boundaryReport.status = "analyzed";
    } catch (error) {
      if (error.code === "PROCESS_ABORTED") throw error;
      failedBoundaryCount += 1;
      boundaryReport.status = "failed";
      boundaryReport.issues.push({
        severity: "error",
        code: error.code === "PROCESS_TIMEOUT" ? "boundary_analysis_timeout" :
          error.code === "PROCESS_FAILED" ? "boundary_decode_error" :
          error.code === "PROCESS_OUTPUT_LIMIT" ? "boundary_output_limit" :
          error.code === "ENOENT" ? "boundary_decoder_unavailable" : "boundary_analysis_runtime_error",
        message: error.message ?? "Segment boundary analysis failed.",
        ...(error.stderr ? { diagnostics: String(error.stderr).slice(-8000) } : {})
      });
    }
    allIssues.push(...boundaryReport.issues.map((item) => ({ ...item, boundary_id: boundary.boundary_id })));
    results.push(boundaryReport);
  }

  const checkedCount = results.filter((item) => item.status === "analyzed").length;
  const reportStatus = failedBoundaryCount === normalized.length
    ? "failed"
    : failedBoundaryCount > 0
      ? (checkedCount > 0 ? "partial" : "failed")
      : checkedCount > 0 ? "analyzed" : "not_applicable";
  return {
    ...base,
    status: reportStatus,
    source_duration_seconds: probe.duration_seconds,
    video_fps: fps,
    boundaries: results,
    issues: allIssues,
    summary: {
      checked: checkedCount,
      failed: failedBoundaryCount,
      duplicate_frame_boundaries: results.filter((item) => item.duplicate_boundary_frame).length,
      black_boundaries: results.filter((item) => item.black_detected_near_boundary).length,
      timestamp_gap_boundaries: results.filter((item) => item.issues.some((issue) => issue.code === "timestamp_gap_across_boundary" || issue.code === "non_monotonic_boundary_timestamps")).length,
      warning_count: allIssues.filter((item) => item.severity === "warning").length
    }
  };
}

/** Execute an FFmpeg plan without a shell. Output verification is a separate QC step. */
export async function executeFfmpegPlan(plan, options = {}) {
  if (!plan || plan.schema_version !== "ultra.ffmpeg-render-plan.v1" || typeof plan.executable !== "string" || !Array.isArray(plan.args)) {
    throw new TypeError("A valid ULTRA FFmpeg render plan is required.");
  }
  const timeoutMs = options.timeoutMs ?? 30 * 60 * 1000;
  const result = await runProcess(options.ffmpegPath ?? plan.executable, plan.args, { ...options, timeoutMs });
  return { state: "process_completed_unverified", output_path: plan.output_path, stderr: result.stderr };
}

/** Study source video metadata and detected scene cuts. */
export async function studyVideoFile(filePath, options = {}) {
  const input = resolveLocalAssetPath(filePath, "filePath");
  const probe = await probeMedia(input, options);
  const scenes = options.detectScenes === false
    ? { schema_version: "ultra.scene-detection.v1", method: "skipped", scenes_detected: 0, scene_start_seconds: [], semantic_labels: "not_available" }
    : await detectSceneChanges(input, options);
  const visualQc = options.visualQc === true ? await analyzeVisualAnomalies(input, options) : null;
  const audioQc = options.audioQc === true
    ? await analyzeAudioAnomaliesWithProbe(input, probe, options, validateAudioAnomalyOptions(options))
    : null;
  const syncQc = options.syncQc === true
    ? analyzeAvSyncWithProbe(probe, validateAvSyncOptions(options))
    : null;
  const deepMediaQc = options.deepMedia === true
    ? await validateMediaDecodeWithProbe(input, probe.size_bytes, probe, options)
    : null;
  const frameQc = options.frameQc === true
    ? await analyzeFrameIntegrityWithProbe(input, probe, options, validateFrameIntegrityOptions(options))
    : null;
  return {
    ...studyMediaProbe(probe),
    analysis_level: options.detectScenes === false ? "technical_metadata" : "technical_metadata_and_scene_cuts",
    scene_detection: scenes,
    ...(visualQc ? { visual_qc: visualQc } : {}),
    ...(audioQc ? { audio_qc: audioQc } : {}),
    ...(syncQc ? { sync_qc: syncQc } : {}),
    ...(deepMediaQc ? { deep_media_validation: deepMediaQc } : {}),
    ...(frameQc ? { frame_qc: frameQc } : {})
  };
}


function parseDbField(stderr, field) {
  const match = (field === "max_volume"
    ? /(?:^|\s)max_volume:\s*(-?\d+(?:\.\d+)?|-inf)\s*dB/i
    : /(?:^|\s)mean_volume:\s*(-?\d+(?:\.\d+)?|-inf)\s*dB/i
  ).exec(stderr);
  if (!match) return { seen: false, value: null };
  if (match[1].toLowerCase() === "-inf") return { seen: true, value: null };
  const value = Number(match[1]);
  return { seen: true, value: Number.isFinite(value) ? value : null };
}

function validateAudioAnomalyOptions(options) {
  const silenceDurationSeconds = options.silenceDurationSeconds ?? 1;
  const silenceNoiseDb = options.silenceNoiseDb ?? -50;
  const clippingWarningDb = options.clippingWarningDb ?? -1;
  const maxEvents = options.maxEvents ?? 500;

  if (!Number.isFinite(silenceDurationSeconds) || silenceDurationSeconds <= 0 || silenceDurationSeconds > 120) {
    throw new TypeError("silenceDurationSeconds must be greater than 0 and no greater than 120.");
  }
  if (!Number.isFinite(silenceNoiseDb) || silenceNoiseDb < -100 || silenceNoiseDb > 0) {
    throw new TypeError("silenceNoiseDb must be between -100 and 0.");
  }
  if (!Number.isFinite(clippingWarningDb) || clippingWarningDb < -12 || clippingWarningDb > 0) {
    throw new TypeError("clippingWarningDb must be between -12 and 0.");
  }
  if (!Number.isInteger(maxEvents) || maxEvents < 1 || maxEvents > 5000) {
    throw new TypeError("maxEvents must be an integer from 1 to 5000.");
  }
  return { silenceDurationSeconds, silenceNoiseDb, clippingWarningDb, maxEvents };
}

async function analyzeAudioAnomaliesWithProbe(input, probe, options, parameters) {
  const { silenceDurationSeconds, silenceNoiseDb, clippingWarningDb, maxEvents } = parameters;
  const audio = Array.isArray(probe.audio) ? probe.audio : [];
  const mediaDurationSeconds = probe.duration_seconds ?? null;
  if (audio.length === 0) {
    return {
      schema_version: "ultra.audio-anomaly-report.v1",
      status: "no_audio_stream",
      audio_present: false,
      media_duration_seconds: mediaDurationSeconds,
      audio_stream_count: 0,
      silence_segments: [],
      mean_volume_db: null,
      max_volume_db: null,
      parameters,
      summary: {
        silence_segment_count: 0,
        has_long_silence: false,
        clipping_warning: false,
        events_truncated: false
      },
      issues: [],
      semantic_review: "not_performed"
    };
  }

  const filter = `silencedetect=n=${silenceNoiseDb.toFixed(1)}dB:d=${silenceDurationSeconds.toFixed(3)},volumedetect`;
  const { stderr } = await runProcess(options.ffmpegPath ?? "ffmpeg", [
    "-hide_banner", "-nostdin", "-i", input, "-vn", "-af", filter, "-f", "null", "-"
  ], {
    ...options,
    timeoutMs: options.timeoutMs ?? 10 * 60 * 1000,
    maxStdoutBytes: 1024 * 1024,
    maxStderrBytes: options.maxStderrBytes ?? 2 * 1024 * 1024
  });

  const silenceSegments = [];
  let pendingSilenceStart = null;
  let truncated = false;
  const addSilence = (segment) => {
    if (silenceSegments.length < maxEvents) silenceSegments.push(segment);
    else truncated = true;
  };

  for (const line of stderr.split(/\r?\n/)) {
    const start = filterNumber(line, "silence_start");
    const end = filterNumber(line, "silence_end");
    const duration = filterNumber(line, "silence_duration");
    if (start !== null) {
      if (pendingSilenceStart !== null) {
        addSilence({
          start_seconds: pendingSilenceStart,
          end_seconds: null,
          duration_seconds: null
        });
      }
      pendingSilenceStart = start;
    }
    if (end !== null && pendingSilenceStart !== null) {
      addSilence({
        start_seconds: pendingSilenceStart,
        end_seconds: end,
        duration_seconds: duration ?? Math.max(0, end - pendingSilenceStart)
      });
      pendingSilenceStart = null;
    }
  }

  if (pendingSilenceStart !== null) {
    addSilence({
      start_seconds: pendingSilenceStart,
      end_seconds: mediaDurationSeconds,
      duration_seconds: mediaDurationSeconds === null
        ? null
        : Math.max(0, mediaDurationSeconds - pendingSilenceStart)
    });
  }

  const mean = parseDbField(stderr, "mean_volume");
  const peak = parseDbField(stderr, "max_volume");
  const clippingWarning = peak.seen && peak.value !== null && peak.value >= clippingWarningDb;
  const issues = [
    ...silenceSegments.map((segment) => ({
      severity: "warning",
      code: "silence_segment_detected",
      message: "A sustained low-level audio interval was detected; review whether it is intentional.",
      segment
    })),
    ...(clippingWarning ? [{
      severity: "warning",
      code: "peak_near_clipping",
      message: `Measured peak level ${peak.value.toFixed(1)} dBFS meets or exceeds the warning threshold of ${clippingWarningDb.toFixed(1)} dBFS.`,
      measured_peak_db: peak.value,
      threshold_db: clippingWarningDb
    }] : [])
  ];

  return {
    schema_version: "ultra.audio-anomaly-report.v1",
    status: "analyzed",
    audio_present: true,
    media_duration_seconds: mediaDurationSeconds,
    audio_stream_count: audio.length,
    audio_codec: audio[0]?.codec ?? null,
    silence_segments: silenceSegments,
    mean_volume_db: mean.value,
    max_volume_db: peak.value,
    peak_measurement_available: peak.seen,
    parameters,
    summary: {
      silence_segment_count: silenceSegments.length,
      has_long_silence: silenceSegments.length > 0,
      clipping_warning: clippingWarning,
      events_truncated: truncated
    },
    issues,
    semantic_review: "not_performed"
  };
}

/**
 * Analyze audio silence and peak levels locally. Findings are warnings only and never
 * modify audio or change render acceptance.
 */
export async function analyzeAudioAnomalies(filePath, options = {}) {
  const input = resolveLocalAssetPath(filePath, "filePath");
  const parameters = validateAudioAnomalyOptions(options);
  const probe = await probeMedia(input, options);
  return analyzeAudioAnomaliesWithProbe(input, probe, options, parameters);
}

/**
 * Render to a private temporary path. Publish the final file only after FFprobe and QC pass.
 * Failed renders and QC-rejected files are cleaned up without touching an existing destination.
 */

const SOURCE_TRIM_TOLERANCE_SECONDS = 0.05;

async function inspectRenderInputs(plan, options = {}) {
  const sourceCache = new Map();
  const decodeCache = new Map();
  const inputReports = [];
  const issues = [];

  const inspectPath = async (filePath) => {
    if (sourceCache.has(filePath)) return sourceCache.get(filePath);
    let result;
    let file;
    try {
      file = await stat(filePath);
    } catch (error) {
      result = { ok: false, code: "source_file_unavailable", message: error.message };
      sourceCache.set(filePath, result);
      return result;
    }
    if (!file.isFile()) {
      result = { ok: false, code: "source_not_regular_file", message: "Source path is not a regular file." };
      sourceCache.set(filePath, result);
      return result;
    }
    if (file.size <= 0) {
      result = { ok: false, code: "source_file_empty", message: "Source file is empty." };
      sourceCache.set(filePath, result);
      return result;
    }
    try {
      const probe = await probeMedia(filePath, options);
      result = { ok: true, file_size_bytes: file.size, probe };
    } catch (error) {
      result = { ok: false, code: "source_probe_failed", message: error.message };
    }
    sourceCache.set(filePath, result);
    return result;
  };

  const inspectDecode = async (filePath, source) => {
    if (decodeCache.has(filePath)) return decodeCache.get(filePath);
    const report = await validateMediaDecodeWithProbe(filePath, source.file_size_bytes, source.probe, options);
    decodeCache.set(filePath, report);
    return report;
  };

  for (const input of plan.inputs) {
    const source = await inspectPath(input.path);
    const report = {
      asset_id: input.asset_id,
      input_type: input.input_type,
      state: source.ok ? "ready" : "failed",
      file_size_bytes: source.ok ? source.file_size_bytes : null,
      media_duration_seconds: source.ok ? source.probe.duration_seconds : null,
      video_codec: source.ok ? source.probe.video?.codec ?? null : null,
      audio_stream_count: source.ok ? source.probe.audio.length : null,
      ...(options.deepMedia === true ? { deep_media_validation: null } : {})
    };

    if (!source.ok) {
      issues.push({
        path: `assets.${input.asset_id}`,
        code: source.code,
        message: source.message
      });
      inputReports.push(report);
      continue;
    }

    const probe = source.probe;
    const needsAudio = input.input_type === "audio";
    if (needsAudio && probe.audio.length === 0) {
      const issue = {
        path: `assets.${input.asset_id}`,
        code: "required_audio_stream_missing",
        message: "An audio timeline item must reference a source containing an audio stream."
      };
      issues.push(issue);
      report.state = "failed";
    }
    if (!needsAudio && !probe.video) {
      const issue = {
        path: `assets.${input.asset_id}`,
        code: "required_video_stream_missing",
        message: "A video or image timeline item must reference a source containing a video/image stream."
      };
      issues.push(issue);
      report.state = "failed";
    }

    const requiredStreamAvailable = needsAudio ? probe.audio.length > 0 : Boolean(probe.video);
    if (options.deepMedia === true && requiredStreamAvailable) {
      const decodeReport = await inspectDecode(input.path, source);
      report.deep_media_validation = decodeReport;
      if (decodeReport.status !== "passed") {
        issues.push({
          path: `assets.${input.asset_id}`,
          code: "source_decode_failed",
          message: "The source could not be fully decoded by FFmpeg.",
          decode_issues: decodeReport.issues
        });
        report.state = "failed";
      }
    }

    if (input.input_type !== "image") {
      const streamDuration = needsAudio
        ? probe.audio[0]?.duration_seconds ?? probe.duration_seconds
        : probe.video?.duration_seconds ?? probe.duration_seconds;
      if (typeof streamDuration === "number" && streamDuration > 0 &&
          input.source_end_seconds > streamDuration + SOURCE_TRIM_TOLERANCE_SECONDS) {
        const issue = {
          path: `timeline.assets.${input.asset_id}.end_seconds`,
          code: "source_trim_out_of_bounds",
          message: `Requested source end ${input.source_end_seconds.toFixed(3)} s exceeds measured source duration ${streamDuration.toFixed(3)} s.`,
          requested_end_seconds: input.source_end_seconds,
          source_duration_seconds: streamDuration
        };
        issues.push(issue);
        report.state = "failed";
      }
    }

    inputReports.push(report);
  }

  return {
    schema_version: "ultra.render-preflight.v1",
    accepted: issues.length === 0,
    input_count: plan.inputs.length,
    unique_source_count: sourceCache.size,
    deep_media_validation: {
      enabled: options.deepMedia === true,
      unique_sources_checked: decodeCache.size,
      passed_source_count: [...decodeCache.values()].filter((item) => item.status === "passed").length,
      failed_source_count: [...decodeCache.values()].filter((item) => item.status === "failed").length
    },
    inputs: inputReports,
    issues
  };
}

/**
 * Inspect local source paths, expected streams and trim bounds before an edit is rendered.
 * This is local FFprobe/stat validation; it does not invoke AI or alter source files.
 */
export async function preflightVideoProject(project, resolvedAssets, outputPath, options = {}) {
  const plan = buildFfmpegRenderPlan(project, resolvedAssets, outputPath, options);
  const report = await inspectRenderInputs(plan, options);
  report.timeline_integrity = analyzeTimelineIntegrity(project);
  return report;
}

export async function renderVideoProject(project, resolvedAssets, outputPath, options = {}) {
  const plan = buildFfmpegRenderPlan(project, resolvedAssets, outputPath, options);
  const preflight = await inspectRenderInputs(plan, options);
  preflight.timeline_integrity = analyzeTimelineIntegrity(project);
  if (!preflight.accepted) {
    const error = new Error("One or more render source inputs failed preflight validation.");
    error.code = "MEDIA_PREFLIGHT_FAILED";
    error.issues = preflight.issues;
    error.preflight = preflight;
    throw error;
  }
  const temporaryPath = makeTemporaryOutputPath(plan.output_path, project.output.container);
  const temporaryPlan = {
    ...plan,
    output_path: temporaryPath,
    args: [...plan.args.slice(0, -1), temporaryPath]
  };
  try {
    const execution = await executeFfmpegPlan(temporaryPlan, options);
    const file = await stat(temporaryPath);
    if (!file.isFile() || file.size <= 0) throw new Error("FFmpeg completed but did not produce a non-empty regular output file.");
    const probe = await probeMedia(temporaryPath, options);
    let segmentBoundaryQc = null;
    if (options.segmentBoundaryQc === true) {
      const videoTrack = project.timeline.tracks.find((track) => track.type === "video");
      const boundaries = videoTrack.items.slice(1).map((item, index) => ({
        boundary_id: "segment-" + (index + 1) + "-to-" + (index + 2),
        timeline_seconds: item.timeline_start_seconds,
        left_asset_id: videoTrack.items[index].asset_id,
        right_asset_id: item.asset_id
      }));
      segmentBoundaryQc = await analyzeSegmentBoundaries(temporaryPath, boundaries, options);
    }
    const hasAudioTrack = project.timeline.tracks.some((track) => track.type === "audio");
    const expectedCodec = project.output.container === "webm" ? "vp9" : "h264";
    const quality = evaluateVideoQuality(probe, {
      ...plan.expected,
      video_codec: expectedCodec,
      audio_required: hasAudioTrack
    });
    const sha256 = await sha256File(temporaryPath);
    const artifact = {
      file_path: null,
      size_bytes: file.size,
      sha256,
      container: probe.container,
      duration_seconds: probe.duration_seconds,
      video: probe.video,
      audio_stream_count: probe.audio.length
    };
    if (!quality.accepted) {
      return {
        state: "rendered_qc_failed",
        accepted: false,
        artifact,
        preflight,
        ...(segmentBoundaryQc ? { segment_boundary_qc: segmentBoundaryQc } : {}),
        quality,
        study: studyMediaProbe(probe),
        execution: { stderr: execution.stderr },
        plan
      };
    }
    await publishVerifiedOutput(temporaryPath, plan.output_path, options.overwrite === true);
    artifact.file_path = plan.output_path;
    return {
      state: "rendered_verified",
      accepted: true,
      artifact,
      preflight,
      ...(segmentBoundaryQc ? { segment_boundary_qc: segmentBoundaryQc } : {}),
      quality,
      study: studyMediaProbe(probe),
      execution: { stderr: execution.stderr },
      plan
    };
  } finally {
    // After a hard-link publish, the final and temporary names refer to the same verified file.
    // For every failure or QC rejection, this removes the temporary output and leaves the
    // destination untouched.
    await unlink(temporaryPath).catch(() => {});
  }
}
