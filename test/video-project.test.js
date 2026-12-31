import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { validateVideoProject } from "../src/video-project.js";
import { buildFfmpegRenderPlan } from "../src/editing.js";

const project = {
  schema_version: "ultra.video-project.v1",
  project_id: "demo-project",
  assets: [
    { asset_id: "clip-a", asset_ref: "asset://clip-a" },
    { asset_id: "clip-b", asset_ref: "asset://clip-b" },
    { asset_id: "music", asset_ref: "asset://music" }
  ],
  timeline: { tracks: [
    { track_id: "v1", type: "video", items: [
      { asset_id: "clip-a", start_seconds: 1, end_seconds: 6, timeline_start_seconds: 0, fit: "contain" },
      { asset_id: "clip-b", start_seconds: 0, end_seconds: 5, timeline_start_seconds: 5, fit: "cover" }
    ]},
    { track_id: "a1", type: "audio", items: [
      { asset_id: "music", start_seconds: 0, end_seconds: 11, timeline_start_seconds: 0, gain: 0.7 }
    ]}
  ]},
  output: { width: 1080, height: 1920, fps: 30, aspect_ratio: "9:16", container: "mp4" },
  provenance: { created_by: "test", source_project_ref: "fixture" }
};
const tempPath = (name) => path.join(os.tmpdir(), name);
const paths = { "clip-a": tempPath("ultra-clip-a.mp4"), "clip-b": tempPath("ultra-clip-b.mp4"), music: tempPath("ultra-music.wav") };
const finalOutput = tempPath("ultra-final.mp4");

test("validates a non-destructive multi-clip project and duration", () => {
  const result = validateVideoProject(project);
  assert.equal(result.valid, true, JSON.stringify(result.issues));
  assert.equal(result.duration_seconds, 10);
});

test("rejects timeline gaps and unknown source assets", () => {
  const invalid = structuredClone(project);
  invalid.timeline.tracks[0].items[1].timeline_start_seconds = 6;
  invalid.timeline.tracks[0].items[0].asset_id = "missing";
  const result = validateVideoProject(invalid);
  assert.equal(result.valid, false);
  assert.ok(result.issues.some((item) => item.code === "video_gap_or_overlap"));
  assert.ok(result.issues.some((item) => item.code === "asset_missing"));
});

test("compiles safe argv with trims, aspect fitting, concat and audio mix", () => {
  const plan = buildFfmpegRenderPlan(project, paths, finalOutput);
  assert.equal(plan.schema_version, "ultra.ffmpeg-render-plan.v1");
  assert.equal(plan.editing.video_segments, 2);
  assert.equal(plan.editing.audio_segments, 1);
  const filterIndex = plan.args.indexOf("-filter_complex");
  const filterGraph = plan.args[filterIndex + 1];
  assert.ok(filterGraph.includes("concat=n=2:v=1:a=0[outv]"));
  assert.ok(filterGraph.includes("volume=0.700"));
  assert.equal(plan.args.includes("-y"), false);
  assert.equal(plan.args[plan.args.length - 1], finalOutput);
  assert.equal(plan.expected.duration_seconds, 10);
});

test("rejects relative or URL asset paths and source overwrite", () => {
  assert.throws(() => buildFfmpegRenderPlan(project, { ...paths, music: "https://example.com/music.wav" }, tempPath("ultra-out.mp4")));
  assert.throws(() => buildFfmpegRenderPlan(project, paths, paths["clip-a"]), /must not overwrite/);
});

test("requires an explicit overwrite option before replacing output", () => {
  const plan = buildFfmpegRenderPlan(project, paths, finalOutput, { overwrite: true });
  assert.ok(plan.args.includes("-y"));
});


test("checks audio coverage after the complete video duration is known", () => {
  const invalid = structuredClone(project);
  invalid.timeline.tracks[1].items[0].end_seconds = 9;
  invalid.timeline.tracks.reverse();
  const result = validateVideoProject(invalid);
  assert.equal(result.valid, false);
  assert.ok(result.issues.some((item) => item.code === "audio_too_short"));
});

test("rejects dimensions that are incompatible with the initial yuv420p profile", () => {
  const invalid = structuredClone(project);
  invalid.output.width = 1079;
  const result = validateVideoProject(invalid);
  assert.ok(result.issues.some((item) => item.path === "output.width"));
});

test("rejects encoder option injection through an invalid CRF value", () => {
  assert.throws(() => buildFfmpegRenderPlan(project, paths, finalOutput, { crf: "18 -y" }), /crf must be an integer/);
});


test("validates still images as offline video timeline sources", () => {
  const imageProject = {
    schema_version: "ultra.video-project.v1",
    project_id: "image-sequence",
    assets: [
      { asset_id: "still-a", asset_ref: "iris://still-a" },
      { asset_id: "still-b", asset_ref: "iris://still-b" }
    ],
    timeline: { tracks: [{ track_id: "picture", type: "video", items: [
      { asset_id: "still-a", media_type: "image", start_seconds: 0, end_seconds: 3, timeline_start_seconds: 0, fit: "cover", motion: "slow_zoom_in" },
      { asset_id: "still-b", media_type: "image", start_seconds: 0, end_seconds: 3, timeline_start_seconds: 3, fit: "contain" }
    ]}]},
    output: { width: 1280, height: 720, fps: 30, aspect_ratio: "16:9", container: "mp4" },
    provenance: { created_by: "ultra-offline" }
  };
  const validation = validateVideoProject(imageProject);
  assert.equal(validation.valid, true, JSON.stringify(validation.issues));
  assert.equal(validation.duration_seconds, 6);
});

test("compiles still images into video with optional slow zoom motion", () => {
  const imageProject = {
    schema_version: "ultra.video-project.v1",
    project_id: "image-sequence-render",
    assets: [{ asset_id: "still", asset_ref: "iris://still" }],
    timeline: { tracks: [{ track_id: "picture", type: "video", items: [
      { asset_id: "still", media_type: "image", start_seconds: 0, end_seconds: 4, timeline_start_seconds: 0, fit: "cover", motion: "slow_zoom_in" }
    ]}]},
    output: { width: 1280, height: 720, fps: 30, aspect_ratio: "16:9", container: "mp4" },
    provenance: { created_by: "ultra-offline" }
  };
  const stillPath = tempPath("ultra-still.jpg");
  const plan = buildFfmpegRenderPlan(imageProject, { still: stillPath }, tempPath("ultra-slideshow.mp4"));
  assert.ok(plan.args.includes("-loop"));
  assert.ok(plan.args.includes("1"));
  assert.ok(plan.args.includes(stillPath));
  assert.equal(plan.args[plan.args.indexOf("-framerate") + 1], "1");
  const graph = plan.args[plan.args.indexOf("-filter_complex") + 1];
  assert.ok(graph.includes("zoompan"));
  assert.ok(graph.includes("concat=n=1:v=1:a=0[outv]"));
});

test("rejects unsupported image motion effects", () => {
  const invalid = structuredClone(project);
  invalid.timeline.tracks[0].items[0].media_type = "image";
  invalid.timeline.tracks[0].items[0].motion = "free-form-filter";
  const result = validateVideoProject(invalid);
  assert.ok(result.issues.some((item) => item.path.endsWith(".motion")));
});
