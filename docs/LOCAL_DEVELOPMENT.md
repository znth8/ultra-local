# Local Development

## Runtime

- Node.js 22+
- FFmpeg and FFprobe on PATH for media operations

Install no packages for the core runtime. From the repository root:

```bash
npm test
npm run check
npm run ultra -- doctor
```

## Safety

This public edition intentionally excludes remote routing, private object storage, external provider clients, private ecosystem integrations, telemetry, and model weights. Do not add those components without a public-scope review and explicit opt-in design.

Use synthetic media and project fixtures in tests. Do not commit source footage, rendered media, personal data, credentials, or local workspace files.
