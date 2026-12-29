import http from "node:http";
import { spawnSync } from "node:child_process";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import os from "node:os";
import path from "node:path";
import { validateVideoProject } from "./video-project.js";
import { probeMedia, renderVideoProject } from "./media-runtime.js";
import { getUltraCapabilities } from "./capabilities.js";
import { createLocalWorkspace } from "./local-workspace.js";

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const PUBLIC_HTML = new URL("../public/index.html", import.meta.url);
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);

function send(response, status, body) {
  if (response.headersSent) return;
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  response.end(JSON.stringify(body));
}
async function readJson(request) {
  const mediaType = (request.headers["content-type"] || "").split(";", 1)[0].trim().toLowerCase();
  if (mediaType !== "application/json" && !mediaType.endsWith("+json")) {
    const error = new Error("Content-Type must be application/json."); error.statusCode = 415; throw error;
  }
  let size = 0; const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) { const error = new Error("Request body exceeds 2 MiB."); error.statusCode = 413; throw error; }
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { const error = new Error("Request body must be valid JSON."); error.statusCode = 400; throw error; }
}
function isLocalRequest(request) {
  const host = String(request.headers.host || "").toLowerCase();
  const hostname = host.startsWith("[") ? host.slice(1, host.indexOf("]")) : host.split(":")[0];
  if (!LOCAL_HOSTS.has(hostname)) return false;
  const origin = request.headers.origin;
  if (!origin) return true;
  try { const parsed = new URL(origin); return LOCAL_HOSTS.has(parsed.hostname.toLowerCase()) && parsed.host.toLowerCase() === host; }
  catch { return false; }
}
function executableVersion(binary, configuredPath) {
  const command = configuredPath || binary;
  const result = spawnSync(command, ["-version"], { encoding: "utf8", timeout: 10000, maxBuffer: 1024 * 1024, windowsHide: true });
  if (result.error || result.status !== 0) return { available: false, version: null, executable: command, error: result.error?.code ?? null };
  return { available: true, version: (result.stdout || result.stderr || "").split("\n")[0].trim(), executable: command };
}
function safeRenderProfile(value) {
  const profiles = {
    cpu_light: { crf: 27, preset: "ultrafast", threads: 1, filterThreads: 1 },
    balanced: { crf: 23, preset: "veryfast", threads: 2, filterThreads: 2 },
    quality: { crf: 20, preset: "medium", threads: 0, filterThreads: 0 }
  };
  return profiles[value] ? { key: value, ...profiles[value] } : null;
}
function outputContentType(fileName) {
  const extension = path.extname(fileName).toLowerCase();
  if (extension === ".webm") return "video/webm";
  if (extension === ".mov") return "video/quicktime";
  return "video/mp4";
}

export function createUltraServer(env = process.env) {
  const workspace = createLocalWorkspace(env.ULTRA_WORKSPACE_DIR || path.join(os.homedir(), ".ultra"), {
    maxUploadBytes: env.ULTRA_MAX_UPLOAD_BYTES ? Number(env.ULTRA_MAX_UPLOAD_BYTES) : undefined
  });
  let localRenderActive = false;
  return http.createServer(async (request, response) => {
    const url = new URL(request.url || "/", "http://localhost");
    try {
      if (url.pathname.startsWith("/v1/") && !isLocalRequest(request)) {
        return send(response, 403, { error: "local_only", message: "ULTRA Local accepts API requests only from localhost." });
      }
      if (request.method === "GET" && url.pathname === "/") {
        const html = await readFile(PUBLIC_HTML);
        response.writeHead(200, {
          "content-type": "text/html; charset=utf-8", "cache-control": "no-cache",
          "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
          "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
        });
        response.end(html); return;
      }
      if (request.method === "GET" && url.pathname === "/health") {
        return send(response, 200, { service: "ULTRA Local", status: "ok", mode: "local_offline", offline_core_available: true, external_ai_required: false, local_studio_available: true, rendering_claimed: false });
      }
      if (request.method === "GET" && url.pathname === "/capabilities") return send(response, 200, getUltraCapabilities());
      if (request.method === "GET" && url.pathname === "/v1/local/system") {
        const ffmpeg = executableVersion("ffmpeg", env.FFMPEG_PATH), ffprobe = executableVersion("ffprobe", env.FFPROBE_PATH);
        return send(response, 200, {
          product: "ULTRA Local Studio", mode: "local_offline",
          node: { version: process.version, supported: Number(process.versions.node.split(".")[0]) >= 22 },
          ffmpeg, ffprobe, can_render: Number(process.versions.node.split(".")[0]) >= 22 && ffmpeg.available && ffprobe.available,
          workspace_directory: workspace.root, output_directory: workspace.outputsDirectory,
          external_ai_required_for_local_editing: false
        });
      }
      if (request.method === "GET" && url.pathname === "/v1/local/assets") return send(response, 200, { assets: await workspace.listAssets() });
      if (request.method === "POST" && url.pathname === "/v1/local/assets/upload") {
        const metadata = await workspace.uploadAsset(request, {
          assetId: url.searchParams.get("id"), fileName: url.searchParams.get("name"), mediaKind: url.searchParams.get("kind")
        });
        return send(response, 201, { accepted: true, asset: metadata });
      }
      if (request.method === "POST" && url.pathname === "/v1/local/assets/probe") {
        const body = await readJson(request), resolved = await workspace.resolveAsset(body?.asset_id);
        const probe = await probeMedia(resolved.filePath, { ffmpegPath: env.FFMPEG_PATH || undefined, ffprobePath: env.FFPROBE_PATH || undefined, timeoutMs: 60000 });
        return send(response, 200, { asset_id: body.asset_id, probe });
      }
      if (request.method === "POST" && url.pathname === "/v1/local/render") {
        if (localRenderActive) return send(response, 409, { accepted: false, error: "render_busy" });
        const body = await readJson(request), project = body?.project, validation = validateVideoProject(project);
        if (!validation.valid) return send(response, 422, { accepted: false, error: "invalid_project", validation });
        const profile = safeRenderProfile(body.profile || "cpu_light");
        if (!profile) return send(response, 400, { accepted: false, error: "invalid_profile", message: "Choose cpu_light, balanced or quality." });
        const resolvedAssets = {};
        for (const asset of project.assets) resolvedAssets[asset.asset_id] = (await workspace.resolveAsset(asset.asset_id)).filePath;
        const output = await workspace.createOutput({ fileName: body.output_name, container: project.output.container });
        localRenderActive = true;
        try {
          const rendered = await renderVideoProject(project, resolvedAssets, output.file_path, {
            ...profile, ffmpegPath: env.FFMPEG_PATH || undefined, ffprobePath: env.FFPROBE_PATH || undefined, timeoutMs: 7200000
          });
          if (!rendered.accepted) return send(response, 422, { accepted: false, error: "render_quality_check_failed", state: rendered.state, quality: rendered.quality, preflight: rendered.preflight });
          const record = await workspace.registerOutput(output, {
            size_bytes: rendered.artifact.size_bytes, sha256: rendered.artifact.sha256,
            duration_seconds: rendered.artifact.duration_seconds, width: rendered.artifact.video?.width ?? null,
            height: rendered.artifact.video?.height ?? null, profile: profile.key
          });
          return send(response, 200, { accepted: true, state: rendered.state, output: record, quality: rendered.quality, preflight: rendered.preflight, segment_boundary_qc: rendered.segment_boundary_qc ?? null });
        } finally { localRenderActive = false; }
      }
      if (request.method === "GET" && url.pathname === "/v1/local/outputs") return send(response, 200, { outputs: await workspace.listOutputs(), output_directory: workspace.outputsDirectory });
      const downloadMatch = /^\/v1\/local\/outputs\/([a-f0-9]{16,64})\/download$/i.exec(url.pathname);
      if (request.method === "GET" && downloadMatch) {
        const resolved = await workspace.resolveOutput(downloadMatch[1]);
        response.writeHead(200, {
          "content-type": outputContentType(resolved.metadata.file_name),
          "content-length": String(resolved.metadata.size_bytes),
          "content-disposition": `attachment; filename="${resolved.metadata.file_name.replace(/["\\\\]/g, "_")}"`,
          "cache-control": "no-store", "x-content-type-options": "nosniff"
        });
        createReadStream(resolved.filePath).pipe(response); return;
      }
      if (request.method === "POST" && url.pathname === "/v1/video/project/validate") {
        const result = validateVideoProject(await readJson(request));
        return send(response, result.valid ? 200 : 422, result);
      }
      return send(response, 404, { error: "not_found" });
    } catch (error) {
      return send(response, Number.isInteger(error.statusCode) ? error.statusCode : 500, { error: "request_failed", message: error.message || "Unexpected error." });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.ULTRA_PORT || 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("ULTRA_PORT must be between 1 and 65535.");
  const server = createUltraServer();
  server.listen(port, "127.0.0.1", () => process.stdout.write(`ULTRA Local Studio ready at http://127.0.0.1:${port}/\n`));
}
