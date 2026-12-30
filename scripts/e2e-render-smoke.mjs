import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(".");
const bin = path.join(root, "bin", "ultra.js");
const temp = mkdtempSync(path.join(os.tmpdir(), "ultra-e2e-"));
const source = path.join(temp, "source.mp4");
const projectFile = path.join(temp, "project.json");
const output = path.join(temp, "rendered.mp4");

function run(command, args, label) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${label} failed (exit ${result.status}): ${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

try {
  run("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-f", "lavfi",
    "-i", "testsrc2=size=320x240:rate=25", "-t", "2",
    "-an", "-c:v", "mpeg4", "-y", source
  ], "Synthetic source generation");

  const project = {
    schema_version: "ultra.video-project.v1",
    project_id: "public-ci-render-smoke",
    assets: [{ asset_id: "source", asset_ref: "synthetic://ci/source.mp4" }],
    timeline: {
      tracks: [{
        track_id: "main-video",
        type: "video",
        items: [{
          asset_id: "source",
          start_seconds: 0,
          end_seconds: 2,
          timeline_start_seconds: 0,
          fit: "contain"
        }]
      }]
    },
    output: {
      width: 320,
      height: 240,
      fps: 25,
      aspect_ratio: "4:3",
      container: "mp4"
    },
    provenance: { created_by: "ultra-local-ci-e2e" }
  };
  writeFileSync(projectFile, JSON.stringify(project, null, 2) + "\n");

  const renderOutput = run(process.execPath, [
    bin, "render", projectFile,
    "--asset", `source=${source}`,
    "--output", output
  ], "ULTRA render");
  const render = JSON.parse(renderOutput);
  assert.equal(render.state, "rendered_verified");
  assert.equal(render.accepted, true);
  assert.match(render.artifact.sha256, /^[a-f0-9]{64}$/);
  assert.ok(statSync(output).size > 0, "rendered MP4 must not be empty");

  const probeOutput = run("ffprobe", [
    "-v", "error", "-show_entries", "format=duration,format_name,size",
    "-show_entries", "stream=codec_type,codec_name,width,height,avg_frame_rate",
    "-of", "json", output
  ], "Rendered MP4 probe");
  const probe = JSON.parse(probeOutput);
  const video = probe.streams?.find((stream) => stream.codec_type === "video");
  assert.ok(video, "rendered MP4 must contain a video stream");
  assert.equal(video.width, 320);
  assert.equal(video.height, 240);
  assert.ok(Number(probe.format?.duration) >= 1.8, "rendered MP4 duration must be at least 1.8 seconds");

  process.stdout.write(JSON.stringify({
    status: "PASS",
    state: render.state,
    bytes: statSync(output).size,
    sha256: render.artifact.sha256,
    codec: video.codec_name,
    width: video.width,
    height: video.height,
    duration_seconds: Number(probe.format.duration)
  }, null, 2) + "\n");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
