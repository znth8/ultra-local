import path from "node:path";

const CONTAINERS = new Set(["mp4", "mov", "webm"]);
const SAFE_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;

function isObject(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }
function issue(path, code, message) { return { path, code, message }; }
function finitePositive(value) { return typeof value === "number" && Number.isFinite(value) && value > 0; }

/** Validate ULTRA's non-destructive project/timeline contract. */
export function validateVideoProject(project) {
  const issues = [];
  if (!isObject(project)) return { valid: false, issues: [issue("$", "type", "Project must be an object.")], duration_seconds: null };
  if (project.schema_version !== "ultra.video-project.v1") issues.push(issue("schema_version", "version", "Expected ultra.video-project.v1."));
  if (typeof project.project_id !== "string" || !SAFE_ID.test(project.project_id)) issues.push(issue("project_id", "required", "A stable project ID is required."));

  const assets = new Map();
  if (!Array.isArray(project.assets) || project.assets.length === 0) {
    issues.push(issue("assets", "required", "At least one referenced source asset is required."));
  } else {
    project.assets.forEach((asset, index) => {
      const p = `assets[${index}]`;
      if (!isObject(asset) || typeof asset.asset_id !== "string" || !SAFE_ID.test(asset.asset_id)) {
        issues.push(issue(p, "asset_id", "Each asset requires a stable asset_id."));
        return;
      }
      if (assets.has(asset.asset_id)) issues.push(issue(`${p}.asset_id`, "duplicate", "Asset IDs must be unique."));
      else assets.set(asset.asset_id, asset);
      if (typeof asset.asset_ref !== "string" || asset.asset_ref.trim() === "") issues.push(issue(`${p}.asset_ref`, "required", "An opaque asset_ref is required."));
    });
  }

  const timeline = project.timeline;
  let duration = 0;
  let videoTrackCount = 0;
  const audioItems = [];
  if (!isObject(timeline) || !Array.isArray(timeline.tracks)) {
    issues.push(issue("timeline.tracks", "required", "A timeline with tracks is required."));
  } else {
    const trackIds = new Set();
    timeline.tracks.forEach((track, trackIndex) => {
      const p = `timeline.tracks[${trackIndex}]`;
      if (!isObject(track)) { issues.push(issue(p, "type", "Track must be an object.")); return; }
      if (typeof track.track_id !== "string" || !SAFE_ID.test(track.track_id) || trackIds.has(track.track_id)) {
        issues.push(issue(`${p}.track_id`, "identity", "Track ID must be stable and unique."));
      } else trackIds.add(track.track_id);
      if (!["video", "audio"].includes(track.type)) { issues.push(issue(`${p}.type`, "unsupported", "Track type must be video or audio.")); return; }
      if (track.type === "video") videoTrackCount += 1;
      if (!Array.isArray(track.items) || track.items.length === 0) { issues.push(issue(`${p}.items`, "required", "Track must contain at least one item.")); return; }
      let cursor = 0;
      track.items.forEach((item, itemIndex) => {
        const q = `${p}.items[${itemIndex}]`;
        if (!isObject(item)) { issues.push(issue(q, "type", "Timeline item must be an object.")); return; }
        if (!assets.has(item.asset_id)) issues.push(issue(`${q}.asset_id`, "asset_missing", "Timeline item references an unknown asset."));
        const mediaType = item.media_type ?? (track.type === "audio" ? "audio" : "video");
        const allowedTypes = track.type === "audio" ? ["audio"] : ["video", "image"];
        if (!allowedTypes.includes(mediaType)) {
          issues.push(issue(`${q}.media_type`, "unsupported", `Media type must be ${allowedTypes.join(" or ")} for this track.`));
          return;
        }
        if (!Number.isFinite(item.start_seconds) || item.start_seconds < 0 || !finitePositive(item.end_seconds) || item.end_seconds <= item.start_seconds) {
          issues.push(issue(q, "trim", "Source trim requires 0 <= start_seconds < end_seconds."));
          return;
        }
        if (mediaType === "image" && item.start_seconds !== 0) {
          issues.push(issue(`${q}.start_seconds`, "image_trim", "Image timeline items must start at source time zero."));
        }
        const itemDuration = item.end_seconds - item.start_seconds;
        if (!Number.isFinite(item.timeline_start_seconds) || item.timeline_start_seconds < 0) {
          issues.push(issue(`${q}.timeline_start_seconds`, "range", "Timeline start must be zero or a positive number."));
          return;
        }
        if (track.type === "video") {
          if (Math.abs(item.timeline_start_seconds - cursor) > 0.001) issues.push(issue(q, "video_gap_or_overlap", "Video items must be sequential and gap-free in this editor release."));
          cursor = item.timeline_start_seconds + itemDuration;
          duration = Math.max(duration, cursor);
          if (item.fit !== undefined && !["contain", "cover"].includes(item.fit)) issues.push(issue(`${q}.fit`, "unsupported", "fit must be contain or cover."));
          if (item.motion !== undefined && !["none", "slow_zoom_in"].includes(item.motion)) issues.push(issue(`${q}.motion`, "unsupported", "motion must be none or slow_zoom_in."));
        } else {
          audioItems.push({ path: q, timelineStart: item.timeline_start_seconds, duration: itemDuration });
          if (item.timeline_start_seconds !== 0) issues.push(issue(`${q}.timeline_start_seconds`, "audio_alignment", "Audio beds must start at timeline zero in this editor release."));
          if (item.gain !== undefined && (!Number.isFinite(item.gain) || item.gain < 0 || item.gain > 4)) issues.push(issue(`${q}.gain`, "range", "Audio gain must be between 0 and 4."));
        }
      });
    });
  }
  if (videoTrackCount !== 1) issues.push(issue("timeline.tracks", "video_track_count", "Exactly one video track is required by the initial editor core."));
  for (const item of audioItems) if (item.duration + 0.001 < duration) issues.push(issue(item.path, "audio_too_short", "Audio bed must cover the complete video timeline."));

  const output = project.output;
  if (!isObject(output)) issues.push(issue("output", "required", "Output settings are required."));
  else {
    if (!Number.isInteger(output.width) || output.width < 16 || output.width > 7680 || output.width % 2 !== 0) issues.push(issue("output.width", "range", "Width must be an even integer from 16 to 7680 for the initial yuv420p render path."));
    if (!Number.isInteger(output.height) || output.height < 16 || output.height > 7680 || output.height % 2 !== 0) issues.push(issue("output.height", "range", "Height must be an even integer from 16 to 7680 for the initial yuv420p render path."));
    if (!finitePositive(output.fps) || output.fps > 120) issues.push(issue("output.fps", "range", "FPS must be greater than 0 and no greater than 120."));
    if (!CONTAINERS.has(output.container)) issues.push(issue("output.container", "format", "Container must be mp4, mov or webm."));
    if (output.aspect_ratio && Number.isInteger(output.width) && Number.isInteger(output.height)) {
      const match = /^(\d{1,5}):(\d{1,5})$/.exec(output.aspect_ratio);
      if (!match || Number(match[1]) <= 0 || Number(match[2]) <= 0 || Math.abs((output.width / output.height) / (Number(match[1]) / Number(match[2])) - 1) > 0.02) {
        issues.push(issue("output.aspect_ratio", "mismatch", "Aspect ratio must match the requested dimensions within 2%."));
      }
    }
  }
  if (!isObject(project.provenance) || typeof project.provenance.created_by !== "string" || project.provenance.created_by.trim() === "") {
    issues.push(issue("provenance", "required", "Project provenance with created_by is required."));
  }
  return { valid: issues.length === 0, issues, duration_seconds: duration || null };
}

/** Resolve an asset ID to a safe absolute local path. URLs and relative paths are never executed. */
export function resolveLocalAssetPath(value, label = "asset path") {
  if (typeof value !== "string" || value.trim() === "" || value.includes("\0") || !path.isAbsolute(value)) {
    throw new TypeError(`${label} must be an absolute local filesystem path.`);
  }
  return path.normalize(value);
}
