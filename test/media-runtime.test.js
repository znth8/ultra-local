import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { probeMedia, validateMediaDecode, detectSceneChanges, analyzeVisualAnomalies, analyzeAudioAnomalies, analyzeAvSync, studyVideoFile, preflightVideoProject, executeFfmpegPlan, renderVideoProject } from "../src/media-runtime.js";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

function writeSourceFixture(directory) {
  const sourcePath = path.join(directory, "source.mp4");
  writeFileSync(sourcePath, Buffer.from("source-fixture"));
  return sourcePath;
}

function fakeSpawn(stdout, { code = 0 } = {}) {
  return (binary, args, options) => {
    assert.equal(options.shell, false);
    assert.ok(Array.isArray(args));
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    queueMicrotask(() => {
      if (stdout) child.stdout.write(stdout);
      child.stdout.end();
      child.stderr.end();
      child.emit("close", code, null);
    });
    return child;
  };
}

test("probes and normalizes ffprobe stream metadata", async () => {
  const result = await probeMedia("/tmp/video.mp4", {
    spawnImpl: fakeSpawn(JSON.stringify({
      streams: [
        { index: 0, codec_type: "video", codec_name: "h264", width: 1920, height: 1080, avg_frame_rate: "30000/1001", pix_fmt: "yuv420p", start_time: "0.000000", duration: "12.500000" },
        { index: 1, codec_type: "audio", codec_name: "aac", sample_rate: "48000", channels: 2, start_time: "0.000000", duration: "12.500000" }
      ],
      format: { format_name: "mov,mp4", duration: "12.5", size: "1024" }
    }))
  });
  assert.equal(result.video.width, 1920);
  assert.equal(result.video.stream_index, 0);
  assert.equal(result.video.start_time_seconds, 0);
  assert.equal(result.video.duration_seconds, 12.5);
  assert.ok(Math.abs(result.video.fps - 29.97002997) < 0.001);
  assert.equal(result.audio.length, 1);
  assert.equal(result.audio[0].stream_index, 1);
  assert.equal(result.audio[0].start_time_seconds, 0);
  assert.equal(result.audio[0].duration_seconds, 12.5);
  assert.equal(result.duration_seconds, 12.5);
});

test("rejects non-absolute media paths before execution", async () => {
  await assert.rejects(probeMedia("https://example.com/video.mp4"), /absolute local/);
});

test("executes an argv plan without shell and reports unverified process state", async () => {
  const plan = { schema_version: "ultra.ffmpeg-render-plan.v1", executable: "ffmpeg", args: [], output_path: "/tmp/output.mp4" };
  const result = await executeFfmpegPlan(plan, { spawnImpl: fakeSpawn(""), timeoutMs: 1000 });
  assert.equal(result.state, "process_completed_unverified");
});

test("rejects an invalid render plan", async () => {
  await assert.rejects(executeFfmpegPlan({}), /valid ULTRA FFmpeg/);
});


test("detects scene-cut timestamps using bounded numeric settings", async () => {
  let receivedArgs;
  const spawnImpl = (binary, args, options) => {
    receivedArgs = args;
    assert.equal(binary, "ffmpeg");
    assert.equal(options.shell, false);
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    queueMicrotask(() => {
      child.stderr.write("showinfo pts_time:1.250000\\nshowinfo pts_time:4.500000\\n");
      child.stdout.end();
      child.stderr.end();
      child.emit("close", 0, null);
    });
    return child;
  };
  const result = await detectSceneChanges("/tmp/source.mp4", { spawnImpl, threshold: 0.35 });
  assert.deepEqual(result.scene_start_seconds, [1.25, 4.5]);
  assert.ok(receivedArgs.includes("select='gt(scene,0.350)',showinfo"));
});

test("rejects an out-of-range scene threshold", async () => {
  await assert.rejects(detectSceneChanges("/tmp/source.mp4", { threshold: 1.5 }), /between 0 and 1/);
});

test("renders, probes, hashes and applies technical QC to a local output", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "ultra-render-test-"));
  const sourcePath = writeSourceFixture(directory);
  const outputPath = path.join(directory, "output.mp4");
  const project = {
    schema_version: "ultra.video-project.v1",
    project_id: "render-test",
    assets: [{ asset_id: "source", asset_ref: "asset://source" }],
    timeline: { tracks: [{ track_id: "video", type: "video", items: [
      { asset_id: "source", start_seconds: 0, end_seconds: 10, timeline_start_seconds: 0 }
    ]}]},
    output: { width: 1080, height: 1920, fps: 30, aspect_ratio: "9:16", container: "mp4" },
    provenance: { created_by: "test" }
  };
  const spawnImpl = (binary, args, options) => {
    assert.equal(options.shell, false);
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    queueMicrotask(() => {
      if (binary === "ffmpeg") {
        writeFileSync(args.at(-1), Buffer.from("fixture-render-bytes"));
      } else {
        child.stdout.write(JSON.stringify({
          streams: [{ codec_type: "video", codec_name: "h264", width: 1080, height: 1920, avg_frame_rate: "30/1", pix_fmt: "yuv420p" }],
          format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2", duration: "10", size: "20", bit_rate: "1000" }
        }));
      }
      child.stdout.end();
      child.stderr.end();
      child.emit("close", 0, null);
    });
    return child;
  };
  try {
    const result = await renderVideoProject(project, { source: sourcePath }, outputPath, { spawnImpl });
    assert.equal(result.state, "rendered_verified");
    assert.equal(result.accepted, true);
    assert.match(result.artifact.sha256, /^[a-f0-9]{64}$/);
    assert.equal(result.artifact.video.width, 1080);
    assert.equal(result.quality.checks.checksum_verification, "not_performed");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});


function deepMediaSpawn({ decodeCode = 0, decodeStderr = "", streams } = {}) {
  const calls = [];
  const sourceStreams = streams ?? [
    {
      index: 0,
      codec_type: "video",
      codec_name: "h264",
      width: 640,
      height: 360,
      avg_frame_rate: "30/1",
      duration: "2"
    },
    {
      index: 1,
      codec_type: "audio",
      codec_name: "aac",
      sample_rate: "48000",
      channels: 2,
      duration: "2"
    }
  ];
  const spawnImpl = (binary, args, options) => {
    calls.push({ binary, args });
    assert.equal(options.shell, false);
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    queueMicrotask(() => {
      if (binary === "ffprobe") {
        child.stdout.write(JSON.stringify({
          streams: sourceStreams,
          format: { format_name: "mov,mp4", duration: "2", size: "24", bit_rate: "1000" }
        }));
      } else if (binary === "ffmpeg") {
        if (decodeStderr) child.stderr.write(decodeStderr);
      } else {
        throw new Error(`Unexpected binary: ${binary}`);
      }
      child.stdout.end();
      child.stderr.end();
      child.emit("close", binary === "ffmpeg" ? decodeCode : 0, null);
    });
    return child;
  };
  return { spawnImpl, calls };
}

function transactionalProject() {
  return {
    schema_version: "ultra.video-project.v1",
    project_id: "transactional-render-test",
    assets: [{ asset_id: "source", asset_ref: "asset://source" }],
    timeline: { tracks: [{ track_id: "video", type: "video", items: [
      { asset_id: "source", start_seconds: 0, end_seconds: 2, timeline_start_seconds: 0 }
    ]}]},
    output: { width: 640, height: 360, fps: 30, aspect_ratio: "16:9", container: "mp4" },
    provenance: { created_by: "transactional-render-test" }
  };
}

function transactionalSpawn({ exitCode = 0, width = 640, height = 360 } = {}) {
  return (binary, args, options) => {
    assert.equal(options.shell, false);
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    queueMicrotask(() => {
      if (binary === "ffmpeg") {
        writeFileSync(args.at(-1), Buffer.from("temporary-render-bytes"));
      } else {
        child.stdout.write(JSON.stringify({
          streams: [{
            codec_type: "video",
            codec_name: "h264",
            width,
            height,
            avg_frame_rate: "30/1",
            pix_fmt: "yuv420p"
          }],
          format: {
            format_name: "mov,mp4,m4a,3gp,3g2,mj2",
            duration: "2",
            size: "24",
            bit_rate: "1000"
          }
        }));
      }
      child.stdout.end();
      child.stderr.end();
      child.emit("close", binary === "ffmpeg" ? exitCode : 0, null);
    });
    return child;
  };
}

test("keeps an existing destination intact when overwrite is not enabled", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "ultra-no-overwrite-"));
  const sourcePath = writeSourceFixture(directory);
  const outputPath = path.join(directory, "existing.mp4");
  writeFileSync(outputPath, Buffer.from("previous-good-output"));
  try {
    await assert.rejects(
      renderVideoProject(transactionalProject(), { source: sourcePath }, outputPath, {
        spawnImpl: transactionalSpawn()
      }),
      (error) => error.code === "EEXIST"
    );
    const { readFile, readdir } = await import("node:fs/promises");
    assert.equal((await readFile(outputPath, "utf8")), "previous-good-output");
    assert.deepEqual((await readdir(directory)).sort(), ["existing.mp4", "source.mp4"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("removes partial temporary output when FFmpeg exits unsuccessfully", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "ultra-failed-render-"));
  const sourcePath = writeSourceFixture(directory);
  const outputPath = path.join(directory, "failed.mp4");
  try {
    await assert.rejects(
      renderVideoProject(transactionalProject(), { source: sourcePath }, outputPath, {
        spawnImpl: transactionalSpawn({ exitCode: 1 })
      }),
      (error) => error.code === "PROCESS_FAILED"
    );
    const { readdir } = await import("node:fs/promises");
    assert.deepEqual(await readdir(directory), ["source.mp4"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("does not publish an output that fails technical QC", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "ultra-qc-rejected-"));
  const sourcePath = writeSourceFixture(directory);
  const outputPath = path.join(directory, "rejected.mp4");
  try {
    const result = await renderVideoProject(transactionalProject(), { source: sourcePath }, outputPath, {
      spawnImpl: transactionalSpawn({ width: 320, height: 180 })
    });
    assert.equal(result.state, "rendered_qc_failed");
    assert.equal(result.accepted, false);
    assert.equal(result.artifact.file_path, null);
    const { readdir } = await import("node:fs/promises");
    assert.deepEqual(await readdir(directory), ["source.mp4"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});


test("cancels an in-flight render and removes its temporary output", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "ultra-cancel-render-"));
  const sourcePath = writeSourceFixture(directory);
  const outputPath = path.join(directory, "cancelled.mp4");
  const controller = new AbortController();
  let temporaryPath;
  const spawnImpl = (binary, args, options) => {
    assert.equal(options.shell, false);
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {
      queueMicrotask(() => {
        child.stdout.end();
        child.stderr.end();
        child.emit("close", null, "SIGKILL");
      });
    };
    if (binary === "ffprobe") {
      queueMicrotask(() => {
        child.stdout.write(JSON.stringify({
          streams: [{
            codec_type: "video",
            codec_name: "h264",
            width: 640,
            height: 360,
            avg_frame_rate: "30/1"
          }],
          format: { format_name: "mov,mp4", duration: "2", size: "10", bit_rate: "1000" }
        }));
        child.stdout.end();
        child.stderr.end();
        child.emit("close", 0, null);
      });
    } else if (binary === "ffmpeg") {
      temporaryPath = args.at(-1);
      writeFileSync(temporaryPath, Buffer.from("partial-render"));
      setImmediate(() => controller.abort());
    }
    return child;
  };
  try {
    await assert.rejects(
      renderVideoProject(transactionalProject(), { source: sourcePath }, outputPath, {
        spawnImpl,
        signal: controller.signal,
        timeoutMs: 5_000
      }),
      (error) => error.code === "PROCESS_ABORTED"
    );
    const { readdir, access } = await import("node:fs/promises");
    assert.deepEqual(await readdir(directory), ["source.mp4"]);
    await assert.rejects(access(outputPath));
    assert.ok(temporaryPath);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("rejects a pre-aborted process before spawning", async () => {
  const controller = new AbortController();
  controller.abort();
  let spawned = false;
  const plan = {
    schema_version: "ultra.ffmpeg-render-plan.v1",
    executable: "ffmpeg",
    args: [],
    output_path: "/tmp/never-created.mp4"
  };
  await assert.rejects(
    executeFfmpegPlan(plan, {
      signal: controller.signal,
      spawnImpl: () => { spawned = true; throw new Error("must not spawn"); }
    }),
    (error) => error.code === "PROCESS_ABORTED"
  );
  assert.equal(spawned, false);
});


test("replaces an existing destination only when overwrite is explicitly enabled", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "ultra-explicit-overwrite-"));
  const sourcePath = writeSourceFixture(directory);
  const outputPath = path.join(directory, "replace.mp4");
  writeFileSync(outputPath, Buffer.from("previous-good-output"));
  try {
    const result = await renderVideoProject(transactionalProject(), { source: sourcePath }, outputPath, {
      overwrite: true,
      spawnImpl: transactionalSpawn()
    });
    const { readFile, readdir } = await import("node:fs/promises");
    assert.equal(result.state, "rendered_verified");
    assert.equal(result.artifact.file_path, outputPath);
    assert.equal(await readFile(outputPath, "utf8"), "temporary-render-bytes");
    assert.deepEqual((await readdir(directory)).sort(), ["replace.mp4", "source.mp4"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});


test("detects black and frozen intervals from FFmpeg filter diagnostics", async () => {
  let receivedArgs;
  const spawnImpl = (binary, args, options) => {
    assert.equal(binary, "ffmpeg");
    assert.equal(options.shell, false);
    receivedArgs = args;
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    queueMicrotask(() => {
      child.stderr.write([
        "[blackdetect] black_start:0.000000 black_end:0.800000 black_duration:0.800000",
        "[freezedetect] lavfi.freezedetect.freeze_start: 1.250000",
        "[freezedetect] lavfi.freezedetect.freeze_duration: 2.500000",
        "[freezedetect] lavfi.freezedetect.freeze_end: 3.750000"
      ].join("\n"));
      child.stdout.end();
      child.stderr.end();
      child.emit("close", 0, null);
    });
    return child;
  };
  const result = await analyzeVisualAnomalies("/tmp/source.mp4", { spawnImpl });
  assert.equal(result.schema_version, "ultra.visual-anomaly-report.v1");
  assert.deepEqual(result.black_segments, [{
    start_seconds: 0,
    end_seconds: 0.8,
    duration_seconds: 0.8
  }]);
  assert.deepEqual(result.frozen_segments, [{
    start_seconds: 1.25,
    end_seconds: 3.75,
    duration_seconds: 2.5
  }]);
  assert.equal(result.summary.has_black_segments, true);
  assert.equal(result.summary.has_frozen_segments, true);
  assert.equal(result.semantic_review, "not_performed");
  assert.ok(receivedArgs.includes("-vf"));
  assert.ok(receivedArgs.some((arg) => arg.includes("blackdetect=") && arg.includes("freezedetect=")));
});

test("rejects unsafe visual QC thresholds before spawning FFmpeg", async () => {
  let spawned = false;
  await assert.rejects(
    analyzeVisualAnomalies("/tmp/source.mp4", {
      blackPixelThreshold: 1.5,
      spawnImpl: () => { spawned = true; throw new Error("must not spawn"); }
    }),
    /blackPixelThreshold must be between 0 and 1/
  );
  assert.equal(spawned, false);
});


test("closes a freeze interval at media EOF when FFmpeg has no freeze_end event", async () => {
  const spawnImpl = (binary, args, options) => {
    assert.equal(binary, "ffmpeg");
    assert.equal(options.shell, false);
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    queueMicrotask(() => {
      child.stderr.write([
        "  Duration: 00:00:03.70, start: 0.000000, bitrate: 5 kb/s",
        "[freezedetect] lavfi.freezedetect.freeze_start: 1.200000"
      ].join("\n"));
      child.stdout.end();
      child.stderr.end();
      child.emit("close", 0, null);
    });
    return child;
  };
  const result = await analyzeVisualAnomalies("/tmp/source.mp4", { spawnImpl });
  assert.equal(result.media_duration_seconds, 3.7);
  assert.deepEqual(result.frozen_segments, [{
    start_seconds: 1.2,
    end_seconds: 3.7,
    duration_seconds: 2.5
  }]);
});


function audioQcSpawn({ stderr = "", audioStreams = [{ codec_type: "audio", codec_name: "aac", sample_rate: "48000", channels: 2 }], duration = "5" } = {}) {
  const calls = [];
  const spawnImpl = (binary, args, options) => {
    calls.push({ binary, args });
    assert.equal(options.shell, false);
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    queueMicrotask(() => {
      if (binary === "ffprobe") {
        child.stdout.write(JSON.stringify({
          streams: audioStreams,
          format: { format_name: "mov,mp4,m4a", duration, size: "1234", bit_rate: "64000" }
        }));
      } else if (binary === "ffmpeg") {
        child.stderr.write(stderr);
      } else {
        throw new Error(`Unexpected binary: ${binary}`);
      }
      child.stdout.end();
      child.stderr.end();
      child.emit("close", 0, null);
    });
    return child;
  };
  return { spawnImpl, calls };
}

test("detects long silence, closes EOF silence and warns near clipping", async () => {
  const { spawnImpl, calls } = audioQcSpawn({
    duration: "5",
    stderr: [
      "  Duration: 00:00:05.00, start: 0.000000, bitrate: 64 kb/s",
      "[silencedetect] silence_start: 1.000000",
      "[silencedetect] silence_end: 2.500000 | silence_duration: 1.500000",
      "[silencedetect] silence_start: 4.000000",
      "[volumedetect] mean_volume: -17.0 dB",
      "[volumedetect] max_volume: -0.5 dB"
    ].join("\n")
  });
  const result = await analyzeAudioAnomalies("/tmp/audio.mp4", { spawnImpl });
  assert.equal(result.schema_version, "ultra.audio-anomaly-report.v1");
  assert.equal(result.status, "analyzed");
  assert.equal(result.audio_present, true);
  assert.equal(result.media_duration_seconds, 5);
  assert.equal(result.audio_codec, "aac");
  assert.deepEqual(result.silence_segments, [
    { start_seconds: 1, end_seconds: 2.5, duration_seconds: 1.5 },
    { start_seconds: 4, end_seconds: 5, duration_seconds: 1 }
  ]);
  assert.equal(result.mean_volume_db, -17);
  assert.equal(result.max_volume_db, -0.5);
  assert.equal(result.summary.clipping_warning, true);
  assert.ok(result.issues.some((issue) => issue.code === "peak_near_clipping"));
  assert.equal(calls.length, 2);
  assert.ok(calls[1].args.some((arg) => arg.includes("silencedetect=") && arg.includes("volumedetect")));
});

test("returns no-audio report without launching FFmpeg", async () => {
  const { spawnImpl, calls } = audioQcSpawn({
    audioStreams: [{ codec_type: "video", codec_name: "h264", width: 320, height: 240, avg_frame_rate: "30/1" }],
    duration: "4"
  });
  const result = await analyzeAudioAnomalies("/tmp/silent-video.mp4", { spawnImpl });
  assert.equal(result.status, "no_audio_stream");
  assert.equal(result.audio_present, false);
  assert.equal(result.audio_stream_count, 0);
  assert.deepEqual(result.issues, []);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].binary, "ffprobe");
});

test("reports negative infinity peak for a silent audio stream without clipping warning", async () => {
  const { spawnImpl } = audioQcSpawn({
    stderr: [
      "[volumedetect] mean_volume: -inf dB",
      "[volumedetect] max_volume: -inf dB"
    ].join("\n")
  });
  const result = await analyzeAudioAnomalies("/tmp/silent-audio.m4a", { spawnImpl });
  assert.equal(result.peak_measurement_available, true);
  assert.equal(result.max_volume_db, null);
  assert.equal(result.mean_volume_db, null);
  assert.equal(result.summary.clipping_warning, false);
});

test("rejects unsafe audio QC thresholds before invoking local tools", async () => {
  let spawned = false;
  await assert.rejects(
    analyzeAudioAnomalies("/tmp/audio.mp4", {
      clippingWarningDb: 2,
      spawnImpl: () => { spawned = true; throw new Error("must not spawn"); }
    }),
    /clippingWarningDb must be between -12 and 0/
  );
  assert.equal(spawned, false);
});

test("includes audio QC in a video study only when explicitly enabled", async () => {
  const { spawnImpl, calls } = audioQcSpawn({
    audioStreams: [
      { codec_type: "video", codec_name: "h264", width: 320, height: 240, avg_frame_rate: "30/1" },
      { codec_type: "audio", codec_name: "aac", sample_rate: "48000", channels: 2 }
    ],
    stderr: "[volumedetect] mean_volume: -18.0 dB\n[volumedetect] max_volume: -4.0 dB"
  });
  const result = await studyVideoFile("/tmp/study.mp4", {
    detectScenes: false,
    audioQc: true,
    spawnImpl
  });
  assert.equal(result.audio_qc.status, "analyzed");
  assert.equal(result.audio_qc.max_volume_db, -4);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((call) => call.binary), ["ffprobe", "ffmpeg"]);
});


function syncQcSpawn({
  video = { index: 0, codec_type: "video", codec_name: "h264", width: 320, height: 240, avg_frame_rate: "30/1", start_time: "0", duration: "4" },
  audio = [{ index: 1, codec_type: "audio", codec_name: "aac", sample_rate: "48000", channels: 2, start_time: "0.25", duration: "3" }],
  formatDuration = "4"
} = {}) {
  let calls = [];
  const spawnImpl = (binary, args, options) => {
    calls.push({ binary, args });
    assert.equal(options.shell, false);
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    queueMicrotask(() => {
      child.stdout.write(JSON.stringify({
        streams: [...(video ? [video] : []), ...audio],
        format: { format_name: "mov,mp4,m4a", duration: formatDuration, size: "1024", bit_rate: "64000" }
      }));
      child.stdout.end();
      child.stderr.end();
      child.emit("close", 0, null);
    });
    return child;
  };
  return { spawnImpl, calls };
}

test("detects A/V start offset and stream duration mismatch", async () => {
  const { spawnImpl, calls } = syncQcSpawn();
  const result = await analyzeAvSync("/tmp/misaligned.mp4", { spawnImpl });
  assert.equal(result.schema_version, "ultra.av-sync-report.v1");
  assert.equal(result.status, "analyzed");
  assert.equal(result.video_stream.start_time_seconds, 0);
  assert.equal(result.audio_streams[0].start_offset_seconds, 0.25);
  assert.equal(result.audio_streams[0].duration_delta_seconds, -1);
  assert.equal(result.summary.start_offset_warning_count, 1);
  assert.equal(result.summary.duration_mismatch_warning_count, 1);
  assert.equal(result.summary.has_sync_warnings, true);
  assert.deepEqual(result.issues.map((issue) => issue.code), [
    "audio_video_start_offset",
    "audio_video_duration_mismatch"
  ]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].binary, "ffprobe");
});

test("marks audio/video alignment QC not applicable when a stream is absent", async () => {
  const { spawnImpl } = syncQcSpawn({ audio: [] });
  const result = await analyzeAvSync("/tmp/no-audio.mp4", { spawnImpl });
  assert.equal(result.status, "not_applicable");
  assert.equal(result.reason, "no_audio_stream");
  assert.equal(result.summary.has_sync_warnings, false);
});

test("rejects invalid A/V sync thresholds before probing media", async () => {
  let spawned = false;
  await assert.rejects(
    analyzeAvSync("/tmp/video.mp4", {
      startOffsetWarningSeconds: 20,
      spawnImpl: () => { spawned = true; throw new Error("must not spawn"); }
    }),
    /startOffsetWarningSeconds must be between 0 and 10/
  );
  assert.equal(spawned, false);
});

test("includes A/V sync QC in a study only when explicitly enabled", async () => {
  const { spawnImpl, calls } = syncQcSpawn();
  const result = await studyVideoFile("/tmp/study-sync.mp4", {
    detectScenes: false,
    syncQc: true,
    spawnImpl
  });
  assert.equal(result.sync_qc.status, "analyzed");
  assert.equal(result.sync_qc.summary.has_sync_warnings, true);
  assert.equal(calls.length, 1);
});


test("preflight accepts a readable local source with the required stream", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "ultra-preflight-valid-"));
  const sourcePath = writeSourceFixture(directory);
  try {
    const result = await preflightVideoProject(
      transactionalProject(),
      { source: sourcePath },
      path.join(directory, "output.mp4"),
      { spawnImpl: transactionalSpawn() }
    );
    assert.equal(result.schema_version, "ultra.render-preflight.v1");
    assert.equal(result.accepted, true);
    assert.equal(result.input_count, 1);
    assert.equal(result.unique_source_count, 1);
    assert.equal(result.inputs[0].state, "ready");
    assert.equal(result.inputs[0].media_duration_seconds, 2);
    assert.deepEqual(result.issues, []);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("preflight reports a missing source without invoking FFprobe", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "ultra-preflight-missing-"));
  const missingPath = path.join(directory, "missing.mp4");
  let spawned = false;
  try {
    const result = await preflightVideoProject(
      transactionalProject(),
      { source: missingPath },
      path.join(directory, "output.mp4"),
      { spawnImpl: () => { spawned = true; throw new Error("must not spawn"); } }
    );
    assert.equal(result.accepted, false);
    assert.equal(result.issues[0].code, "source_file_unavailable");
    assert.equal(spawned, false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("preflight rejects a source without the required video stream", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "ultra-preflight-stream-"));
  const sourcePath = writeSourceFixture(directory);
  const audioOnly = fakeSpawn(JSON.stringify({
    streams: [{ codec_type: "audio", codec_name: "aac", duration: "2" }],
    format: { format_name: "m4a", duration: "2", size: "12" }
  }));
  try {
    const result = await preflightVideoProject(
      transactionalProject(),
      { source: sourcePath },
      path.join(directory, "output.mp4"),
      { spawnImpl: audioOnly }
    );
    assert.equal(result.accepted, false);
    assert.ok(result.issues.some((issue) => issue.code === "required_video_stream_missing"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("preflight rejects trims that exceed a measured source duration", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "ultra-preflight-trim-"));
  const sourcePath = writeSourceFixture(directory);
  const project = transactionalProject();
  project.timeline.tracks[0].items[0].end_seconds = 3;
  try {
    const result = await preflightVideoProject(
      project,
      { source: sourcePath },
      path.join(directory, "output.mp4"),
      { spawnImpl: transactionalSpawn() }
    );
    assert.equal(result.accepted, false);
    const issue = result.issues.find((item) => item.code === "source_trim_out_of_bounds");
    assert.equal(issue.requested_end_seconds, 3);
    assert.equal(issue.source_duration_seconds, 2);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("render stops before FFmpeg when source preflight fails", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "ultra-render-preflight-stop-"));
  let spawned = [];
  try {
    await assert.rejects(
      renderVideoProject(
        transactionalProject(),
        { source: path.join(directory, "missing.mp4") },
        path.join(directory, "output.mp4"),
        { spawnImpl: (binary) => { spawned.push(binary); throw new Error("must not spawn"); } }
      ),
      (error) => error.code === "MEDIA_PREFLIGHT_FAILED" &&
        error.issues.some((issue) => issue.code === "source_file_unavailable")
    );
    assert.deepEqual(spawned, []);
    const { readdir } = await import("node:fs/promises");
    assert.deepEqual(await readdir(directory), []);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});


test("preflight rejects an empty source without invoking FFprobe", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "ultra-preflight-empty-"));
  const emptyPath = path.join(directory, "empty.mp4");
  writeFileSync(emptyPath, Buffer.alloc(0));
  let spawned = false;
  try {
    const result = await preflightVideoProject(
      transactionalProject(),
      { source: emptyPath },
      path.join(directory, "output.mp4"),
      { spawnImpl: () => { spawned = true; throw new Error("must not spawn"); } }
    );
    assert.equal(result.accepted, false);
    assert.equal(result.issues[0].code, "source_file_empty");
    assert.equal(spawned, false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("preflight verifies every timeline source has its required media type", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "ultra-preflight-audio-type-"));
  const sourcePath = writeSourceFixture(directory);
  const musicPath = path.join(directory, "music.m4a");
  writeFileSync(musicPath, Buffer.from("audio-fixture"));
  const project = transactionalProject();
  project.assets.push({ asset_id: "music", asset_ref: "asset://music" });
  project.timeline.tracks.push({
    track_id: "sound",
    type: "audio",
    items: [{
      asset_id: "music",
      start_seconds: 0,
      end_seconds: 2,
      timeline_start_seconds: 0,
      gain: 1
    }]
  });
  const spawnImpl = (binary, args, options) => {
    assert.equal(binary, "ffprobe");
    assert.equal(options.shell, false);
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    queueMicrotask(() => {
      child.stdout.write(JSON.stringify({
        streams: [{
          index: 0,
          codec_type: "video",
          codec_name: "h264",
          width: 640,
          height: 360,
          avg_frame_rate: "30/1",
          duration: "2"
        }],
        format: { format_name: "mov,mp4", duration: "2", size: "24" }
      }));
      child.stdout.end();
      child.stderr.end();
      child.emit("close", 0, null);
    });
    return child;
  };
  try {
    const result = await preflightVideoProject(
      project,
      { source: sourcePath, music: musicPath },
      path.join(directory, "output.mp4"),
      { spawnImpl }
    );
    assert.equal(result.accepted, false);
    assert.ok(result.issues.some((issue) =>
      issue.path === "assets.music" && issue.code === "required_audio_stream_missing"
    ));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});


test("deep media validation fully decodes every audio and video stream", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "ultra-deep-decode-pass-"));
  const sourcePath = writeSourceFixture(directory);
  const { spawnImpl, calls } = deepMediaSpawn();
  try {
    const result = await validateMediaDecode(sourcePath, { spawnImpl });
    assert.equal(result.schema_version, "ultra.media-decode-validation.v1");
    assert.equal(result.status, "passed");
    assert.equal(result.full_decode, true);
    assert.equal(result.decode_mode, "full_audio_video_streams");
    assert.equal(result.video_stream_count, 1);
    assert.equal(result.audio_stream_count, 1);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].binary, "ffprobe");
    assert.equal(calls[1].binary, "ffmpeg");
    assert.ok(calls[1].args.includes("-xerror"));
    assert.ok(calls[1].args.includes("-err_detect"));
    assert.ok(calls[1].args.includes("explode"));
    assert.ok(calls[1].args.includes("0:v?"));
    assert.ok(calls[1].args.includes("0:a?"));
    assert.deepEqual(result.issues, []);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("deep media validation returns decoder diagnostics when FFmpeg fails", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "ultra-deep-decode-fail-"));
  const sourcePath = writeSourceFixture(directory);
  const { spawnImpl, calls } = deepMediaSpawn({
    decodeCode: 1,
    decodeStderr: "[h264] Invalid NAL unit size.\\nError while decoding stream #0:0: Invalid data found when processing input."
  });
  try {
    const result = await validateMediaDecode(sourcePath, { spawnImpl });
    assert.equal(result.status, "failed");
    assert.equal(result.issues[0].code, "decoder_error");
    assert.match(result.issues[0].diagnostics, /Invalid NAL unit size/);
    assert.deepEqual(calls.map((call) => call.binary), ["ffprobe", "ffmpeg"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("deep media validation rejects media without audio or video streams", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "ultra-deep-decode-empty-streams-"));
  const sourcePath = writeSourceFixture(directory);
  const { spawnImpl, calls } = deepMediaSpawn({ streams: [] });
  try {
    const result = await validateMediaDecode(sourcePath, { spawnImpl });
    assert.equal(result.status, "failed");
    assert.equal(result.issues[0].code, "no_decodable_audio_video_streams");
    assert.deepEqual(calls.map((call) => call.binary), ["ffprobe"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("deep media validation is opt-in for project preflight and caches each source", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "ultra-deep-preflight-"));
  const sourcePath = writeSourceFixture(directory);
  const project = transactionalProject();
  project.timeline.tracks[0].items.push({
    asset_id: "source",
    start_seconds: 0,
    end_seconds: 2,
    timeline_start_seconds: 2
  });
  const { spawnImpl, calls } = deepMediaSpawn();
  try {
    const result = await preflightVideoProject(
      project,
      { source: sourcePath },
      path.join(directory, "output.mp4"),
      { deepMedia: true, spawnImpl }
    );
    assert.equal(result.accepted, true);
    assert.equal(result.deep_media_validation.enabled, true);
    assert.equal(result.deep_media_validation.unique_sources_checked, 1);
    assert.equal(result.deep_media_validation.passed_source_count, 1);
    assert.equal(result.deep_media_validation.failed_source_count, 0);
    assert.equal(result.inputs.length, 2);
    assert.equal(result.inputs[0].deep_media_validation.status, "passed");
    assert.equal(result.inputs[1].deep_media_validation.status, "passed");
    assert.deepEqual(calls.map((call) => call.binary), ["ffprobe", "ffmpeg"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("deep media decode failure blocks render before render FFmpeg starts", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "ultra-deep-render-stop-"));
  const sourcePath = writeSourceFixture(directory);
  const { spawnImpl, calls } = deepMediaSpawn({ decodeCode: 1, decodeStderr: "Corrupt decoded frame." });
  try {
    await assert.rejects(
      renderVideoProject(
        transactionalProject(),
        { source: sourcePath },
        path.join(directory, "output.mp4"),
        { deepMedia: true, spawnImpl }
      ),
      (error) => error.code === "MEDIA_PREFLIGHT_FAILED" &&
        error.issues.some((issue) => issue.code === "source_decode_failed")
    );
    assert.deepEqual(calls.map((call) => call.binary), ["ffprobe", "ffmpeg"]);
    const { readdir } = await import("node:fs/promises");
    assert.deepEqual((await readdir(directory)).sort(), ["source.mp4"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});


test("studyVideoFile can include an optional full-stream decode report", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "ultra-study-deep-media-"));
  const sourcePath = writeSourceFixture(directory);
  const { spawnImpl, calls } = deepMediaSpawn();
  try {
    const result = await studyVideoFile(sourcePath, {
      detectScenes: false,
      deepMedia: true,
      spawnImpl
    });
    assert.equal(result.deep_media_validation.status, "passed");
    assert.equal(result.deep_media_validation.video_stream_count, 1);
    assert.equal(result.deep_media_validation.audio_stream_count, 1);
    assert.deepEqual(calls.map((call) => call.binary), ["ffprobe", "ffmpeg"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
