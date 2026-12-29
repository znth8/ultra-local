# Repository-local engine contract

ULTRA Local already has its own Node.js CLI, local media pipeline, FFmpeg/FFprobe adapter, public build packager, and repository-local GitHub Actions CI. Do not add a second Python runner.

## Local ownership
- Executes local media inspection, project validation, render planning and rendering only.
- Build and CI execute in this repository's own ephemeral GitHub-hosted runner.
- No remote job intake, cross-repository dispatch, shared workers, private source checkout, credentials, external AI, or paid compute.
- Media inputs are local filesystem paths; network URLs are not accepted.

## Common engine shape
Each repository owns its own execution context and domain adapter. Zenith owns ecosystem orchestration and the private master map; this public repository contains no ecosystem map, private repository inventory, or internal routing data.

## Validation
Run `npm test`, `npm run check`, and `npm run build:public`. Real device/FFmpeg render acceptance remains a separate local test.