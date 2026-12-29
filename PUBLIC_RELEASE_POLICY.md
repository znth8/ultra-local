# Public Edition Boundary

This repository is a standalone public distribution boundary.

## Allowed
- Independently reviewed ULTRA application source and tests.
- Public documentation and examples using synthetic data.
- Reproducible local setup and compatible open-source dependencies.
- Local-only deterministic media processing.

## Excluded
- Secrets, tokens, credentials, private keys, OAuth client material, and environment files.
- Private user/customer media, logs, workspace contents, model weights, datasets, and personal information.
- Internal-only endpoints, private repository identifiers, operational notes, cross-repository credentials, and private orchestration logic.
- Unreviewed provider integrations, cloud runners, billing configuration, and telemetry.
- Source or assets with unclear ownership or redistribution rights.

## Release gates
1. Review the complete source tree and every workflow before copying.
2. Scan for secrets, private endpoints, internal identifiers, and personal data.
3. Review dependency and asset licenses.
4. Use least-privilege workflow permissions and protect secrets from untrusted code.
5. Run tests and local media smoke tests; record exact results.
6. Publish only reviewed files, keeping this repository separate from private source.

## Current state
Only public-scope documentation is currently published. This is not yet a functional release. No tests or media renders are claimed.
