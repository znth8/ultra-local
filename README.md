# ULTRA Local

Offline-first video inspection, timeline validation, editing and local rendering.

This public edition is a standalone command-line utility. It does not connect to private repositories, remote job queues, storage accounts, external AI routes, or shared compute services.

## Features

- Inspect media metadata with FFprobe.
- Detect scene changes and run technical media checks.
- Validate non-destructive video projects and timeline integrity.
- Build deterministic FFmpeg render plans and render locally.
- Verify output quality and compute SHA-256 evidence.
- Run without an AI provider or network connection for the supported local workflows.
- Produce and verify a candidate artifact manifest with provenance and SHA-256 integrity data.

## Requirements

- Node.js 22 or newer.
- FFmpeg and FFprobe installed and available on `PATH` for media probing, study and rendering.
- No third-party npm dependencies.

## Quick start

```bash
npm test
npm run ultra -- capabilities
npm run ultra -- doctor
npm run ultra -- validate-project examples/video-project.example.json
```

To render a project, map each asset ID to an absolute local file path:

```bash
npm run ultra -- render examples/video-project.example.json --asset clip=/absolute/path/to/video.mp4 --output /absolute/path/to/output.mp4
```

Use `--overwrite` only when replacement of an existing output file is intended.

## Artifact evidence

The local artifact manifest tools record an artifact's relative path, byte size, SHA-256 digest, source reference and candidate release state. Verification is local and read-only. They do not upload, publish, sign, or distribute files.

```bash
node scripts/create-artifact-manifest.js --root . --file dist/output.mp4 --repository example-org/example-project --ref demo-commit --id sample-render-1
node scripts/verify-artifact-manifest.js --root . --manifest dist/output.mp4.manifest.json
```

## Safety and scope

- Paths must resolve to local files; URLs are not accepted as media inputs.
- FFmpeg is invoked with argument arrays, not through a shell.
- The package exposes only the local offline API.
- No remote execution, artifact hosting, private storage adapter, webhook, scheduler or provider integration is included.
- Semantic video understanding and generative video creation are not claimed by the deterministic media tools.

See [SECURITY.md](SECURITY.md) and [docs/ARTIFACTS.md](docs/ARTIFACTS.md).

## License

No open-source license has been applied to this repository. Public visibility does not grant permission to reuse, modify or redistribute the code.
