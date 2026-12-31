# Local Development

## Runtime

The optional browser Studio is served only on loopback (`127.0.0.1`) and uses a local disk workspace. On Windows, `start-ultra.cmd` starts the server and opens the browser. On other platforms, run `npm start` and open `http://127.0.0.1:8787/`.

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


## Owner-device acceptance (Windows)

Run this from a clean checkout of the repository after installing Node.js 22+ and FFmpeg/FFprobe:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\scripts\owner-device-acceptance.ps1
```

The harness runs the unit suite, JavaScript syntax/policy checks, a synthetic MP4 and image-sequence render end-to-end test, and `ultra doctor`. It writes command logs, two synthetic MP4 outputs, render evidence, SHA-256 digests, and `acceptance-summary.json` under:

`%USERPROFILE%\ultra-owner-acceptance\<timestamp>\`

It does not modify source media, delete an existing `dist` folder, build a public distribution package, use external AI, or upload evidence anywhere. A PASS is evidence for the machine on which the command ran; GitHub's Windows CI run is not a substitute for the Owner's own device acceptance.
