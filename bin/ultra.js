#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  getUltraCapabilities,
  validateVideoProject,
  probeMedia,
  studyVideoFile,
  validateMediaDecode,
  analyzeFrameIntegrity,
  analyzeTimelineIntegrity,
  analyzeSegmentBoundaries,
  preflightVideoProject,
  renderVideoProject
} from "../src/index.js";

function executableVersion(binary) {
  const result = spawnSync(binary, ["-version"], { encoding: "utf8", timeout: 10_000, maxBuffer: 1024 * 1024 });
  if (result.error || result.status !== 0) return { available: false, version: null };
  return { available: true, version: (result.stdout || result.stderr || "").split("\n")[0].trim() };
}

function print(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function usage() {
  process.stdout.write([
    "ULTRA Local — offline-first video editing and rendering",
    "",
    "Commands:",
    "  ultra capabilities",
    "  ultra doctor",
    "  ultra validate-project <project.json>",
    "  ultra timeline-qc <project.json>",
    "  ultra frame-qc <video-file> [--max-frames <1-180000>]",
    "  ultra segment-qc <video-file> --boundary <seconds> [--boundary <seconds> ...] [--window-seconds <0.1-5>]",
    "  ultra probe <video-file>",
    "  ultra study <video-file> [--metadata-only] [--visual-qc] [--audio-qc] [--sync-qc] [--deep-media] [--frame-qc] [--max-frames <1-180000>] [--decode-timeout-ms <ms>]",
    "  ultra validate-media <media-file> [--decode-timeout-ms <ms>]",
    "  ultra preflight <project.json> --asset <id=/absolute/path> [--asset ...] --output <path> [--deep-media] [--decode-timeout-ms <ms>] [--overwrite] [--crf <0-51>]",
    "  ultra render <project.json> --asset <id=/absolute/path> [--asset ...] --output <path> [--deep-media] [--segment-boundary-qc] [--decode-timeout-ms <ms>] [--overwrite] [--crf <0-51>]",
    "",
    "The offline project/editing core does not require an AI provider account or network access.",
    "Video probing/rendering requires local FFprobe/FFmpeg binaries.",
    ""
  ].join("\n"));
}

function parseOptions(args) {
  const result = { assets: [], boundaries: [] };
  for (let index = 0; index < args.length; index += 1) {
    const item = args[index];
    if (item === "--overwrite" || item === "--metadata-only" || item === "--visual-qc" || item === "--audio-qc" || item === "--sync-qc" || item === "--deep-media" || item === "--frame-qc" || item === "--segment-boundary-qc") result[item.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = true;
    else if (item === "--asset") {
      const value = args[++index];
      const separator = value?.indexOf("=");
      if (!value || separator < 1 || separator === value.length - 1) throw new Error("--asset must use id=/absolute/path.");
      const id = value.slice(0, separator);
      if (result.assets.some((asset) => asset.id === id)) throw new Error(`Duplicate --asset ID: ${id}`);
      result.assets.push({ id, file: path.resolve(value.slice(separator + 1)) });
    } else if (item === "--boundary") {
      const value = args[++index];
      if (!value || value.startsWith("--")) throw new Error("--boundary requires a timestamp in seconds.");
      const seconds = Number(value);
      if (!Number.isFinite(seconds) || seconds <= 0) throw new Error("--boundary must be a positive finite number of seconds.");
      result.boundaries.push(seconds);
    } else if (item === "--output" || item === "--crf" || item === "--decode-timeout-ms" || item === "--max-frames" || item === "--window-seconds") {
      const value = args[++index];
      if (!value || value.startsWith("--")) throw new Error(`${item} requires a value.`);
      result[item === "--decode-timeout-ms" ? "decodeTimeoutMs" : item === "--max-frames" ? "maxFrames" : item === "--window-seconds" ? "windowSeconds" : item.slice(2)] = value;
    } else throw new Error(`Unknown option: ${item}`);
  }
  return result;
}

async function main(argv) {
  const [command, ...args] = argv;
  if (!command || command === "help" || command === "--help" || command === "-h") return usage();

  if (command === "capabilities") {
    const ffmpeg = executableVersion("ffmpeg");
    const ffprobe = executableVersion("ffprobe");
    print({
      ...getUltraCapabilities({
        ffmpeg: ffmpeg.available,
        ffprobe: ffprobe.available,
        aiProviders: []
      }),
      local_tools: { ffmpeg, ffprobe }
    });
    return;
  }

  if (command === "doctor") {
    const ffmpeg = executableVersion("ffmpeg");
    const ffprobe = executableVersion("ffprobe");
    const report = {
      service: "ULTRA",
      mode: "offline_first",
      node: { version: process.version, supported: Number(process.versions.node.split(".")[0]) >= 22 },
      offline_core: { available: Number(process.versions.node.split(".")[0]) >= 22, external_ai_required: false },
      media_runtime: { ffmpeg, ffprobe, can_render: ffmpeg.available && ffprobe.available },
      optional_external_ai: {
        required: false,
        configured: false,
        activated: false
      },
      network_required_for_offline_core: false
    };
    print(report);
    if (!report.node.supported) process.exitCode = 2;
    return;
  }

  if (command === "validate-project") {
    if (args.length !== 1) throw new Error("Usage: ultra validate-project <project.json>");
    const project = JSON.parse(await readFile(path.resolve(args[0]), "utf8"));
    const result = validateVideoProject(project);
    print(result);
    if (!result.valid) process.exitCode = 2;
    return;
  }

  if (command === "timeline-qc") {
    if (args.length !== 1) throw new Error("Usage: ultra timeline-qc <project.json>");
    const project = JSON.parse(await readFile(path.resolve(args[0]), "utf8"));
    const result = analyzeTimelineIntegrity(project);
    print(result);
    if (!result.editor_compatible) process.exitCode = 2;
    return;
  }


  if (command === "segment-qc") {
    if (args.length < 1 || args[0].startsWith("--")) throw new Error("Usage: ultra segment-qc <video-file> --boundary <seconds> [--boundary <seconds> ...]");
    const options = parseOptions(args.slice(1));
    if (options.boundaries.length === 0) throw new Error("At least one --boundary <seconds> is required.");
    if (options.assets.length > 0 || options.output !== undefined || options.overwrite === true || options.maxFrames !== undefined || options.decodeTimeoutMs !== undefined || options.crf !== undefined ||
        options.frameQc || options.visualQc || options.audioQc || options.syncQc || options.deepMedia || options.segmentBoundaryQc) {
      throw new Error("segment-qc accepts only repeated --boundary and optional --window-seconds.");
    }
    const windowSeconds = options.windowSeconds === undefined ? undefined : Number(options.windowSeconds);
    if (windowSeconds !== undefined && (!Number.isFinite(windowSeconds) || windowSeconds < 0.1 || windowSeconds > 5)) {
      throw new Error("--window-seconds must be between 0.1 and 5.");
    }
    const result = await analyzeSegmentBoundaries(path.resolve(args[0]), options.boundaries, {
      ...(windowSeconds !== undefined ? { windowSeconds } : {})
    });
    print(result);
    if (result.status === "failed") process.exitCode = 3;
    return;
  }

  if (command === "frame-qc") {
    if (args.length < 1 || args[0].startsWith("--")) throw new Error("Usage: ultra frame-qc <video-file> [--max-frames <1-180000>]");
    const options = parseOptions(args.slice(1));
    if (options.assets.length > 0 || options.output !== undefined || options.overwrite === true || options.frameQc || options.visualQc || options.audioQc || options.syncQc || options.deepMedia || options.segmentBoundaryQc || options.boundaries.length > 0 || options.windowSeconds !== undefined) throw new Error("Only --max-frames is supported by frame-qc.");
    const maxFrames = options.maxFrames === undefined ? undefined : Number(options.maxFrames);
    if (maxFrames !== undefined && (!Number.isInteger(maxFrames) || maxFrames < 1 || maxFrames > 180000)) {
      throw new Error("--max-frames must be an integer from 1 to 180000.");
    }
    const result = await analyzeFrameIntegrity(path.resolve(args[0]), { ...(maxFrames !== undefined ? { maxFrames } : {}) });
    print(result);
    if (result.status === "failed") process.exitCode = 3;
    return;
  }

  if (command === "probe" || command === "study") {
    if (args.length < 1 || args[0].startsWith("--")) throw new Error(`Usage: ultra ${command} <video-file>`);
    const options = parseOptions(args.slice(1));
    const file = path.resolve(args[0]);
    if (command === "probe" && (options.visualQc || options.audioQc || options.syncQc || options.deepMedia || options.frameQc || options.segmentBoundaryQc || options.boundaries.length > 0 || options.windowSeconds !== undefined || options.maxFrames !== undefined || options.decodeTimeoutMs !== undefined)) {
      throw new Error("Study and deep-media options are not supported by probe; frame QC is available through study or its dedicated command.");
    }
    if (command === "study" && (options.segmentBoundaryQc || options.boundaries.length > 0 || options.windowSeconds !== undefined)) throw new Error("Use segment-qc --boundary for segment boundary analysis.");
    if (command === "study" && options.maxFrames !== undefined && options.frameQc !== true) throw new Error("--max-frames requires --frame-qc when used with study.");
    if (command === "study" && options.maxFrames !== undefined && (!Number.isInteger(Number(options.maxFrames)) || Number(options.maxFrames) < 1 || Number(options.maxFrames) > 180000)) throw new Error("--max-frames must be an integer from 1 to 180000.");
    if (command === "study" && options.decodeTimeoutMs !== undefined) {
      const decodeTimeoutMs = Number(options.decodeTimeoutMs);
      if (!Number.isInteger(decodeTimeoutMs) || decodeTimeoutMs <= 0 || decodeTimeoutMs > 7_200_000) {
        throw new Error("--decode-timeout-ms must be an integer from 1 to 7200000.");
      }
    }
    const result = command === "probe"
      ? await probeMedia(file)
      : await studyVideoFile(file, {
        detectScenes: !options.metadataOnly,
        visualQc: options.visualQc === true,
        audioQc: options.audioQc === true,
        syncQc: options.syncQc === true,
        deepMedia: options.deepMedia === true,
        frameQc: options.frameQc === true,
        ...(options.maxFrames !== undefined ? { maxFrames: Number(options.maxFrames) } : {}),
        ...(options.decodeTimeoutMs !== undefined ? { decodeTimeoutMs: Number(options.decodeTimeoutMs) } : {})
      });
    print(result);
    return;
  }

  if (command === "validate-media") {
    if (args.length < 1 || args[0].startsWith("--")) throw new Error("Usage: ultra validate-media <media-file> [--decode-timeout-ms <ms>]");
    const options = parseOptions(args.slice(1));
    const decodeOptions = {};
    if (options.decodeTimeoutMs !== undefined) {
      decodeOptions.decodeTimeoutMs = Number(options.decodeTimeoutMs);
      if (!Number.isInteger(decodeOptions.decodeTimeoutMs) || decodeOptions.decodeTimeoutMs <= 0 ||
          decodeOptions.decodeTimeoutMs > 7_200_000) {
        throw new Error("--decode-timeout-ms must be an integer from 1 to 7200000.");
      }
    }
    const result = await validateMediaDecode(path.resolve(args[0]), decodeOptions);
    print(result);
    if (result.status !== "passed") process.exitCode = 3;
    return;
  }

  if (command === "preflight") {
    if (args.length < 1 || args[0].startsWith("--")) throw new Error("Usage: ultra preflight <project.json> --asset id=/path --output /path");
    const options = parseOptions(args.slice(1));
    if (options.segmentBoundaryQc || options.boundaries.length > 0 || options.windowSeconds !== undefined) throw new Error("Segment boundary QC runs after rendering; use render --segment-boundary-qc.");
    if (!options.output) throw new Error("--output is required.");
    if (options.assets.length === 0) throw new Error("At least one --asset id=/absolute/path is required.");
    const project = JSON.parse(await readFile(path.resolve(args[0]), "utf8"));
    const resolvedAssets = Object.fromEntries(options.assets.map((asset) => [asset.id, asset.file]));
    const preflightOptions = {
      overwrite: options.overwrite === true,
      deepMedia: options.deepMedia === true
    };
    if (options.decodeTimeoutMs !== undefined) {
      preflightOptions.decodeTimeoutMs = Number(options.decodeTimeoutMs);
      if (!Number.isInteger(preflightOptions.decodeTimeoutMs) || preflightOptions.decodeTimeoutMs <= 0 ||
          preflightOptions.decodeTimeoutMs > 7_200_000) {
        throw new Error("--decode-timeout-ms must be an integer from 1 to 7200000.");
      }
    }
    if (options.crf !== undefined) {
      preflightOptions.crf = Number(options.crf);
      if (!Number.isInteger(preflightOptions.crf) || preflightOptions.crf < 0 || preflightOptions.crf > 51) throw new Error("--crf must be an integer from 0 to 51.");
    }
    const result = await preflightVideoProject(project, resolvedAssets, path.resolve(options.output), preflightOptions);
    print(result);
    if (!result.accepted) process.exitCode = 3;
    return;
  }

  if (command === "render") {
    if (args.length < 1 || args[0].startsWith("--")) throw new Error("Usage: ultra render <project.json> --asset id=/path --output /path");
    const options = parseOptions(args.slice(1));
    if (!options.output) throw new Error("--output is required.");
    if (options.assets.length === 0) throw new Error("At least one --asset id=/absolute/path is required.");
    const project = JSON.parse(await readFile(path.resolve(args[0]), "utf8"));
    const resolvedAssets = Object.fromEntries(options.assets.map((asset) => [asset.id, asset.file]));
    const renderOptions = {
      overwrite: options.overwrite === true,
      deepMedia: options.deepMedia === true,
      segmentBoundaryQc: options.segmentBoundaryQc === true
    };
    if (options.boundaries.length > 0 || options.windowSeconds !== undefined) throw new Error("Use segment-qc --boundary for explicit boundary analysis, or render --segment-boundary-qc for project joins.");
    if (options.decodeTimeoutMs !== undefined) {
      renderOptions.decodeTimeoutMs = Number(options.decodeTimeoutMs);
      if (!Number.isInteger(renderOptions.decodeTimeoutMs) || renderOptions.decodeTimeoutMs <= 0 ||
          renderOptions.decodeTimeoutMs > 7_200_000) {
        throw new Error("--decode-timeout-ms must be an integer from 1 to 7200000.");
      }
    }
    if (options.crf !== undefined) {
      renderOptions.crf = Number(options.crf);
      if (!Number.isInteger(renderOptions.crf) || renderOptions.crf < 0 || renderOptions.crf > 51) throw new Error("--crf must be an integer from 0 to 51.");
    }
    const result = await renderVideoProject(project, resolvedAssets, path.resolve(options.output), renderOptions);
    print(result);
    if (!result.accepted) process.exitCode = 3;
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main(process.argv.slice(2)).catch((error) => {
    if (error.code === "MEDIA_PREFLIGHT_FAILED") {
      process.stderr.write(`${JSON.stringify({
        error: error.message,
        code: error.code,
        issues: error.issues
      }, null, 2)}\n`);
    } else {
      process.stderr.write(`ULTRA: ${error.message}\n`);
    }
    process.exitCode = 1;
  });
}
