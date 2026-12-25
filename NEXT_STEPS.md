# Next steps

The current product state and verification commands are in `README.md`. Point-in-time local evidence is in `docs/evidence/platform-kernel-2026-12-24.md`; isolated-dev remote evidence is in `docs/evidence/remote-dev-2026-12-24.md`; first async evidence is in `docs/evidence/async-evaluations-2026-12-25.md`; cache/chunked execution evidence is in `docs/evidence/evaluation-cache-2026-12-25.md`; representative full-corpus cold/warm measurement evidence is in `docs/evidence/representative-corpus-measurement-2026-12-25.md`; artifact/reference input-transport evidence is in `docs/evidence/artifact-input-bundles-2026-12-25.md`; backend-aware admission/serialization evidence is in `docs/evidence/backend-admission-2026-12-25.md`; retention deletion-efficacy evidence is in `docs/evidence/retention-efficacy-2026-12-25.md`; failure-injection/retry-path privacy evidence is in `docs/evidence/failure-injection-privacy-2026-12-25.md`.

Phase 1 isolated-dev status:

- Access service token/policy/application are provisioned for `dev.language.warpgogol.com`;
- the dev Worker, Durable Object, Container application, custom hostname, and Cloudflare-managed DNS record are deployed;
- public `/`, protected unauthenticated `/v1`, authenticated health/capabilities, a real remote `/v1/check`, normal system-resolution access, standby-to-warm transition, and repeated scale-to-zero transitions are verified;
- remote cold-start, warm latency, bounded-concurrency, workload-memory/CPU, provisioned-allocation, marginal-cost-input, Workers Observability, and rollback smoke evidence are recorded, with the usual small-sample limitations where applicable.

Completed since the isolated-dev platform kernel:

- representative Werkstatt corpus measurement established that segment-atomic caching is economically critical;
- the separate version-marker gap was closed as unnecessary for authenticated rollback verification because `/v1/health` already exposes `CF_VERSION_METADATA` as `productRevision` without starting the backend;
- the bounded async-evaluation slice is implemented and verified in isolated dev, including encrypted ephemeral inputs, Workflow execution, D1 metadata, R2 evidence, editorial/baseline/coverage logic, idempotency, exact consumer-scoped lookup checks, and scheduled retention cleanup;
- tenant-scoped encrypted segment-atomic cache artifacts, immutable write-once artifact keys, cache-policy revision binding, explicit invalid/write/lookup-failure evidence, chunked async execution, and parallel artifact fan-out are implemented and verified locally and in isolated dev;
- the latest `warpgogol-r000083` representative corpus was measured end-to-end in isolated dev: 113 documents, 28,340 segments, 846,789 characters, 222 chunks, and approximately 4.84 MiB of create-request JSON;
- cold full-corpus evaluation succeeded in 56m 32s server time with 3,163 findings, exactly modeled cache counters (`20,189 hits / 7,892 misses`), zero cache write/invalid/lookup failures, exact ephemeral artifact cleanup, and scale-to-zero after the run;
- warm full-corpus evaluation succeeded in 8m 5.665s server time with all 28,081 analyzed segments served from cache, zero backend Durable Object/container usage, exact cold/warm semantic-evidence equality for the measured revision, and matching verdict/finding/coverage counts;
- initial marginal usage arithmetic is recorded in the representative measurement evidence: approximately `$0.2369` cold versus `$0.0110` warm per similar full evaluation before allowances/taxes/rounding/shared usage, with container usage dominating cold cost and R2 operations dominating warm cost;
- encrypted one-shot artifact/reference input bundles are implemented, typed in the public contract/client, verified end-to-end locally and in isolated dev, and measured against the representative corpus shape; synchronous chunk fan-out is no longer part of evaluation-create acceptance;
- initial backend-aware admission controls are implemented and verified in isolated dev: asynchronous evaluations are serialized through the deployed Workflow concurrency limit, creation is bounded by atomic tenant/global inflight caps, exact idempotent replay bypasses admission pressure, rejected artifact reservations are released, interactive checks remain fail-fast typed `429` under backend saturation, evaluation backend calls use bounded transient-saturation retry, and active queued evaluation inputs are protected from expiry cleanup;
- retention deletion efficacy is now proven locally and in isolated dev with controlled genuinely expired fixtures: ephemeral input objects, one-shot input artifacts, chunk-result objects, expired metadata rows, and (in fresh local accelerated state) result/cache objects are deleted by scheduled cleanup; isolated dev was restored to the normal daily cron/default retention afterwards;
- controlled non-production backend failure injection is implemented and proven in isolated dev: transient saturation produced a failed Workflow step attempt followed by successful retry, persistent backend unavailability exhausted retries and produced typed terminal `backend_unavailable`, failure cleanup removed ephemeral artifacts, and exact plaintext/form-encoded/marker/secret scans were zero across the bounded Workflow, D1, artifact, cache, final-evidence, and Workers Observability surfaces; the temporary injection binding was restored to empty afterwards.

Immediate next work:

1. decide whether runtime D1 schema bootstrap is sufficient for the next dev iteration or replace it with explicit migration files/provisioning before broader use;
2. decide whether chunk scheduling should become queue-aware to reduce cold fixed-pair idle time; cold utilization was 82.29%, while warm utilization was 95.53%;
3. decide whether cache-access optimization should raise lookup concurrency, change cache granularity/indexing, or both; warm evaluation avoids backend work but still performs about 18.2k distinct key/chunk cache reads and remains R2-operation bound;
4. make the operational observability privacy/access/retention decision, including client IP/network metadata and a broader plaintext/log audit beyond the bounded failure-injection scans;
5. design the Werkstatt input-bundle adapter and baseline re-key migration path without mutating Werkstatt in this product session;
6. use the representative measurement evidence and the new admission baseline to choose production frequency/cost thresholds, tenant metering, and the LT-D42 circuit breaker; only then consider a separate explicit production approval.

Do not follow the original generic Forge bootstrap instructions in this repository; the product is already governed as a managed product from the Warpgogol business control plane.

Do not provision or deploy production `language.warpgogol.com` without a separate deliberate operator approval. Do not stop or alter the legacy local LanguageTool container before migration cutover approval.
