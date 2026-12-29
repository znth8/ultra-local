import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createUltraServer } from "../src/server.js";

async function withStudio(run, extraEnv = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), "ultra-studio-test-"));
  const workspace = path.join(directory, "workspace");
  const server = createUltraServer({ ULTRA_WORKSPACE_DIR: workspace, ...extraEnv });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  try {
    await run(`http://127.0.0.1:${address.port}`, { directory, workspace });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(directory, { recursive: true, force: true });
  }
}

function testProject(assetId) {
  return {
    schema_version: "ultra.video-project.v1",
    project_id: "local-studio-test",
    assets: [{ asset_id: assetId, asset_ref: `local-upload://${assetId}` }],
    timeline: { tracks: [{
      track_id: "main-video",
      type: "video",
      items: [{ asset_id: assetId, start_seconds: 0, end_seconds: 1, timeline_start_seconds: 0 }]
    }]},
    output: { width: 160, height: 120, fps: 10, aspect_ratio: "4:3", container: "mp4" },
    provenance: { created_by: "ultra-local-studio-test" }
  };
}

test("local Studio serves its browser UI and runtime readiness without AI", async () => {
  await withStudio(async (base, paths) => {
    const page = await fetch(base + "/");
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(html, /ULTRA STUDIO/);
    assert.match(html, /Impor paket prompt/);
    assert.match(html, /Render video lokal/);

    const systemResponse = await fetch(base + "/v1/local/system");
    const system = await systemResponse.json();
    assert.equal(systemResponse.status, 200);
    assert.equal(system.mode, "local_offline");
    assert.equal(system.external_ai_required_for_local_editing, false);
    assert.equal(system.workspace_directory, paths.workspace);
  });
});

test("local asset uploads are streamed into the isolated workspace and listed by ID", async () => {
  await withStudio(async (base, paths) => {
    const assetId = "a".repeat(32);
    const bytes = Buffer.from("local-test-video-bytes");
    const query = new URLSearchParams({ id: assetId, name: "camera-test.mp4", kind: "video" });
    const response = await fetch(base + "/v1/local/assets/upload?" + query, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: bytes
    });
    const body = await response.json();
    assert.equal(response.status, 201);
    assert.equal(body.accepted, true);
    assert.equal(body.asset.asset_id, assetId);
    assert.equal(body.asset.file_name, "camera-test.mp4");
    assert.equal(body.asset.size_bytes, bytes.length);
    assert.equal(readFileSync(path.join(paths.workspace, "assets", assetId + ".mp4")).toString(), bytes.toString());

    const listed = await fetch(base + "/v1/local/assets");
    const assets = await listed.json();
    assert.equal(listed.status, 200);
    assert.equal(assets.assets.length, 1);
    assert.equal(assets.assets[0].asset_id, assetId);
    assert.equal(Object.hasOwn(assets.assets[0], "file_path"), false);
  });
});

test("local upload rejects unsupported file types and duplicate asset IDs", async () => {
  await withStudio(async (base) => {
    const assetId = "b".repeat(32);
    const unsupported = await fetch(base + "/v1/local/assets/upload?" + new URLSearchParams({
      id: assetId, name: "secret.exe", kind: "video"
    }), { method: "POST", body: Buffer.from("not media") });
    assert.equal(unsupported.status, 400);

    const query = new URLSearchParams({ id: assetId, name: "clip.mp4", kind: "video" });
    const first = await fetch(base + "/v1/local/assets/upload?" + query, { method: "POST", body: Buffer.from("first") });
    assert.equal(first.status, 201);
    const second = await fetch(base + "/v1/local/assets/upload?" + query, { method: "POST", body: Buffer.from("second") });
    assert.equal(second.status, 409);
  });
});

test("concurrent uploads cannot replace or delete an existing asset", async () => {
  await withStudio(async (base, paths) => {
    const assetId = "e".repeat(32);
    const query = new URLSearchParams({ id: assetId, name: "same-id.mp4", kind: "video" });
    const payloadA = Buffer.alloc(128 * 1024, 0x41);
    const payloadB = Buffer.alloc(128 * 1024, 0x42);
    const responses = await Promise.all([payloadA, payloadB].map(body => fetch(base + "/v1/local/assets/upload?" + query, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body
    })));
    const statuses = responses.map(response => response.status).sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409]);

    const listed = await fetch(base + "/v1/local/assets");
    const records = await listed.json();
    assert.equal(records.assets.length, 1);
    const saved = readFileSync(path.join(paths.workspace, "assets", assetId + ".mp4"));
    assert.equal(saved.length, payloadA.length);
    assert.ok(saved.equals(payloadA) || saved.equals(payloadB));
  });
});

test("local Studio rejects browser-origin requests from a different origin", async () => {
  await withStudio(async (base) => {
    const response = await fetch(base + "/v1/local/assets", {
      headers: { origin: "http://example.invalid" }
    });
    assert.equal(response.status, 403);
    const body = await response.json();
    assert.equal(body.error, "local_only");
  });
});

test("local Studio refuses to render projects that reference assets not uploaded to its workspace", async () => {
  await withStudio(async (base) => {
    const response = await fetch(base + "/v1/local/render", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project: testProject("c".repeat(32)), profile: "cpu_light" })
    });
    const body = await response.json();
    assert.equal(response.status, 404);
    assert.equal(body.error, "request_failed");
    assert.match(body.message, /was not found in the ULTRA workspace/);
  });
});

const realMediaAvailable =
  spawnSync("ffmpeg", ["-version"], { stdio: "ignore", timeout: 10_000 }).status === 0 &&
  spawnSync("ffprobe", ["-version"], { stdio: "ignore", timeout: 10_000 }).status === 0 &&
  (() => {
    const result = spawnSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8", timeout: 10_000 });
    return result.status === 0 && result.stdout.includes("libx264") && result.stdout.includes("aac");
  })();
const requireRealMedia = process.env.ULTRA_REQUIRE_REAL_MEDIA_TESTS === "1";

test("local Studio uploads, renders, verifies and serves a real MP4 from FFmpeg", {
  skip: !realMediaAvailable && !requireRealMedia
}, async () => {
  assert.equal(realMediaAvailable, true, "Real local Studio integration requires FFmpeg, FFprobe, libx264 and AAC.");
  await withStudio(async (base, paths) => {
    const source = path.join(paths.directory, "studio-source.mp4");
    const generation = spawnSync("ffmpeg", [
      "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=teal:s=160x120:r=10:d=1",
      "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-t", "1", "-y", source
    ], { encoding: "utf8", timeout: 60_000 });
    assert.equal(generation.status, 0, generation.stderr);

    const assetId = "d".repeat(32);
    const query = new URLSearchParams({ id: assetId, name: "studio-source.mp4", kind: "video" });
    const upload = await fetch(base + "/v1/local/assets/upload?" + query, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: readFileSync(source)
    });
    assert.equal(upload.status, 201);

    const response = await fetch(base + "/v1/local/render", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project: testProject(assetId), profile: "cpu_light", output_name: "studio-test.mp4" })
    });
    const rendered = await response.json();
    assert.equal(response.status, 200, JSON.stringify(rendered));
    assert.equal(rendered.accepted, true);
    assert.equal(rendered.state, "rendered_verified");
    assert.match(rendered.output.sha256, /^[a-f0-9]{64}$/);
    assert.ok(statSync(path.join(paths.workspace, "outputs", rendered.output.stored_name)).size > 0);

    const download = await fetch(base + "/v1/local/outputs/" + rendered.output.output_id + "/download");
    const file = Buffer.from(await download.arrayBuffer());
    assert.equal(download.status, 200);
    assert.ok(file.length > 0);
    assert.equal(download.headers.get("content-type"), "video/mp4");

    const outputs = await fetch(base + "/v1/local/outputs");
    const list = await outputs.json();
    assert.equal(list.outputs.length, 1);
    assert.equal(list.outputs[0].sha256, rendered.output.sha256);
  });
});
