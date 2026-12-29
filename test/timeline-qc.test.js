import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { analyzeTimelineIntegrity, analyzeFrameIntegrity } from "../src/index.js";

function validProject() {
  return {
    schema_version: "ultra.video-project.v1",
    project_id: "timeline-qc-test",
    assets: [{ asset_id: "clip", asset_ref: "asset://clip" }],
    timeline: { tracks: [{
      track_id: "video-main",
      type: "video",
      items: [
        { asset_id: "clip", start_seconds: 0, end_seconds: 2, timeline_start_seconds: 0 },
        { asset_id: "clip", start_seconds: 2, end_seconds: 4, timeline_start_seconds: 2 }
      ]
    }]},
    output: { width: 320, height: 240, fps: 30, container: "mp4" },
    provenance: { created_by: "test" }
  };
}

test("timeline integrity reports gaps, overlaps, duplicate segments and timestamp order", () => {
  const project = validProject();
  project.timeline.tracks[0].items = [
    { asset_id: "clip", start_seconds: 0, end_seconds: 2, timeline_start_seconds: 0 },
    { asset_id: "clip", start_seconds: 0, end_seconds: 2, timeline_start_seconds: 2 },
    { asset_id: "clip", start_seconds: 3, end_seconds: 4, timeline_start_seconds: 3.5 },
    { asset_id: "clip", start_seconds: 4, end_seconds: 5, timeline_start_seconds: 3 }
  ];
  const report = analyzeTimelineIntegrity(project);
  assert.equal(report.schema_version, "ultra.timeline-integrity-report.v1");
  assert.equal(report.render_gate, "not_applied");
  assert.ok(report.issues.some((item) => item.code === "duplicate_segment_reference"));
  assert.ok(report.issues.some((item) => item.code === "video_timeline_overlap"));
  assert.ok(report.issues.some((item) => item.code === "non_monotonic_timeline_order"));
  assert.equal(report.issues.some((item) => item.code === "video_timeline_gap"), false);
});

test("timeline integrity identifies uncovered audio and malformed timeline items", () => {
  const project = validProject();
  project.timeline.tracks.push({
    track_id: "music",
    type: "audio",
    items: [{ asset_id: "music", start_seconds: 0, end_seconds: 1, timeline_start_seconds: 0.5 }]
  });
  project.timeline.tracks[0].items[0].end_seconds = 0;
  const report = analyzeTimelineIntegrity(project);
  assert.ok(report.issues.some((item) => item.code === "invalid_timing"));
  assert.ok(report.issues.some((item) => item.code === "audio_leading_gap"));
  assert.ok(report.issues.some((item) => item.code === "audio_ends_before_video"));
});

test("timeline integrity identifies a leading video gap and editor incompatibility", () => {
  const project = validProject();
  project.timeline.tracks[0].items[0].timeline_start_seconds = 1;
  project.timeline.tracks[0].items[1].timeline_start_seconds = 3;
  const report = analyzeTimelineIntegrity(project);
  assert.ok(report.issues.some((item) => item.code === "video_leading_gap"));
  assert.equal(report.editor_compatible, false);
});

test("timeline integrity treats simultaneous audio items as intentional mixing", () => {
  const project = validProject();
  project.assets.push({ asset_id: "music-two", asset_ref: "asset://music-two" });
  project.timeline.tracks.push({
    track_id: "music",
    type: "audio",
    items: [
      { asset_id: "music", start_seconds: 0, end_seconds: 4, timeline_start_seconds: 0 },
      { asset_id: "music-two", start_seconds: 0, end_seconds: 4, timeline_start_seconds: 0 }
    ]
  });
  const report = analyzeTimelineIntegrity(project);
  assert.equal(report.issues.some((item) => item.code === "duplicate_timeline_timestamp"), false);
  assert.equal(report.issues.some((item) => item.code === "audio_coverage_gap"), false);
  assert.equal(report.editor_compatible, true);
});

test("timeline integrity validates configurable tolerances", () => {
  assert.throws(() => analyzeTimelineIntegrity(validProject(), { toleranceSeconds: 2 }), /toleranceSeconds/);
});

function frameHashSpawn(timestampRows) {
  const calls = [];
  const spawnImpl = (binary, args, options) => {
    calls.push({ binary, args, options });
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    queueMicrotask(() => {
      if (binary === "ffprobe") {
        child.stdout.write(JSON.stringify({
          streams: [{
            index: 0, codec_type: "video", codec_name: "h264", width: 160, height: 120,
            avg_frame_rate: "10/1", duration: "1", start_time: "0"
          }],
          format: { format_name: "mov,mp4", duration: "1", size: "1000" }
        }));
      } else {
        child.stdout.write(["#format: frame checksums", "#version: 2", "#hash: SHA256", "#tb 0: 1/10", ...timestampRows, ""].join("\n"));
      }
      child.stdout.end();
      child.stderr.end();
      child.emit("close", 0, null);
    });
    return child;
  };
  return { spawnImpl, calls };
}

test("frame integrity hashes decoded frames and reports exact consecutive duplicates", async () => {
  const rows = [
    "0, 0, 0, 1, 4, aaaaaaaa",
    "0, 1, 1, 1, 4, aaaaaaaa",
    "0, 2, 2, 1, 4, bbbbbbbb",
    "0, 3, 3, 1, 4, cccccccc",
    "0, 4, 4, 1, 4, dddddddd"
  ];
  const { spawnImpl, calls } = frameHashSpawn(rows);
  const report = await analyzeFrameIntegrity("/tmp/frame-qc.mp4", { spawnImpl, maxFrames: 10 });
  assert.equal(report.status, "analyzed");
  assert.equal(report.frame_count, 5);
  assert.equal(report.duplicate_frame_count, 1);
  assert.equal(report.duplicate_runs.length, 1);
  assert.equal(report.duplicate_runs[0].repeated_frame_count, 1);
  assert.equal(report.scan_complete, true);
  assert.equal(calls[1].binary, "ffmpeg");
  assert.ok(calls[1].args.includes("framehash"));
  assert.ok(calls[1].args.includes("sha256"));
  assert.ok(calls[1].args.includes("10"));
});

test("frame integrity reports repeated and non-monotonic presentation timestamps", async () => {
  const rows = [
    "0, 0, 0, 1, 4, aaaaaaaa",
    "0, 1, 1, 1, 4, bbbbbbbb",
    "0, 2, 1, 1, 4, cccccccc",
    "0, 3, 10, 1, 4, dddddddd",
    "0, 4, 9, 1, 4, eeeeeeee"
  ];
  const { spawnImpl } = frameHashSpawn(rows);
  const report = await analyzeFrameIntegrity("/tmp/frame-timestamps.mp4", { spawnImpl, maxFrames: 10 });
  assert.ok(report.issues.some((item) => item.code === "duplicate_presentation_timestamp"));
  assert.ok(report.issues.some((item) => item.code === "non_monotonic_presentation_timestamp"));
  assert.ok(report.issues.some((item) => item.code === "presentation_timestamp_gap"));
});
