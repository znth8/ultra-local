# Public Edition Boundary

This repository is a standalone public distribution boundary. Only the local deterministic media-processing subset is included.

## Included
- Local Node.js CLI, offline media-processing modules, and loopback-only browser Studio.
- Tests and examples using synthetic, non-sensitive data.
- Public setup, usage, and security documentation.
- Read-only GitHub Actions CI for tests and syntax checks.

## Explicitly excluded
- API keys, tokens, credentials, private keys, OAuth client material, and environment files.
- Private user/customer media, logs, workspaces, model weights, datasets, and personal information.
- Internal-only endpoints, private repository identifiers, operational notes, cross-repository credentials, and private orchestration logic.
- NZDIG/FACTORY routing, remote jobs, private R2 adapters, Cloudflare/storage integrations, shared workers, and internal automation.
- Experimental generative model code and model weights.
- Provider integrations, cloud runners, billing configuration, and telemetry.
- Source or assets with unclear ownership or redistribution rights.

## Review gates
1. Review the complete source tree and workflows before copying.
2. Scan for secrets, private endpoints, internal identifiers, and personal data.
3. Review dependency and asset licenses.
4. Use least-privilege workflow permissions and protect secrets from untrusted code.
5. Run tests and local media smoke tests; record exact results.
6. Publish only reviewed files, keeping this repository separate from private source.

## Current state
The selected local CLI and localhost-only Studio modules, tests, and synthetic examples have been published. GitHub Actions run #7 passed syntax validation and all 74 tests; run #8 passed after the Windows launcher was added. Real-media acceptance on an Owner device remains pending.
