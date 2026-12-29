import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { analyzeSegmentBoundaries } from "../src/index.js";

function boundarySpawn({ leftPts = 9, rightPts = 10, leftHash = "aaaaaaaa", rightHash = "bbbbbbbb", stderr = "" } = {}) {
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
            avg_frame_rate: "10/1", duration: "2", start_time: "0"
          }],
          format: { format_name: "mov,mp4", duration: "2", size: "1000" }
        }));
      } else {
        child.stdout.write([
          "#format: frame checksums",
          "#version: 2",
          "#hash: SHA256",
          "#tb 0: 1/10",
          `0, 0, ${leftPts}, 1, 4, ${leftHash}`,
          `0, 1, ${rightPts}, 1, 4, ${rightHash}`,
          ""
        ].join("\n"));
        child.stderr.write(stderr);
      }
      child.stdout.end();
      child.stderr.end();
      child.emit("close", 0, null);
    });
    return child;
  };
  return { spawnImpl, calls };
}

test("segment boundary QC compares the decoded frames on either side of a join", async () => {
  const { spawnImpl, calls } = boundarySpawn();
  const report = await analyzeSegmentBoundaries("/tmp/join.mp4", [
    { boundary_id: "cut-1", timeline_seconds: 1, left_asset_id: "red", right_asset_id: "blue" }
  ], { spawnImpl });
  assert.equal(report.schema_version, "ultra.segment-boundary-report.v1");
  assert.equal(report.status, "analyzed");
  assert.equal(report.summary.checked, 1);
  assert.equal(report.boundaries[0].left_frame.timestamp_seconds, 0.9);
  assert.equal(report.boundaries[0].right_frame.timestamp_seconds, 1);
  assert.equal(report.boundaries[0].duplicate_boundary_frame, false);
  assert.equal(report.summary.timestamp_gap_boundaries, 0);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].binary, "ffprobe");
  assert.equal(calls[1].binary, "ffmpeg");
  assert.ok(calls[1].args.includes("-copyts"));
  assert.ok(calls[1].args.includes("framehash"));
  assert.ok(calls[1].args.some((arg) => String(arg).includes("blackdetect")));
});

test("segment boundary QC warns about identical decoded frames across a join", async () => {
  const { spawnImpl } = boundarySpawn({ leftHash: "aaaaaaaa", rightHash: "aaaaaaaa" });
  const report = await analyzeSegmentBoundaries("/tmp/join.mp4", [1], { spawnImpl });
  assert.equal(report.boundaries[0].duplicate_boundary_frame, true);
  assert.ok(report.issues.some((item) => item.code === "identical_frames_across_boundary"));
  assert.equal(report.render_gate, "not_applied");
});

test("segment boundary QC reports timestamp gaps and black intervals near a join", async () => {
  const { spawnImpl } = boundarySpawn({
    leftPts: 8,
    rightPts: 11,
    stderr: "[blackdetect @ 0x1] black_start:0.950000 black_end:1.050000 black_duration:0.100000\n"
  });
  const report = await analyzeSegmentBoundaries("/tmp/join.mp4", [1], { spawnImpl });
  assert.ok(report.issues.some((item) => item.code === "timestamp_gap_across_boundary"));
  assert.ok(report.issues.some((item) => item.code === "black_interval_at_boundary"));
  assert.equal(report.summary.black_boundaries, 1);
});

test("segment boundary QC accepts an empty boundary set without invoking FFmpeg", async () => {
  let spawned = false;
  const report = await analyzeSegmentBoundaries("/tmp/one-clip.mp4", [], {
    spawnImpl: () => { spawned = true; throw new Error("must not spawn"); }
  });
  assert.equal(report.status, "not_applicable");
  assert.equal(spawned, false);
});

test("segment boundary QC validates unique identifiers, ordering and sampling limits", async () => {
  await assert.rejects(analyzeSegmentBoundaries("/tmp/join.mp4", [0]), /positive finite/);
  await assert.rejects(analyzeSegmentBoundaries("/tmp/join.mp4", [
    { boundary_id: "same", timeline_seconds: 1 },
    { boundary_id: "same", timeline_seconds: 2 }
  ]), /unique/);
  await assert.rejects(analyzeSegmentBoundaries("/tmp/join.mp4", [1, 1.0005]), /at least 1 ms apart/);
  await assert.rejects(analyzeSegmentBoundaries("/tmp/join.mp4", Array.from({ length: 101 }, (_, i) => i + 1)), /At most 100/);
  await assert.rejects(analyzeSegmentBoundaries("/tmp/join.mp4", [1], { boundaryTimeoutMs: 0 }), /boundaryTimeoutMs/);
  await assert.rejects(analyzeSegmentBoundaries("/tmp/join.mp4", [1], { maxBoundaryOutputBytes: 17 * 1024 * 1024 }), /maxBoundaryOutputBytes/);
});
