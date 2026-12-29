import test from "node:test";
import assert from "node:assert/strict";
import { studyMediaProbe } from "../src/study.js";
import { evaluateVideoQuality } from "../src/quality.js";

const probe = {
  schema_version: "ultra.media-probe.v1",
  file_path: "/tmp/video.mp4",
  container: "mov,mp4,m4a,3gp,3g2,mj2",
  duration_seconds: 10,
  size_bytes: 12345,
  video: { codec: "h264", width: 1080, height: 1920, fps: 30, pixel_format: "yuv420p" },
  audio: [{ codec: "aac", sample_rate: 48000, channels: 2, channel_layout: "stereo" }]
};

test("produces technical study without inventing semantic analysis", () => {
  const report = studyMediaProbe(probe);
  assert.equal(report.analysis_level, "technical_metadata");
  assert.equal(report.semantic_analysis, "not_performed");
  assert.ok(report.not_evaluated.includes("camera_motion"));
  assert.equal(report.summary.fps, 30);
});

test("accepts matching measured media metadata", () => {
  const result = evaluateVideoQuality(probe, { width: 1080, height: 1920, fps: 30, container: "mp4", video_codec: "h264", duration_seconds: 10, audio_required: true });
  assert.equal(result.accepted, true);
  assert.equal(result.checks.checksum_verification, "not_performed");
});

test("rejects a wrong resolution, duration and missing audio", () => {
  const result = evaluateVideoQuality({ ...probe, audio: [] }, { width: 720, height: 1280, fps: 30, duration_seconds: 20, audio_required: true });
  assert.equal(result.accepted, false);
  assert.ok(result.issues.length >= 3);
});
