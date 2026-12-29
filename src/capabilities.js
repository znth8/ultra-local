/** Offline-first capability declaration. AI providers are optional adapters, never boot dependencies. */
export const OFFLINE_CORE_CAPABILITIES = Object.freeze([
  "project_validation",
  "local_pc_studio_ui",
  "localhost_media_asset_import",
  "local_browser_project_render",
  "video_metadata_probe",
  "scene_cut_detection",
  "black_frame_and_frozen_frame_analysis",
  "silence_and_audio_peak_analysis",
  "audio_video_stream_alignment_analysis",
  "source_media_preflight_validation",
  "full_audio_video_stream_decode_validation",
  "timeline_integrity_analysis",
  "decoded_frame_hash_and_timestamp_analysis",
  "segment_boundary_integrity_analysis",
  "non_destructive_timeline",
  "video_trim_and_concat",
  "image_sequence_to_video",
  "aspect_ratio_adaptation",
  "background_audio_mix",
  "local_video_render",
  "technical_quality_control",
  "sha256_artifact_verification",
  "local_video_export"
]);

export function getUltraCapabilities({ ffmpeg = null, ffprobe = null, aiProviders = [] } = {}) {
  const runtimeChecked = typeof ffmpeg === "boolean" && typeof ffprobe === "boolean";
  return {
    schema_version: "ultra.capabilities.v1",
    product: "ULTRA",
    operating_principle: "offline_first",
    default_mode: "offline",
    offline_core: {
      available_without_ai: true,
      requires_network: false,
      requires_provider_account: false,
      capabilities: [...OFFLINE_CORE_CAPABILITIES]
    },
    local_media_runtime: {
      status: runtimeChecked ? "checked" : "not_checked",
      ffmpeg_available: typeof ffmpeg === "boolean" ? ffmpeg : null,
      ffprobe_available: typeof ffprobe === "boolean" ? ffprobe : null,
      can_render: runtimeChecked ? Boolean(ffmpeg && ffprobe) : null,
      can_probe: typeof ffprobe === "boolean" ? ffprobe : null
    },
    optional_ai: {
      required_for_core: false,
      providers_configured: Array.isArray(aiProviders) ? [...aiProviders] : [],
      enabled_by_default: false
    },
    limitations: [
      "Natural-language generative video synthesis requires an optional local model or an explicitly enabled external provider.",
      "Semantic video understanding requires an optional local vision model or an explicitly enabled external provider.",
      "Deterministic editing and local rendering do not require AI."
    ]
  };
}
