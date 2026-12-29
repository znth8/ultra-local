const DEFAULT_TOLERANCE_SECONDS = 0.001;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function addIssue(issues, severity, path, code, message, details = {}) {
  issues.push({ severity, path, code, message, ...details });
}

function validInterval(item) {
  return isObject(item) &&
    Number.isFinite(item.start_seconds) &&
    Number.isFinite(item.end_seconds) &&
    item.start_seconds >= 0 &&
    item.end_seconds > item.start_seconds &&
    Number.isFinite(item.timeline_start_seconds) &&
    item.timeline_start_seconds >= 0;
}

function mergeIntervals(intervals, tolerance) {
  const sorted = [...intervals].sort((a, b) => a.start - b.start);
  const merged = [];
  for (const interval of sorted) {
    const current = merged.at(-1);
    if (!current || interval.start > current.end + tolerance) {
      merged.push({ start: interval.start, end: interval.end });
    } else {
      current.end = Math.max(current.end, interval.end);
    }
  }
  return merged;
}

/**
 * Inspect edit-decision-list timeline geometry without decoding or modifying media.
 * Findings are diagnostic; this report never changes render acceptance.
 */
export function analyzeTimelineIntegrity(project, options = {}) {
  const toleranceSeconds = options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  if (!Number.isFinite(toleranceSeconds) || toleranceSeconds < 0 || toleranceSeconds > 1) {
    throw new TypeError("toleranceSeconds must be between 0 and 1.");
  }

  const issues = [];
  const tracks = [];
  if (!isObject(project)) {
    addIssue(issues, "error", "$", "project_type", "Project must be an object.");
    return makeReport(project, tracks, issues, null);
  }
  if (!isObject(project.timeline) || !Array.isArray(project.timeline.tracks)) {
    addIssue(issues, "error", "timeline.tracks", "tracks_missing", "A timeline with a tracks array is required.");
    return makeReport(project, tracks, issues, null);
  }

  let videoTrackCount = 0;
  let videoDuration = 0;
  let totalItems = 0;

  project.timeline.tracks.forEach((track, trackIndex) => {
    const trackPath = "timeline.tracks[" + trackIndex + "]";
    if (!isObject(track)) {
      addIssue(issues, "error", trackPath, "track_type", "Track must be an object.");
      return;
    }
    if (track.type === "video") videoTrackCount += 1;
    if (!["video", "audio"].includes(track.type)) {
      addIssue(issues, "error", trackPath + ".type", "track_type_unsupported", "Track type must be video or audio.");
      return;
    }
    if (!Array.isArray(track.items)) {
      addIssue(issues, "error", trackPath + ".items", "items_missing", "Track items must be an array.");
      return;
    }

    const normalized = [];
    const seenSegments = new Map();
    let previous = null;
    let previousStart = null;
    let minimumStart = null;
    let maximumEnd = 0;

    track.items.forEach((item, itemIndex) => {
      totalItems += 1;
      const itemPath = trackPath + ".items[" + itemIndex + "]";
      if (!validInterval(item)) {
        addIssue(issues, "error", itemPath, "invalid_timing", "Item requires finite source trim bounds and a non-negative finite timeline start.");
        previous = null;
        previousStart = null;
        return;
      }

      const start = item.timeline_start_seconds;
      const duration = item.end_seconds - item.start_seconds;
      const end = start + duration;
      const entry = {
        path: itemPath,
        asset_id: typeof item.asset_id === "string" ? item.asset_id : null,
        source_start_seconds: item.start_seconds,
        source_end_seconds: item.end_seconds,
        timeline_start_seconds: start,
        timeline_end_seconds: end,
        duration_seconds: duration
      };

      if (track.type === "video" && previousStart !== null && start < previousStart - toleranceSeconds) {
        addIssue(issues, "warning", itemPath, "non_monotonic_timeline_order", "Item order moves backward in timeline time.", {
          previous_start_seconds: previousStart,
          current_start_seconds: start
        });
      }
      if (track.type === "video" && previousStart !== null && Math.abs(start - previousStart) <= toleranceSeconds) {
        addIssue(issues, "warning", itemPath, "duplicate_timeline_timestamp", "Adjacent items share the same timeline start timestamp.", {
          timeline_start_seconds: start
        });
      }

      if (previous && track.type === "video") {
        const boundaryDelta = start - previous.timeline_end_seconds;
        if (track.type === "video" && boundaryDelta > toleranceSeconds) {
          addIssue(issues, "warning", itemPath, "video_timeline_gap", "A gap exists between sequential video items.", {
            gap_start_seconds: previous.timeline_end_seconds,
            gap_end_seconds: start,
            gap_duration_seconds: boundaryDelta,
            previous_item_path: previous.path
          });
        } else if (track.type === "video" && boundaryDelta < -toleranceSeconds) {
          addIssue(issues, "warning", itemPath, "video_timeline_overlap", "Sequential video items overlap on the same track.", {
            overlap_start_seconds: start,
            overlap_end_seconds: previous.timeline_end_seconds,
            overlap_duration_seconds: -boundaryDelta,
            previous_item_path: previous.path
          });
        }
      }

      if (track.type === "video" && entry.asset_id !== null) {
        const segmentKey = entry.asset_id + "|" + item.start_seconds.toFixed(6) + "|" + item.end_seconds.toFixed(6);
        if (seenSegments.has(segmentKey)) {
          addIssue(issues, "warning", itemPath, "duplicate_segment_reference", "The same source asset trim is used more than once on this video track; review whether the repeated segment is intentional.", {
            first_item_path: seenSegments.get(segmentKey),
            asset_id: entry.asset_id,
            source_start_seconds: item.start_seconds,
            source_end_seconds: item.end_seconds
          });
        } else {
          seenSegments.set(segmentKey, itemPath);
        }
      }

      normalized.push(entry);
      previous = track.type === "video" ? entry : null;
      previousStart = track.type === "video" ? start : null;
      minimumStart = minimumStart === null ? start : Math.min(minimumStart, start);
      maximumEnd = Math.max(maximumEnd, end);
    });

    if (track.type === "video" && minimumStart !== null && minimumStart > toleranceSeconds) {
      addIssue(issues, "warning", trackPath, "video_leading_gap", "The video timeline does not begin at zero.", {
        video_start_seconds: minimumStart
      });
    }
    if (track.type === "video") videoDuration = Math.max(videoDuration, maximumEnd);
    tracks.push({
      track_id: typeof track.track_id === "string" ? track.track_id : null,
      type: track.type,
      item_count: track.items.length,
      valid_item_count: normalized.length,
      start_seconds: minimumStart,
      end_seconds: normalized.length > 0 ? maximumEnd : null,
      duration_seconds: normalized.length > 0 ? maximumEnd - minimumStart : null,
      items: normalized
    });
  });

  if (videoTrackCount !== 1) {
    addIssue(issues, "error", "timeline.tracks", "unsupported_video_track_count", "The current editor core requires exactly one video track.", {
      video_track_count: videoTrackCount
    });
  }

  for (const track of tracks.filter((item) => item.type === "audio")) {
    if (track.start_seconds !== null && track.start_seconds > toleranceSeconds) {
      addIssue(issues, "warning", "timeline.tracks." + track.track_id, "audio_leading_gap", "Audio begins after the video timeline starts.", {
        audio_start_seconds: track.start_seconds
      });
    }
    if (track.end_seconds !== null && videoDuration > 0 && track.end_seconds < videoDuration - toleranceSeconds) {
      addIssue(issues, "warning", "timeline.tracks." + track.track_id, "audio_ends_before_video", "Audio coverage ends before the video timeline.", {
        audio_end_seconds: track.end_seconds,
        video_duration_seconds: videoDuration,
        uncovered_duration_seconds: videoDuration - track.end_seconds
      });
    }
    const intervals = track.items.map((item) => ({ start: item.timeline_start_seconds, end: item.timeline_end_seconds }));
    const merged = mergeIntervals(intervals, toleranceSeconds);
    let cursor = 0;
    for (const interval of merged) {
      if (interval.start > cursor + toleranceSeconds) {
        addIssue(issues, "warning", "timeline.tracks." + track.track_id, "audio_coverage_gap", "Audio items leave an uncovered interval on the timeline.", {
          gap_start_seconds: cursor,
          gap_end_seconds: interval.start,
          gap_duration_seconds: interval.start - cursor
        });
      }
      cursor = Math.max(cursor, interval.end);
    }
    if (videoDuration > 0 && cursor < videoDuration - toleranceSeconds) {
      addIssue(issues, "warning", "timeline.tracks." + track.track_id, "audio_coverage_gap", "Audio does not cover the complete video timeline.", {
        gap_start_seconds: cursor,
        gap_end_seconds: videoDuration,
        gap_duration_seconds: videoDuration - cursor
      });
    }
  }

  return makeReport(project, tracks, issues, videoDuration || null, totalItems, videoTrackCount, toleranceSeconds);
}

function makeReport(project, tracks, issues, durationSeconds, totalItems = 0, videoTrackCount = 0, toleranceSeconds = DEFAULT_TOLERANCE_SECONDS) {
  return {
    schema_version: "ultra.timeline-integrity-report.v1",
    status: "analyzed",
    project_id: typeof project?.project_id === "string" ? project.project_id : null,
    tolerance_seconds: toleranceSeconds,
    timeline_duration_seconds: durationSeconds,
    track_count: tracks.length,
    video_track_count: videoTrackCount,
    item_count: totalItems,
    tracks,
    summary: {
      error_count: issues.filter((item) => item.severity === "error").length,
      warning_count: issues.filter((item) => item.severity === "warning").length,
      info_count: issues.filter((item) => item.severity === "info").length,
      gap_count: issues.filter((item) => item.code === "video_timeline_gap" || item.code === "audio_timeline_gap" || item.code === "audio_coverage_gap").length,
      overlap_count: issues.filter((item) => item.code === "video_timeline_overlap" || item.code === "audio_timeline_overlap").length,
      duplicate_segment_count: issues.filter((item) => item.code === "duplicate_segment_reference").length,
      timestamp_issue_count: issues.filter((item) => item.code === "duplicate_timeline_timestamp" || item.code === "non_monotonic_timeline_order").length
    },
    structurally_valid: !issues.some((item) => item.severity === "error"),
    editor_compatible: !issues.some((item) => item.severity === "error" || [
      "video_leading_gap", "video_timeline_gap", "video_timeline_overlap",
      "audio_leading_gap", "audio_ends_before_video", "audio_coverage_gap",
      "audio_timeline_gap", "non_monotonic_timeline_order"
    ].includes(item.code)),
    issues,
    render_gate: "not_applied",
    semantic_review: "not_performed"
  };
}
