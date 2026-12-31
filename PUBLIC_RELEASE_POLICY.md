# Public Edition Boundary

This repository is a standalone public distribution boundary. Only the local deterministic media-processing subset and its repository-local public build engine are included.

## Included
- Local Node.js CLI, offline media-processing modules, and loopback-only browser Studio.
- Tests and examples using synthetic, non-sensitive data.
- Public setup, usage, build and security documentation.
- A repository-local GitHub Actions build/test runner with read-only source permissions and no secrets.
- A public-only package builder that rejects unapproved paths and high-confidence credential patterns.

## Explicitly excluded
- API keys, tokens, credentials, private keys, OAuth client material, and environment files.
- Private user/customer media, logs, workspaces, model weights, datasets, and personal information.
- Internal-only endpoints, private repository identifiers, operational notes, cross-repository credentials, and private orchestration logic.
- Internal routing, remote jobs, private storage adapters, cross-repository integrations, shared workers, and internal automation.
- Experimental generative model code and model weights.
- Provider integrations, cloud runners, billing configuration, and telemetry.
- Source or assets with unclear ownership or redistribution rights.

## Build and compute controls
1. Workflows build only the checked-out `znth8/ultra-local` public source.
2. Workflow permissions are read-only; no repository secrets are exposed to pull-request code.
3. Hosted runners are ephemeral and are not offered as shared compute.
4. The builder uses a public-path allowlist, credential-pattern checks, SHA-256 file records and a source-commit identity.
5. Build outputs are retained as GitHub Actions artifacts for 30 days. They are not automatically published as releases.
6. The workflow never accesses or checks out a private repository.

## Backup boundary
No external or private archive destination is configured by this public edition. No archive credentials, private repository identifiers, scheduled mirroring, or artifact-transfer workflow are included. Generated Actions artifacts remain attached to their originating runs until GitHub's retention period expires; any future external transfer requires a separate, reviewed, least-privilege integration and independent receipt verification.

## Review gates
1. Review the complete source tree and workflows before copying.
2. Scan for secrets, private endpoints, internal identifiers, and personal data.
3. Review dependency and asset licenses.
4. Use least-privilege workflow permissions and protect secrets from untrusted code.
5. Run tests and local media smoke tests; record exact results.
6. Publish only reviewed files, keeping this repository separate from private source.

## Current state
The selected local CLI and localhost-only Studio modules, tests, and synthetic examples are public. Build/runner workflow run #20 passed on commit `784ae4b09501d66969fbe5c96176c815ade1520b`: syntax/policy checks, CLI smoke checks, 77 tests, package build, SHA-256 verification and artifact upload. Generated artifacts are retained by GitHub Actions for 30 days; external artifact transfer remains not implemented or verified. Real-media acceptance on an Owner device remains pending.
