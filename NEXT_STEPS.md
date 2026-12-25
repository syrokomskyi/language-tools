# Next steps

The current product state and verification commands are in `README.md`. Point-in-time local evidence is in `docs/evidence/platform-kernel-2026-12-24.md`; isolated-dev remote evidence is in `docs/evidence/remote-dev-2026-12-24.md`; first async evidence is in `docs/evidence/async-evaluations-2026-12-25.md`.

Phase 1 isolated-dev status:

- Access service token/policy/application are provisioned for `dev.language.warpgogol.com`;
- the dev Worker, Durable Object, Container application, custom hostname, and Cloudflare-managed DNS record are deployed;
- public `/`, protected unauthenticated `/v1`, authenticated health/capabilities, a real remote `/v1/check`, normal system-resolution access, standby-to-warm transition, and one historical post-hardening scale-to-zero transition are verified;
- first remote cold-start, warm latency, bounded-concurrency, workload-memory/CPU, provisioned-allocation, marginal-cost-input, Workers Observability, and rollback smoke evidence are recorded, but they remain small diagnostic samples rather than production measurements.

Completed since the isolated-dev platform kernel:

- representative Werkstatt corpus measurement established that segment-atomic caching is economically critical;
- the separate version-marker gap was closed as unnecessary for authenticated rollback verification because `/v1/health` already exposes `CF_VERSION_METADATA` as `productRevision` without starting the backend;
- the first bounded async-evaluation slice is implemented and verified in isolated dev, including encrypted ephemeral inputs, Workflow execution, D1 metadata, R2 evidence, editorial/baseline/coverage logic, idempotency, exact consumer-scoped lookup checks, and scheduled retention cleanup;
- one post-async scale-to-zero observation stopped the container approximately 453 seconds after backend activity, consistent with the earlier five-minute-plus-eviction measurement.

Immediate next work:

1. observe or deliberately trigger the retention cleanup path in isolated dev and record operational evidence;
2. decide whether runtime D1 schema bootstrap is sufficient for the next dev iteration or replace it with explicit migration files/provisioning before broader use;
3. implement segment-atomic cache artifacts plus chunked/full-corpus execution; only then remove `no-cache-1` from the capability revision;
4. review whether artifact key hierarchy should become explicitly tenant-hashed (`tenants/<hash>/...`) before cache artifacts are introduced, even though evaluation authorization is already tenant-scoped through D1;
5. run representative Werkstatt-shaped async corpus measurements and derive production numeric capacity/rate/cost thresholds, including Worker CPU-time, Workflow, D1/R2, and Durable Object cost modeling;
6. make the operational observability privacy/access/retention decision, including client IP/network metadata;
7. design the Werkstatt input-bundle adapter and baseline re-key migration path without mutating Werkstatt in this product session.

Do not follow the original generic Forge bootstrap instructions in this repository; the product is already governed as a managed product from the Warpgogol business control plane.

Do not provision or deploy production `language.warpgogol.com` without a separate deliberate operator approval. Do not stop or alter the legacy local LanguageTool container before migration cutover approval.
