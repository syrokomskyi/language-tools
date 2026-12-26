# Next steps

The current product state and verification commands are in `README.md`. Point-in-time evidence is under `docs/evidence/`; operational doctrine is under `docs/runbooks/` and release doctrine is in `RELEASING.md`.

## Current adoption state

- The isolated-dev environment is provisioned and behaviorally evidenced at `dev.language.warpgogol.com`.
- Production infrastructure exists behind `language.warpgogol.com`, but it is infrastructure-only evidence from an older build. It is not a current-source production refresh, not production-traffic validation, and not consumer cutover.
- The typed contract/client package is still semver `0.x` and must follow `RELEASING.md` before any npm publication or first public push.
- The conservative production-control baseline is machine-visible through `/v1/capabilities`; it is not final operator-approved production capacity, cost, or abuse policy.

## Completed product milestones

- representative Werkstatt corpus measurement established that segment-atomic caching is economically critical;
- `/v1/health` exposes `CF_VERSION_METADATA` as privacy-safe `productRevision` for authenticated deployment/rollback verification without waking the backend;
- asynchronous bounded evaluations, encrypted ephemeral inputs, Workflow execution, D1 metadata, R2 evidence, editorial/baseline/coverage logic, idempotency, exact consumer-scoped lookup checks, chunked execution, and scheduled retention cleanup are implemented and evidenced in isolated dev;
- tenant-scoped encrypted segment-atomic cache artifacts, immutable write-once artifact keys, cache-policy revision binding, explicit invalid/write/lookup-failure evidence, and representative cold/warm full-corpus measurements are implemented and evidenced in isolated dev;
- encrypted one-shot artifact/reference input bundles are implemented and evidenced;
- backend-aware admission controls, typed `429` metadata, backend cadence/circuit mechanics, serialized evaluation execution, bounded retry behavior, result/evidence byte caps, and machine-readable production-control disclosure are implemented;
- controlled retention deletion efficacy and bounded backend-failure/privacy evidence exist for the explicitly tested failure classes;
- measurement-only interactive `/v1/check` metering is implemented and evidenced; interactive frequency/cost enforcement remains honestly `not-configured`.

## Immediate next work

1. Complete and integrate the current production-readiness closure session honestly, including full validation and control-plane spec synchronization.
2. Perform the first public source push and npm publication only under `RELEASING.md`, including the full-history/tree secret scan and exact commit/tag/tarball traceability.
3. Implement the Werkstatt input-bundle adapter and shadow usage lane in the separately authorized Werkstatt workstream; do not mutate Werkstatt from this product session.
4. Refresh production Worker/Container/D1 state to the integrated current source only in the authorized production phase, applying migration `0002` before any metering-dependent deployment and recording preservation evidence.
5. Rehearse consumer service-token rotation before cutover using `docs/runbooks/service-token-rotation.md`; production Werkstatt must use a distinct token and never provisioning/dev/probe credentials.
6. Present the remaining operator decision package once evidence is ready: production observability posture, rollback posture, fail-closed metering availability posture, and consolidated disposition of editorially material shadow diffs.
7. Implement semantic release diffing as a real product lane before authoritative release integration depends on it. The shadow-reconciliation schemas and fail-closed reference probe are evidence contracts, not that lane.
8. Use representative measurements plus controlled production-shadow data to select final numeric production frequency/cost/capacity/abuse thresholds through a versioned policy revision.
9. Consider cache-access/chunk-scheduling optimization only after correctness and adoption gates: cold utilization was 82.29%, warm utilization was 95.53%, and warm evaluations remain R2-operation bound.

## Explicit boundaries

Do not follow the original generic Forge bootstrap instructions in this repository; the product is governed as a managed product from the Warpgogol business control plane.

Do not mutate production or isolated-dev Cloudflare state from ordinary documentation/implementation sessions. Provisioning commands are safe dry-run validation unless their deliberate `--apply` form is explicitly authorized for the current phase.

Do not stop, alter, or decommission the legacy local LanguageTool container/image as part of Language Tools readiness or shadow work. Legacy decommissioning is a separate post-cutover approval.
