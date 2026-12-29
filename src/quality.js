function issue(path, code, message) { return { path, code, message }; }

function containerMatches(measured, expected) {
  if (typeof measured !== "string") return false;
  const names = measured.toLowerCase().split(",").map((item) => item.trim());
  if (expected === "mp4") return names.includes("mp4") || names.includes("mov");
  if (expected === "mov") return names.includes("mov");
  if (expected === "webm") return names.includes("webm") || names.includes("matroska");
  return names.includes(expected);
}

/** Compare measured media-probe metadata with explicit delivery requirements. */
export function evaluateVideoQuality(probe, expected = {}) {
  const issues = [];
  if (!probe || probe.schema_version !== "ultra.media-probe.v1") {
    return { accepted: false, issues: [issue("$probe", "invalid", "A valid media probe is required.")], checks: {} };
  }
  const video = probe.video;
  if (!video) issues.push(issue("video", "missing", "No video stream was found."));
  else {
    for (const key of ["width", "height"]) {
      if (expected[key] !== undefined && video[key] !== expected[key]) issues.push(issue(`video.${key}`, "mismatch", `Expected ${expected[key]}, measured ${video[key]}.`));
    }
    if (expected.fps !== undefined && (typeof video.fps !== "number" || Math.abs(video.fps - expected.fps) > 0.02)) {
      issues.push(issue("video.fps", "mismatch", "Measured frame rate does not match the requested value within 0.02 FPS."));
    }
    if (expected.video_codec && video.codec !== expected.video_codec) issues.push(issue("video.codec", "mismatch", "Video codec does not match the requested codec."));
  }
  if (expected.container !== undefined && !containerMatches(probe.container, expected.container)) {
    issues.push(issue("container", "mismatch", "Measured container does not match the requested container."));
  }
  if (expected.duration_seconds !== undefined) {
    const tolerance = Math.max(0.5, expected.duration_seconds * 0.05);
    if (typeof probe.duration_seconds !== "number" || Math.abs(probe.duration_seconds - expected.duration_seconds) > tolerance) {
      issues.push(issue("duration_seconds", "mismatch", "Measured duration is outside the allowed tolerance."));
    }
  }
  if (expected.audio_required === true && (!Array.isArray(probe.audio) || probe.audio.length === 0)) {
    issues.push(issue("audio", "missing", "An audio stream is required but none was found."));
  }
  if (expected.audio_required === false && Array.isArray(probe.audio) && probe.audio.length > 0) {
    issues.push(issue("audio", "unexpected", "Audio was not requested but an audio stream is present."));
  }
  const failed = new Set(issues.map((item) => item.path));
  return {
    accepted: issues.length === 0,
    issues,
    checks: {
      media_probe: "passed",
      stream_metadata: video ? "measured" : "failed",
      container: expected.container === undefined ? "not_requested" : (failed.has("container") ? "failed" : "passed"),
      duration: expected.duration_seconds === undefined ? "not_requested" : (failed.has("duration_seconds") ? "failed" : "passed"),
      audio_presence: expected.audio_required === undefined ? "not_requested" : (failed.has("audio") ? "failed" : "passed"),
      black_frame_detection: "not_performed",
      frozen_frame_detection: "not_performed",
      semantic_content_review: "not_performed",
      checksum_verification: "not_performed"
    }
  };
}
