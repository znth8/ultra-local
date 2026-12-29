# ULTRA Local Public Build Engine

## Scope

This is a repository-local build engine and CI runner for `znth8/ultra-local` only. It is adapted from the Runner project's build-manifest and gate concepts, not copied as a general-purpose worker service.

## Automatic lifecycle

- Push to `main`: syntax checks, CLI smoke checks, tests, public package build and SHA-256 verification.
- Pull request to `main`: the same checks; no secrets are supplied and no artifact is published.
- Manual `workflow_dispatch`: same build/test flow.
- The completed archive is uploaded to the same GitHub Actions run for 30 days on main-branch pushes/manual runs.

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

## Security and cost

- No secrets, cross-repository tokens, OIDC permissions, repository dispatch, remote job intake, or external worker credentials.
- GitHub Actions token is read-only for source.
- Pull requests cannot access secrets.
- No paid provider, external AI, paid compute, or billing is enabled.
- The workflow uses standard GitHub-hosted ephemeral runners and only performs ULTRA Local's own checks/build.

## KIT backup

KIT's separate scheduled/manual workflow archives the public source commit into private `znthapex/kit`. It does not execute ULTRA source. It records the exact source SHA and archive checksum. Automatic transfer of generated CI build artifacts is not yet enabled because KIT's read-only artifact retrieval path has not been provisioned and verified.

## Verified status

- Workflow run [#20](https://github.com/znth8/ultra-local/actions/runs/52507206366): SUCCESS.
- Tested source commit: `784ae4b09501d66969fbe5c96176c815ade1520b`.
- Syntax/policy checks, CLI smoke checks, 77 automated tests, public package build, SHA-256 verification and artifact upload: PASS.
- Artifact ID: `18138931098`; artifact digest: `sha256:ed0d104630d5523cbacf7608c783f3d9ff8726f5e6b1298511a294122cadd928`; retained until 2027-01-28 11:06:34 UTC.
- This verifies the public build pipeline on that exact commit. It does not verify a physical media render on an Owner device or automatic artifact-byte backup into KIT.

Real PC/FFmpeg render acceptance remains separate.
