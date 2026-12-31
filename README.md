# ULTRA Local

Part of the public research ecosystem. Focus: offline-first media and video systems, audio and image processing, and local rendering. Read [Research Specialization](RESEARCH_SPECIALIZATION.md) for details.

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

## Build engine and repository-local runner

Every push to `main`, pull request, or manual workflow dispatch runs this repository's own public-only build pipeline on an ephemeral GitHub-hosted runner. It checks Node.js, FFmpeg/FFprobe, syntax, CLI smoke commands and tests, then creates a source package with a SHA-256 manifest.

The build engine is scoped to `znth8/ultra-local` only. It does not accept remote jobs, dispatch work for other repositories, use self-hosted/shared workers, access private source, or require secrets. Completed build archives are uploaded as GitHub Actions artifacts for 30 days. No transfer to a private archive or external storage service is configured.

See [docs/PUBLIC_BUILD_RUNNER.md](docs/PUBLIC_BUILD_RUNNER.md).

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
npm run build:public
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

The local CLI source, tests, and synthetic examples are public. Build/runner workflow run [#20](https://github.com/znth8/ultra-local/actions/runs/52507206366) passed on commit `784ae4b09501d66969fbe5c96176c815ade1520b`: syntax/policy checks, CLI smoke checks, all 77 tests, public package build, SHA-256 verification and artifact upload. The artifact is retained in GitHub Actions for 30 days; automatic transfer to external or private storage is not configured. Real media rendering on an Owner device remains unverified.

## License

No open-source license has been applied. Public visibility does not grant permission to reuse, modify, or redistribute this repository's contents.

## Repository-local engine contract

See [ZENITH_ENGINE.md](ZENITH_ENGINE.md) for the local execution boundary. The existing Node.js/FFmpeg CLI and repository-local build engine remain authoritative; no duplicate runner was added.


## Public capability manifest

See [capability.json](capability.json) for the declared local capabilities, evidence status, input/output classes, and current execution boundary. The manifest is descriptive only: external task intake, cross-repository dispatch, and external archive transfer are not enabled.


## Owner-device acceptance (Windows)

For a reproducible local check of Node.js, FFmpeg/FFprobe, unit tests, syntax/policy checks, and synthetic render output, run:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\scripts\owner-device-acceptance.ps1
```

The command writes MP4 test outputs, SHA-256 evidence, logs, and an acceptance summary under `%USERPROFILE%\ultra-owner-acceptance\`. It never uploads the evidence; see [Local Development](docs/LOCAL_DEVELOPMENT.md).
