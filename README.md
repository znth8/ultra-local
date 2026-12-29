# ULTRA Local — Public Edition

Offline-first video inspection, timeline validation, editing and local rendering.

This repository is the public distribution boundary for ULTRA. It is intentionally separate from private source repositories and internal ecosystem services.

## Public release status

**Scaffold only — not yet a runnable release.** This repository currently has no application package manifest or executable source tree. The feature list below describes the intended public scope, not verified functionality in this checkout.

## Intended public scope

- Inspect media metadata with FFprobe.
- Detect scene changes and run technical media checks.
- Validate non-destructive video projects and timeline integrity.
- Build deterministic FFmpeg render plans and render locally.
- Verify output quality and compute SHA-256 evidence.
- Run supported local workflows without an AI provider or network connection.

## Requirements (planned)

- Node.js 22 or newer.
- FFmpeg and FFprobe installed locally.
- No third-party npm dependencies are intended for the core runtime.

## Privacy and security boundary

- No API keys, access tokens, credentials, private keys, OAuth client material, or `.env` files.
- No private user/customer media, logs, workspaces, model weights, datasets, or personal information.
- No private repository secrets, internal-only endpoints, cross-repository credentials, remote job queues, or shared compute.
- No telemetry, cloud execution, paid services, or external AI providers enabled by default.
- Local editing/rendering must remain independently usable without an AI provider.
- Optional future integrations must be opt-in, documented, and independently reviewed.

See [PUBLIC_RELEASE_POLICY.md](PUBLIC_RELEASE_POLICY.md) and [SECURITY.md](SECURITY.md).

## Development

The public application source, tests, dependency manifest, license, and reproducible setup guide will be added only after source-level public-safety review and validation. Do not treat this scaffold as a production-ready binary or service.

## License

No open-source license has been applied. Public visibility does not grant permission to reuse, modify, or redistribute this repository's contents.
