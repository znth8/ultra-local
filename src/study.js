/** Build a factual technical study from ffprobe output; no semantic AI claims are made. */
export function studyMediaProbe(probe) {
  if (!probe || probe.schema_version !== "ultra.media-probe.v1") {
    throw new TypeError("A valid ultra.media-probe.v1 result is required.");
  }
  const video = probe.video;
  return {
    schema_version: "ultra.video-study.v1",
    analysis_level: "technical_metadata",
    semantic_analysis: "not_performed",
    summary: {
      duration_seconds: probe.duration_seconds,
      container: probe.container,
      size_bytes: probe.size_bytes,
      bitrate_bits_per_second: probe.bitrate_bits_per_second ?? null,
      video_codec: video?.codec ?? null,
      resolution: video?.width && video?.height ? { width: video.width, height: video.height } : null,
      fps: video?.fps ?? null,
      audio_stream_count: Array.isArray(probe.audio) ? probe.audio.length : 0,
      audio_streams: Array.isArray(probe.audio) ? probe.audio : []
    },
    observations: [
      ...(video ? [] : [{ code: "video_stream_missing", severity: "error" }]),
      ...(!probe.audio?.length ? [{ code: "audio_stream_missing", severity: "info" }] : [])
    ],
    not_evaluated: ["scene_semantics", "objects_and_people", "camera_motion", "visual_quality", "speech_transcript", "music_and_sound_events"],
    source: { file_path: probe.file_path }
  };
}
