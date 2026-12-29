# Security Policy

## Scope
ULTRA Local is intended to process media on the user's own machine. The public release must not require private ecosystem credentials or remote execution services.

## Reporting
Do not publish credentials, private media, or exploit details in public issues. Report suspected vulnerabilities privately to the repository maintainers through GitHub's private vulnerability reporting feature when available.

## Safe-use requirements
- Keep the local service bound to loopback unless a future release documents a separately reviewed network mode.
- Treat imported media and project files as untrusted input.
- Do not place secrets or personal media in issues, pull requests, CI logs, or test fixtures.
- Do not enable telemetry, paid services, or external AI providers without explicit opt-in and documentation.

## Release status
The repository is currently a documentation scaffold. A runnable release and supported security response SLA have not yet been established.
