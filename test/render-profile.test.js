import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { buildFfmpegRenderPlan } from "../src/editing.js";

const project = {
  schema_version: "ultra.video-project.v1",
  project_id: "thread-profile-test",
  assets: [{ asset_id: "clip", asset_ref: "fixture://clip" }],
  timeline: { tracks: [{
    track_id: "picture",
    type: "video",
    items: [{ asset_id: "clip", start_seconds: 0, end_seconds: 2, timeline_start_seconds: 0 }]
  }]},
  output: { width: 640, height: 360, fps: 30, aspect_ratio: "16:9", container: "mp4" },
  provenance: { created_by: "thread-profile-test" }
};
const assets = { clip: path.join(os.tmpdir(), "ultra-thread-profile-source.mp4") };
const output = path.join(os.tmpdir(), "ultra-thread-profile-output.mp4");

test("FFmpeg render plan supports a single-thread profile for low-power PCs", () => {
  const plan = buildFfmpegRenderPlan(project, assets, output, {
    crf: 27, preset: "ultrafast", threads: 1, filterThreads: 1
  });
  assert.ok(plan.args.includes("-threads"));
  assert.equal(plan.args[plan.args.indexOf("-threads") + 1], "1");
  assert.ok(plan.args.includes("-threads:v"));
  assert.equal(plan.args[plan.args.indexOf("-threads:v") + 1], "1");
  assert.ok(plan.args.includes("-filter_complex_threads"));
  assert.equal(plan.args[plan.args.indexOf("-filter_complex_threads") + 1], "1");
  assert.equal(plan.editing.encoder_threads, 1);
  assert.equal(plan.editing.decoder_threads, 1);
  assert.equal(plan.editing.filter_threads, 1);
});

test("FFmpeg render plan defaults to automatic thread allocation", () => {
  const plan = buildFfmpegRenderPlan(project, assets, output);
  assert.equal(plan.args[plan.args.indexOf("-threads:v") + 1], "0");
  assert.equal(plan.editing.encoder_threads, 0);
});

test("FFmpeg render plan rejects invalid thread counts", () => {
  assert.throws(() => buildFfmpegRenderPlan(project, assets, output, { threads: -1 }), /threads must be an integer/);
  assert.throws(() => buildFfmpegRenderPlan(project, assets, output, { filterThreads: 65 }), /filterThreads must be an integer/);
});
