import { createWriteStream } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile, link, unlink } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";

const SAFE_ID = /^[a-f0-9]{16,64}$/i;
const ALLOWED_EXTENSIONS = Object.freeze({
  video: new Set([".mp4", ".mov", ".m4v", ".mkv", ".webm", ".avi"]),
  audio: new Set([".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac"]),
  image: new Set([".png", ".jpg", ".jpeg", ".webp"])
});
const OUTPUT_CONTAINERS = new Set(["mp4", "mov", "webm"]);
const DEFAULT_MAX_UPLOAD_BYTES = 20 * 1024 * 1024 * 1024;

function validateId(value, label) {
  if (typeof value !== "string" || !SAFE_ID.test(value)) {
    const error = new Error(`${label} must be a 16–64 character hexadecimal ID.`);
    error.statusCode = 400;
    throw error;
  }
  return value.toLowerCase();
}

function cleanFileName(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 240 || /[\0\r\n]/.test(value)) {
    const error = new Error("A valid source filename is required.");
    error.statusCode = 400;
    throw error;
  }
  const normalized = path.basename(value.replaceAll("\\", "/")).trim();
  if (!normalized || normalized === "." || normalized === "..") {
    const error = new Error("The source filename is invalid.");
    error.statusCode = 400;
    throw error;
  }
  return normalized;
}

function jsonError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

async function exists(filePath) {
  try { await stat(filePath); return true; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

/** Isolated local disk workspace. Callers receive IDs, never arbitrary filesystem paths. */
export function createLocalWorkspace(rootDirectory = path.join(os.homedir(), ".ultra"), options = {}) {
  if (typeof rootDirectory !== "string" || !path.isAbsolute(rootDirectory)) {
    throw new TypeError("The ULTRA workspace directory must be an absolute path.");
  }
  const root = path.resolve(rootDirectory);
  const assetsDirectory = path.join(root, "assets");
  const outputsDirectory = path.join(root, "outputs");
  const maxUploadBytes = options.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
  const activeUploads = new Set();
  if (!Number.isSafeInteger(maxUploadBytes) || maxUploadBytes < 1024 || maxUploadBytes > 100 * 1024 * 1024 * 1024) {
    throw new RangeError("maxUploadBytes must be between 1 KiB and 100 GiB.");
  }

  async function initialize() {
    await mkdir(assetsDirectory, { recursive: true });
    await mkdir(outputsDirectory, { recursive: true });
  }

  async function uploadAsset(request, input) {
    await initialize();
    const assetId = validateId(input.assetId, "assetId");
    const fileName = cleanFileName(input.fileName);
    const mediaKind = input.mediaKind;
    const extension = path.extname(fileName).toLowerCase();
    if (!Object.hasOwn(ALLOWED_EXTENSIONS, mediaKind) || !ALLOWED_EXTENSIONS[mediaKind].has(extension)) {
      throw jsonError("The file extension does not match a supported video, audio or image type.");
    }
    if (activeUploads.has(assetId)) {
      throw jsonError("An upload for this asset ID is already in progress.", 409);
    }
    activeUploads.add(assetId);

    const filePath = path.join(assetsDirectory, `${assetId}${extension}`);
    const metadataPath = path.join(assetsDirectory, `${assetId}.json`);
    const temporaryPath = path.join(assetsDirectory, `.${assetId}.${randomUUID()}.upload`);
    const temporaryMetadataPath = `${temporaryPath}.json`;
    let bytesWritten = 0;
    let publishedFile = false;
    let publishedMetadata = false;

    const byteLimit = new Transform({
      transform(chunk, encoding, callback) {
        bytesWritten += chunk.length;
        if (bytesWritten > maxUploadBytes) {
          callback(jsonError(`Upload exceeds the configured ${maxUploadBytes} byte limit.`, 413));
          return;
        }
        callback(null, chunk);
      }
    });

    try {
      if (await exists(metadataPath) || await exists(filePath)) {
        throw jsonError("An asset with this ID already exists.", 409);
      }
      await pipeline(request, byteLimit, createWriteStream(temporaryPath, { flags: "wx" }));
      if (bytesWritten <= 0) throw jsonError("The uploaded file is empty.");
      await link(temporaryPath, filePath);
      publishedFile = true;
      await unlink(temporaryPath);

      const metadata = {
        asset_id: assetId,
        file_name: fileName,
        media_kind: mediaKind,
        extension,
        size_bytes: bytesWritten,
        uploaded_at: new Date().toISOString()
      };
      await writeFile(temporaryMetadataPath, JSON.stringify(metadata, null, 2), { flag: "wx" });
      await link(temporaryMetadataPath, metadataPath);
      publishedMetadata = true;
      await unlink(temporaryMetadataPath);
      return metadata;
    } catch (error) {
      await unlink(temporaryPath).catch(() => {});
      await unlink(temporaryMetadataPath).catch(() => {});
      if (publishedFile) await unlink(filePath).catch(() => {});
      if (publishedMetadata) await unlink(metadataPath).catch(() => {});
      throw error;
    } finally {
      activeUploads.delete(assetId);
    }
  }

  async function listAssets() {
    await initialize();
    const entries = await readdir(assetsDirectory, { withFileTypes: true });
    const result = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      try {
        const metadata = JSON.parse(await readFile(path.join(assetsDirectory, entry.name), "utf8"));
        if (!SAFE_ID.test(metadata.asset_id || "") || !ALLOWED_EXTENSIONS[metadata.media_kind]?.has(metadata.extension)) continue;
        const filePath = path.join(assetsDirectory, `${metadata.asset_id}${metadata.extension}`);
        const file = await stat(filePath);
        if (!file.isFile() || file.size <= 0) continue;
        result.push({ ...metadata, size_bytes: file.size });
      } catch {
        // Ignore incomplete or invalid sidecar records; never expose filesystem paths.
      }
    }
    return result.sort((a, b) => a.uploaded_at.localeCompare(b.uploaded_at));
  }

  async function resolveAsset(assetId) {
    const id = validateId(assetId, "assetId");
    const records = await listAssets();
    const metadata = records.find((item) => item.asset_id === id);
    if (!metadata) throw jsonError(`Uploaded asset ${id} was not found in the ULTRA workspace.`, 404);
    return {
      metadata,
      filePath: path.join(assetsDirectory, `${id}${metadata.extension}`)
    };
  }

  async function createOutput({ fileName, container }) {
    await initialize();
    if (!OUTPUT_CONTAINERS.has(container)) throw jsonError("Output container must be mp4, mov or webm.");
    const requestedName = typeof fileName === "string" && fileName.trim() ? fileName.trim() : `ultra-render.${container}`;
    if (requestedName.length > 120 || /[\\/\\\\\0\r\n]/.test(requestedName) || requestedName.startsWith(".")) {
      throw jsonError("Output filename must be a simple name without folders or control characters.");
    }
    const extension = path.extname(requestedName).toLowerCase();
    if (extension && extension !== `.${container}`) {
      throw jsonError(`Output filename extension must match the selected ${container} container.`);
    }
    const stem = (extension ? requestedName.slice(0, -extension.length) : requestedName)
      .replace(/[^a-zA-Z0-9._ -]/g, "_")
      .trim()
      .replace(/\s+/g, "-")
      .slice(0, 80) || "ultra-render";
    const outputId = randomUUID().replaceAll("-", "");
    const finalName = `${outputId}-${stem}.${container}`;
    return {
      output_id: outputId,
      file_name: `${stem}.${container}`,
      file_path: path.join(outputsDirectory, finalName),
      stored_name: finalName
    };
  }

  async function registerOutput(output, details = {}) {
    const metadata = {
      output_id: validateId(output.output_id, "output_id"),
      file_name: output.file_name,
      stored_name: output.stored_name,
      created_at: new Date().toISOString(),
      ...details
    };
    await writeFile(path.join(outputsDirectory, `${metadata.output_id}.json`), JSON.stringify(metadata, null, 2), { flag: "wx" });
    return metadata;
  }

  async function listOutputs() {
    await initialize();
    const entries = await readdir(outputsDirectory, { withFileTypes: true });
    const result = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      try {
        const metadata = JSON.parse(await readFile(path.join(outputsDirectory, entry.name), "utf8"));
        if (!SAFE_ID.test(metadata.output_id || "") || typeof metadata.stored_name !== "string" ||
            path.basename(metadata.stored_name) !== metadata.stored_name) continue;
        const filePath = path.join(outputsDirectory, metadata.stored_name);
        const file = await stat(filePath);
        if (!file.isFile() || file.size <= 0) continue;
        result.push({ ...metadata, size_bytes: file.size });
      } catch {
        // Ignore incomplete or invalid output records.
      }
    }
    return result.sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async function resolveOutput(outputId) {
    const id = validateId(outputId, "outputId");
    const records = await listOutputs();
    const metadata = records.find((item) => item.output_id === id);
    if (!metadata) throw jsonError("The requested ULTRA output was not found.", 404);
    return {
      metadata,
      filePath: path.join(outputsDirectory, metadata.stored_name)
    };
  }

  return Object.freeze({
    root,
    assetsDirectory,
    outputsDirectory,
    initialize,
    uploadAsset,
    listAssets,
    resolveAsset,
    createOutput,
    registerOutput,
    listOutputs,
    resolveOutput
  });
}
