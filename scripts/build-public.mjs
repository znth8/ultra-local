import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "dist");
const PACKAGE = join(DIST, "package");
const ALLOWED_ROOTS = new Set([".github", "bin", "docs", "examples", "public", "scripts", "src", "test"]);
const ALLOWED_FILES = new Set(["README.md", "SECURITY.md", "PUBLIC_RELEASE_POLICY.md", "ZENITH_ENGINE.md", "RESEARCH_CHARTER.md", "RESEARCH_SPECIALIZATION.md", ".research/research-profile.json", "capability.json", "package.json", "start-ultra.cmd", ".gitignore"]);
const DENIED_PATH = /(^|\/)(\.env(?:\..*)?|\.git|node_modules|\.workspace|secrets?|credentials?|vault|private|internal|customer-data|user-data)([-_.\/]|$)|\.(?:pem|key|p12|pfx|sqlite|db|mp4|mov|webm)$/i;
const SECRET_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/
];

export function isPublicBuildPath(path) {
  if (typeof path !== "string" || path.startsWith("/") || path.includes("\\") || path.split("/").includes("..")) return false;
  if (DENIED_PATH.test(path)) return false;
  return ALLOWED_FILES.has(path) || ALLOWED_ROOTS.has(path.split("/")[0]);
}

export function assertPublicContent(path, content) {
  if (!isPublicBuildPath(path)) throw new Error("PUBLIC_BUILD_PATH_REJECTED:" + path);
  const text = Buffer.isBuffer(content) ? content.toString("utf8") : String(content);
  if (text.includes("\u0000")) throw new Error("PUBLIC_BUILD_BINARY_REJECTED:" + path);
  if (SECRET_PATTERNS.some((pattern) => pattern.test(text))) throw new Error("PUBLIC_BUILD_SECRET_PATTERN:" + path);
  return true;
}

function gitFiles() {
  const result = spawnSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "buffer" });
  if (result.error || result.status !== 0) throw new Error("GIT_FILE_INVENTORY_FAILED");
  return result.stdout.toString("utf8").split("\0").filter(Boolean).sort();
}

export async function buildPublicPackage() {
  const commit = spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" });
  if (commit.status !== 0) throw new Error("SOURCE_COMMIT_UNAVAILABLE");
  const sourceCommit = commit.stdout.trim();
  const files = gitFiles();
  if (!files.length) throw new Error("PUBLIC_SOURCE_EMPTY");
  await rm(DIST, { recursive: true, force: true });
  await mkdir(PACKAGE, { recursive: true });
  const records = [];
  for (const path of files) {
    if (!isPublicBuildPath(path)) throw new Error("PUBLIC_BUILD_PATH_REJECTED:" + path);
    const source = join(ROOT, path);
    const bytes = await readFile(source);
    assertPublicContent(path, bytes);
    const destination = join(PACKAGE, path);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(source, destination);
    records.push({ path, bytes: bytes.byteLength, sha256: createHash("sha256").update(bytes).digest("hex") });
  }
  const manifest = {
    schemaVersion: 1,
    repository: "znth8/ultra-local",
    sourceCommit,
    buildMode: "public-only",
    generatedAt: new Date().toISOString(),
    fileCount: records.length,
    files: records
  };
  const canonical = JSON.stringify(manifest);
  manifest.manifestSha256 = createHash("sha256").update(canonical).digest("hex");
  await writeFile(join(PACKAGE, "BUILD_MANIFEST.json"), JSON.stringify(manifest, null, 2) + "\n");
  const tar = spawnSync("tar", ["-czf", join(DIST, "ultra-local-public.tar.gz"), "-C", DIST, "package"], { cwd: ROOT, encoding: "utf8" });
  if (tar.error || tar.status !== 0) throw new Error("PUBLIC_PACKAGE_ARCHIVE_FAILED:" + (tar.stderr || tar.error?.message || ""));
  await writeFile(join(DIST, "SHA256SUMS"), createHash("sha256").update(await readFile(join(DIST, "ultra-local-public.tar.gz"))).digest("hex") + "  ultra-local-public.tar.gz\n");
  return { sourceCommit, fileCount: records.length, archive: "dist/ultra-local-public.tar.gz", manifest: "dist/package/BUILD_MANIFEST.json" };
}

const invoked = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  const result = await buildPublicPackage();
  process.stdout.write("PUBLIC_BUILD_OK " + JSON.stringify(result) + "\n");
}
