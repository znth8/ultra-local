# Security Policy

## Scope

ULTRA Local is a standalone local media CLI with an optional browser Studio served only on `127.0.0.1`. It does not operate a public network server, remote worker, private storage adapter, or external provider integration.

## Reporting

Do not publish credentials, private media, or exploit details in public issues. Report suspected vulnerabilities privately to repository maintainers through GitHub's private vulnerability reporting feature when available.

## Safe-use requirements

- Treat imported media and project files as untrusted input.
- Use absolute local paths for media assets; remote URLs are not accepted.
- Do not place secrets or personal media in issues, pull requests, CI logs, or test fixtures.
- Do not enable telemetry, paid services, cloud execution, or external AI providers.
- Review all FFmpeg arguments and filesystem operations when changing the media runtime.

## Release status

The public CLI and localhost-only Studio pass the current automated syntax and test suite (74 tests in run #7). Real-device media rendering and Windows launcher acceptance remain pending. No production security SLA is claimed.
