import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, statSync, mkdirSync, copyFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(".");
const bin = path.join(root, "bin", "ultra.js");
const temp = mkdtempSync(path.join(os.tmpdir(), "ultra-e2e-"));
const source = path.join(temp, "source.mp4");
const projectFile = path.join(temp, "project.json");
const output = path.join(temp, "rendered.mp4");
const photoA = path.join(temp, "photo-a.png");
const photoB = path.join(temp, "photo-b.png");
const photoProjectFile = path.join(temp, "photo-project.json");
const photoOutput = path.join(temp, "photo-sequence.mp4");

function run(command, args, label) {
  const result = spawnSync(command, args, {
    cwd: root, encoding: "utf8", timeout: 120_000,
    maxBuffer: 4 * 1024 * 1024, windowsHide: true
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${label} failed (exit ${result.status}): ${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

function probeVideo(filePath, label, minimumDuration) {
  const probe = JSON.parse(run("ffprobe", [
    "-v", "error", "-show_entries", "format=duration,format_name,size",
    "-show_entries", "stream=codec_type,codec_name,width,height,avg_frame_rate",
    "-of", "json", filePath
  ], label));
  const video = probe.streams?.find((stream) => stream.codec_type === "video");
  assert.ok(video, `${label} must contain a video stream`);
  assert.equal(video.width, 320);
  assert.equal(video.height, 240);
  assert.ok(Number(probe.format?.duration) >= minimumDuration, `${label} duration must be at least ${minimumDuration} seconds`);
  return { probe, video };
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
        track_id: "main-video", type: "video",
        items: [{
          asset_id: "source", start_seconds: 0, end_seconds: 2,
          timeline_start_seconds: 0, fit: "contain"
        }]
      }]
    },
    output: { width: 320, height: 240, fps: 25, aspect_ratio: "4:3", container: "mp4" },
    provenance: { created_by: "ultra-local-ci-e2e" }
  };
  writeFileSync(projectFile, JSON.stringify(project, null, 2) + "\n");

  const render = JSON.parse(run(process.execPath, [
    bin, "render", projectFile, "--asset", `source=${source}`, "--output", output
  ], "ULTRA video render"));
  assert.equal(render.state, "rendered_verified");
  assert.equal(render.accepted, true);
  assert.match(render.artifact.sha256, /^[a-f0-9]{64}$/);
  assert.ok(statSync(output).size > 0, "rendered MP4 must not be empty");
  assert.equal(statSync(output).size, render.artifact.size_bytes, "rendered MP4 size must match the render receipt");
  const videoSha256Readback = createHash("sha256").update(readFileSync(output)).digest("hex");
  assert.equal(videoSha256Readback, render.artifact.sha256, "rendered MP4 SHA-256 must match the independent post-publish read-back");
  const videoResult = probeVideo(output, "Rendered MP4", 1.8);

  // Exercise the image-sequence path, including deterministic Ken Burns-style zoom.
  run("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-f", "lavfi",
    "-i", "testsrc2=size=320x240:rate=1", "-frames:v", "1", "-y", photoA
  ], "Synthetic photo A generation");
  run("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-f", "lavfi",
    "-i", "smptebars=size=320x240:rate=1", "-frames:v", "1", "-y", photoB
  ], "Synthetic photo B generation");

  const photoProject = {
    schema_version: "ultra.video-project.v1",
    project_id: "public-ci-photo-sequence-smoke",
    assets: [
      { asset_id: "photo-a", asset_ref: "synthetic://ci/photo-a.png" },
      { asset_id: "photo-b", asset_ref: "synthetic://ci/photo-b.png" }
    ],
    timeline: {
      tracks: [{
        track_id: "photo-sequence", type: "video",
        items: [
          { asset_id: "photo-a", media_type: "image", start_seconds: 0, end_seconds: 1.5, timeline_start_seconds: 0, fit: "cover", motion: "slow_zoom_in" },
          { asset_id: "photo-b", media_type: "image", start_seconds: 0, end_seconds: 1.5, timeline_start_seconds: 1.5, fit: "contain", motion: "none" }
        ]
      }]
    },
    output: { width: 320, height: 240, fps: 25, aspect_ratio: "4:3", container: "mp4" },
    provenance: { created_by: "ultra-local-ci-image-sequence-e2e", source_kind: "synthetic" }
  };
  writeFileSync(photoProjectFile, JSON.stringify(photoProject, null, 2) + "\n");
  const photoRender = JSON.parse(run(process.execPath, [
    bin, "render", photoProjectFile,
    "--asset", `photo-a=${photoA}`,
    "--asset", `photo-b=${photoB}`,
    "--output", photoOutput
  ], "ULTRA image-sequence render"));
  assert.equal(photoRender.state, "rendered_verified");
  assert.equal(photoRender.accepted, true);
  assert.match(photoRender.artifact.sha256, /^[a-f0-9]{64}$/);
  assert.ok(statSync(photoOutput).size > 0, "photo-sequence MP4 must not be empty");
  assert.equal(statSync(photoOutput).size, photoRender.artifact.size_bytes, "photo-sequence MP4 size must match the render receipt");
  const photoSha256Readback = createHash("sha256").update(readFileSync(photoOutput)).digest("hex");
  assert.equal(photoSha256Readback, photoRender.artifact.sha256, "photo-sequence MP4 SHA-256 must match the independent post-publish read-back");
  const photoResult = probeVideo(photoOutput, "Photo-sequence MP4", 2.8);

  const evidence = {
    schema_version: "ultra.render-evidence.v1",
    outputs: [
      {
        artifact: "rendered.mp4", state: render.state, sha256: render.artifact.sha256,
        sha256_readback: videoSha256Readback, bytes: statSync(output).size, media: {
          container: videoResult.probe.format?.format_name ?? "unknown",
          codec: videoResult.video.codec_name, width: videoResult.video.width,
          height: videoResult.video.height, duration_seconds: Number(videoResult.probe.format.duration),
          frame_rate: videoResult.video.avg_frame_rate
        }, project_id: project.project_id
      },
      {
        artifact: "photo-sequence.mp4", state: photoRender.state, sha256: photoRender.artifact.sha256,
        sha256_readback: photoSha256Readback, bytes: statSync(photoOutput).size, media: {
          container: photoResult.probe.format?.format_name ?? "unknown",
          codec: photoResult.video.codec_name, width: photoResult.video.width,
          height: photoResult.video.height, duration_seconds: Number(photoResult.probe.format.duration),
          frame_rate: photoResult.video.avg_frame_rate
        }, project_id: photoProject.project_id
      }
    ],
    provenance: {
      created_by: "ultra-local-ci-e2e", source_kind: "synthetic",
      repository: process.env.GITHUB_REPOSITORY ?? "local",
      commit: process.env.GITHUB_SHA ?? "local"
    }
  };

  if (process.env.ULTRA_E2E_ARTIFACT_DIR) {
    const evidenceDir = path.resolve(process.env.ULTRA_E2E_ARTIFACT_DIR);
    mkdirSync(evidenceDir, { recursive: true });
    copyFileSync(output, path.join(evidenceDir, "rendered.mp4"));
    copyFileSync(photoOutput, path.join(evidenceDir, "photo-sequence.mp4"));
    writeFileSync(path.join(evidenceDir, "render-evidence.json"), JSON.stringify(evidence, null, 2) + "\n");
  }

  process.stdout.write(JSON.stringify({ status: "PASS", ...evidence }, null, 2) + "\n");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
