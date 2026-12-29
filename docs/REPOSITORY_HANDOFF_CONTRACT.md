# Repository-local execution and artifact handoff contract

## Roles

- The upstream task coordinator owns task intake, prioritization, task envelopes, and dispatch decisions.
- This repository owns its source, specialized local engine, validation rules, execution workflow, and compute allocation. A task runs in this repository's own GitHub repository context; no other repository lends compute or executes this repository's source.
- The central artifact archive is a downstream, pull-oriented destination for completed outputs and evidence. It does not dispatch work and cannot trigger a new build.

## Task lifecycle

1. The coordinator submits a bounded task envelope identifying this repository, immutable source ref, allowed task type, limits, and expected output contract.
2. This repository validates the envelope locally, including repository identity, allowed task, ref, path boundaries, resource limits, and required approvals.
3. This repository's local engine performs the work on this repository's own GitHub Actions compute.
4. The repository emits a completed result with artifact manifest, source commit, task identity, byte size, SHA-256 digest, test evidence, and data classification.
5. The archive destination independently pulls the completed artifact, validates provenance and digest, applies its own admission policy, and records the result. The producer does not receive archive credentials.

## Non-negotiable boundaries

- No central Runner or shared compute service executes another repository's workload.
- No repository may check out, build, test, or repair another repository's source as a dispatched task.
- No consumer may trigger a new build by requesting an artifact.
- No direct public webhook, issue, repository-dispatch, or unauthenticated task intake is implied by this contract.
- No credentials, private source, private repository names, internal topology, routing tables, or master architecture map belong in this public repository.
- Private and sensitive outputs never enter public artifacts, logs, caches, releases, or commits.
- Artifact transfer is inactive until the destination-owned authenticated pull, integrity verification, negative tests, and end-to-end acceptance have been implemented and verified.

## Status semantics

Documentation of this contract does not mean coordinator dispatch or archive transfer is live. Report implementation, CI, dispatch integration, artifact transfer, and end-to-end acceptance as separate statuses. Never claim operational integration without exact-run evidence.
