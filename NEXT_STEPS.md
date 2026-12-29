# Next steps

The current product state and verification commands are in `README.md`. Point-in-time evidence is under `docs/evidence/`; operational doctrine is under `docs/runbooks/` and release doctrine is in `RELEASING.md`.

## Current adoption state

- The isolated-dev environment is provisioned and behaviorally evidenced at `dev.language.warpgogol.com`, but it has not been refreshed with the integrated readiness-closure source.
- Production infrastructure exists behind `language.warpgogol.com`, but it is infrastructure-only evidence from an older build. It is not a current-source production refresh, not production-traffic validation, and not consumer cutover.
- The typed contract/client package `@warpgogol/language-tools@0.1.0` is publicly published from exact `develop` commit `047f9534614cdf91101f4751e9dd785d65d53807` with annotated tag `v0.1.0`; publication evidence is `docs/evidence/publication-0.1.0-2026-12-26.md`. This is package/source availability only, not consumer cutover.
- The conservative production-control baseline is machine-visible through `/v1/capabilities`; it is not final operator-approved production capacity, cost, or abuse policy.
- The operator has approved the initial production observability, rollback, fail-closed metering availability, and initial adoption evidence dispositions recorded in `docs/evidence/operator-production-policy-decisions-2026-12-26.md`.

## Completed product milestones

- representative Werkstatt corpus measurement established that atomic semantic-unit caching is economically critical; that measurement belongs to the retired positional input generation and must be refreshed for the current `@2` contract before capacity decisions;
- `/v1/health` exposes `CF_VERSION_METADATA` as privacy-safe `productRevision` for authenticated deployment/rollback verification without waking the backend;
- asynchronous bounded evaluations, encrypted ephemeral inputs, Workflow execution, D1 metadata, R2 evidence, editorial/baseline/coverage logic, idempotency, exact consumer-scoped lookup checks, chunked execution, and scheduled retention cleanup are implemented and evidenced in isolated dev;
- tenant-scoped encrypted semantic-unit cache artifacts, immutable write-once artifact keys, cache-policy revision binding, explicit invalid/write/lookup-failure evidence, and representative cold/warm full-corpus measurements are implemented and evidenced in isolated dev;
- encrypted one-shot artifact/reference input bundles are implemented and evidenced;
- backend-aware admission controls, typed `429` metadata, backend cadence/circuit mechanics, serialized evaluation execution, bounded retry behavior, result/evidence byte caps, and machine-readable production-control disclosure are implemented;
- controlled retention deletion efficacy and bounded backend-failure/privacy evidence exist for the explicitly tested failure classes;
- measurement-only interactive `/v1/check` metering is implemented and evidenced; interactive frequency/cost enforcement remains honestly `not-configured`;
- production-readiness closure is integrated into `develop`, including release doctrine, tenant/service-token runbooks, rollback/operations doctrine, byte limits, cadence controls, and explicit observability configuration;
- initial public source push and npm publication are complete under `RELEASING.md`, including full-history/tree secret scanning, exact commit/tag traceability, clean tarball inspection, registry visibility verification, and install/import smoke verification.

## Immediate next work

1. Implement the Werkstatt producer semantic-unit projection in the separately authorized Werkstatt workstream; do not mutate Werkstatt from this product session, and do not recreate a service-side positional adapter.
2. Refresh production Worker/Container/D1 state to the integrated current source only in the authorized production phase, applying migrations `0002` and `0003` before any metering-dependent or semantic-unit deployment and recording preservation evidence.
3. Rehearse consumer service-token rotation before cutover using `docs/runbooks/service-token-rotation.md`; production Werkstatt must use a distinct token and never provisioning/dev/probe credentials.
4. Implement and verify the approved observability access posture in the production lane; keep the initial 100% logs/traces adoption-window posture, then perform the post-window trace-sampling review.
5. Implement and rehearse the Werkstatt-side consumer rollback switch before authoritative cutover according to `docs/runbooks/production-rollback.md`.
6. Refresh representative cold/warm measurements against the `@2` semantic-unit contract before capacity or cost decisions; retired positional-generation measurements are historical input evidence only.
7. Implement semantic release diffing as a real product lane before authoritative release integration depends on it.
8. Use refreshed representative measurements plus controlled production-adoption data to select final numeric production frequency/cost/capacity/abuse thresholds through a versioned policy revision.
9. Consider cache-access/chunk-scheduling optimization only after correctness and adoption gates are re-established on the current contract.

## Explicit boundaries

Do not follow the original generic Forge bootstrap instructions in this repository; the product is governed as a managed product from the Warpgogol business control plane.

Do not mutate production or isolated-dev Cloudflare state from ordinary documentation/implementation sessions. Provisioning commands are safe dry-run validation unless their deliberate `--apply` form is explicitly authorized for the current phase.

Do not stop, alter, or decommission the legacy local LanguageTool container/image as part of Language Tools readiness or adoption work. Legacy decommissioning is a separate post-cutover approval.
