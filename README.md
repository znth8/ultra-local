# ULTRA Local

**Standalone, offline-first video inspection, editing and local rendering.**

ULTRA Local is a public, repository-isolated edition. Its current runtime is a local Node.js CLI using FFmpeg/FFprobe. It does not connect to private repositories, remote job queues, private storage, external AI routes, or shared compute.

## Features

- Inspect local media metadata with FFprobe.
- Detect scene changes and perform technical media checks.
- Validate non-destructive video projects and timeline integrity.
- Build deterministic FFmpeg render plans and render locally.
- Verify output quality and compute SHA-256 evidence.
- Run supported local workflows without an AI provider or network connection.

Semantic video understanding and generative video creation are not provided by these deterministic media tools.

## Requirements

- Node.js 22 or newer.
- FFmpeg and FFprobe installed and available on `PATH` for media probing, analysis and rendering.
- No third-party npm runtime dependencies.

## Local PC Studio (Windows)

Install Node.js 22+ and FFmpeg/FFprobe, then run `start-ultra.cmd`. The Studio binds only to `127.0.0.1:8787` and stores imported assets and rendered outputs under the local `~/.ultra` workspace by default. It does not expose a LAN service or use external providers.

For manual startup on any platform, run `npm start` and open `http://127.0.0.1:8787/`.

## Quick start

```bash
npm test
npm run check
npm start
npm run ultra -- capabilities
npm run ultra -- doctor
npm run ultra -- validate-project examples/video-project.example.json
```

Render a project by mapping each asset ID to an absolute local file path:

```bash
npm run ultra -- render examples/video-project.example.json --asset clip=/absolute/path/to/video.mp4 --output /absolute/path/to/output.mp4
```

Use `--overwrite` only when replacing an existing output file is intentional. Run `npm run ultra -- help` for all commands and options.

## Privacy and security boundary

- No API keys, access tokens, credentials, private keys, OAuth client material, or environment files are included.
- No private user/customer media, logs, workspaces, model weights, datasets, or personal information are included.
- No private repository secrets, internal-only endpoints, cross-repository credentials, remote job queues, or shared compute.
- No telemetry, cloud execution, paid services, or external AI providers are enabled.
- Media inputs must be local filesystem paths; URLs are not accepted as media assets.
- FFmpeg is invoked with argument arrays rather than a shell command string.

See [PUBLIC_RELEASE_POLICY.md](PUBLIC_RELEASE_POLICY.md), [SECURITY.md](SECURITY.md), and [docs/LOCAL_DEVELOPMENT.md](docs/LOCAL_DEVELOPMENT.md).

## Release status

The local CLI source, tests, and synthetic examples have been copied into this public repository. GitHub Actions run #7 passed syntax validation and all 74 automated tests on commit `17c143a4f17de7baf61a60db9ec106094dcaf032`. That run included the local Studio tests. A later run also passed after the Windows launcher was added. A real media render on an Owner device and Windows launcher acceptance remain unverified; this is not a claim of a production release.

## License

No open-source license has been applied. Public visibility does not grant permission to reuse, modify, or redistribute this repository's contents.
