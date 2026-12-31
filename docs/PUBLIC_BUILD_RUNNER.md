# ULTRA Local Public Build Engine

## Scope

This is a repository-local build engine and CI runner for `znth8/ultra-local` only. It is adapted from the Runner project's build-manifest and gate concepts, not copied as a general-purpose worker service.

## Automatic lifecycle

- Push to `main`: syntax checks, CLI smoke checks, unit tests, deterministic media render tests, public package build, SHA-256 verification, and artifact uploads.
- Pull request to `main`: the same checks; no secrets are supplied. Review builds and synthetic render evidence are uploaded to the same Actions run.
- Manual `workflow_dispatch`: runs the same build/test flow. Artifact publication is governed by the workflow's explicit branch/event conditions.
- The public source package is uploaded to the same GitHub Actions run for 30 days on successful main-branch pushes.
- Verified synthetic render evidence is uploaded for 7 days on successful PR and main-branch runs.

## Public build rules

`scripts/build-public.mjs` inventories tracked files and applies a strict top-level allowlist. It rejects environment/secret/private paths, binary files, and high-confidence credential patterns. The package includes source files and a deterministic metadata manifest with each included file's SHA-256 and the source commit SHA.

Build locally:

```bash
npm run build:public
cd dist
sha256sum -c SHA256SUMS
```

Outputs:
- `dist/ultra-local-public.tar.gz`
- `dist/SHA256SUMS`
- `dist/package/BUILD_MANIFEST.json`

## Render evidence artifact

The end-to-end CI test uses only generated synthetic media. It exercises:
- A short synthetic video through ULTRA's actual CLI render path.
- A two-image sequence through the image timeline path, including slow zoom motion.
- Independent FFprobe checks for stream presence, dimensions, and duration.
- ULTRA render acceptance and SHA-256 verification.

When successful, the workflow uploads an artifact named `ultra-render-evidence-<run_id>` containing:
- `rendered.mp4`
- `photo-sequence.mp4`
- `render-evidence.json` with media metadata, hashes, project IDs, and source commit provenance.

These are synthetic CI fixtures and reproducibility evidence, not user-generated project outputs. The evidence artifact is retained for 7 days. Its GitHub Actions artifact digest can be checked through the run's artifact metadata. It remains within the originating Actions run and does not represent external delivery or archive receipt.

## Security and cost

- No secrets, cross-repository tokens, OIDC permissions, repository dispatch, remote job intake, or external worker credentials.
- GitHub Actions token is read-only for source.
- Pull requests cannot access secrets.
- No paid provider, external AI, paid compute, or billing is enabled.
- The workflow uses standard GitHub-hosted ephemeral runners and only performs ULTRA Local's own checks/build. It is not shared compute for other repositories.

## External archive boundary

No external archive destination, private repository, storage account, scheduled archive workflow, or cross-repository retrieval path is configured in this public edition. The public build and render evidence remain attached only to their originating GitHub Actions runs. External transfer is not implemented or verified.

## Verified status

- Workflow run [#20](https://github.com/znth8/ultra-local/actions/runs/52507206366): SUCCESS on the historical source commit `784ae4b09501d66969fbe5c96176c815ade1520b`.
- PR render pipeline [#9](https://github.com/znth8/ultra-local/actions/runs/52862299229): SUCCESS, including the two-image sequence render, package build, digest verification, and upload of synthetic render evidence.
- Main-branch build [#52862126545](https://github.com/znth8/ultra-local/actions/runs/52862126545): SUCCESS on commit `5b9c2823f2aeaf01a25f8f7cb577aa343cb437a2`; package and render evidence artifacts uploaded.
- Main-branch build after PR #9 is running separately and must pass before that exact head is considered verified.
- This validates deterministic FFmpeg rendering on GitHub-hosted CPU runners. It does not validate semantic AI text-to-video generation, GPU inference, a physical render on an Owner device, or automatic external artifact-byte backup.

## Remaining boundary

Natural-language generative video synthesis still requires a separately configured local model or explicitly enabled external provider. The public CPU runner is not represented as an AI video model or GPU worker. External archive transfer remains not connected/runtime-verified.
