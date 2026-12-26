# Production operations runbook

Status: initial operational doctrine for the production-readiness lane. It does not authorize consumer cutover. The operator-approved initial observability, rollback, metering-availability, and shadow-diff dispositions are recorded in `docs/evidence/operator-production-policy-decisions-2026-12-26.md`; production implementation/rehearsal evidence is still future work.

## Production-control posture disclosure

`/v1/capabilities` exposes a machine-readable `productionControls` object with revision `production-control-policy-1`.

Current enforced baseline:

- asynchronous evaluation admission: tenant/global inflight caps and rolling tenant hour/day frequency caps are enforced with typed retryable `429` responses;
- backend admission: bounded concurrency, token-bucket burst/sustained cadence, and a per-Durable-Object circuit breaker are enforced;
- interactive `/v1/check`: usage/cost metering is measurement-only; numeric sync frequency and cost `429` caps are explicitly `not-configured`;
- result/evidence byte limits are enforced for sync responses, evaluation evidence artifacts, and evaluation result responses.

These values are a conservative baseline, not final operator-approved production capacity/cost/abuse thresholds. Final numeric production policy requires measurement evidence and a versioned contract/policy update.

When investigating `429` responses, use the typed details rather than inferring the cause from status alone:

- `scope` and `limit` identify the saturated control;
- `max`, tenant/global counts, `retryAfterMs`, `saturationBehavior`, and circuit cooldown fields explain the control state;
- `policyRevision` ties the behavior to the disclosed production-control policy revision.

Backend circuit and cadence state are held in the backend Durable Object instance. They reset if the object restarts and are protective in-memory controls, not a distributed durable abuse ledger.

## Byte-limit behavior

The initial byte caps are anti-resource-exhaustion controls:

- sync check response JSON: 1 MiB;
- evaluation evidence artifact JSON: 8 MiB;
- evaluation result response JSON: 9 MiB.

A request that exceeds them fails closed with typed `413 payload_too_large` metadata. These caps do not redefine the larger input-upload bounds, and they are not a promise that every input accepted under count/character limits can produce successful evidence. Oversized-output failures must be investigated as product-limit events, not silently retried in a loop.

## Interactive metering availability

The operator-approved initial posture is fail-closed metering through production shadow and initial authoritative cutover. If required metering migration/schema state or writes are unavailable, `/v1/check` returns typed retryable `503 metering_unavailable` rather than executing or returning unmetered analysis. A successful response is not returned when its completion metering write failed.

Do not weaken this posture merely to reduce visible errors. It may be revisited only after measured production availability incidents and an explicit versioned policy revision.

## Retention and cache-orphan operations

Normal scheduled cleanup runs daily at `17 3 * * *` UTC. Production must not use the development-only shortened retention/orphan overrides or the temporary accelerated cron used in verification.

Retention cleanup logs summarize privacy-safe counters, including:

```text
staleJobsFailed
inputArtifactsDeleted
inputBundleArtifactsDeleted
chunkResultArtifactsDeleted
resultArtifactsDeleted
cacheArtifactsDeleted
cacheOrphanCandidates
cacheOrphansCurrent
cacheOrphansDeleted
cacheOrphansUnknown
jobRowsDeleted
inputArtifactRowsDeleted
interactiveMeteringRowsDeleted
```

Cache lifecycle doctrine:

- current objects are never deleted by orphan cleanup;
- orphan objects are deleted only after the default 30-day grace period;
- unknown or unreadable objects are never deleted automatically;
- previous-revision objects remain available during the grace period for rollback;
- schema/capability/key-input/malformed-body drift is the only orphan deletion classes.

The isolated-dev accelerated proof exposed a wall-time risk when the cleanup scans a large cache prefix every minute. The normal daily cadence and 30-day grace reduce the candidate set, but production operation must watch scheduled outcome, wall time, cache prefix growth, and `cacheOrphanCandidates`/`cacheOrphansUnknown`. If scheduled cleanup approaches the platform wall-time ceiling, open a performance lane for metadata-based classification or bounded/paginated cleanup. Do not manually mass-delete unknown objects; they may be evidence or current-but-unreadable data.

## Failure-mode retention boundary

Current failure-injection evidence proves cleanup/privacy behavior only for the exercised classes:

- transient backend saturation followed by retry success;
- persistent backend unavailability exhausting retry and becoming typed terminal failure.

It does **not** prove every R2, D1, Workflow, platform, container, network, encryption, or partial-write failure mode. Therefore:

- do not claim full failure-mode retention verification;
- treat unexercised failure classes as residual production risk;
- when a new production failure class occurs, inspect job status, ephemeral input/chunk prefixes, result artifact presence, cache write counters, and scheduled cleanup counters before assuming cleanup correctness;
- reproduce new failure classes in controlled isolated dev where feasible before changing production cleanup logic;
- any manual production artifact/metadata deletion is destructive and requires explicit operator approval outside routine operations.

## Observability production posture

The operator-approved initial adoption-window posture is:

- Workers logs enabled, persisted, invocation logs enabled, head sampling `1`;
- Workers traces enabled, persisted, head sampling `1` for the bounded initial adoption window;
- query-string redaction enabled;
- no external log/trace export destinations initially;
- observability access scoped to `Metadata Read-Only` on the production Worker for people or agents that need debugging access.

The current source Worker configuration already matches the initial sampling/persistence/redaction posture. The initial adoption window begins with production-shadow/consumer use after the current-source production refresh and ends at an explicit post-window operational review. After that window, the default direction is to keep persisted logs at head sampling `1` unless measured volume/cost proves that too expensive, and to reduce persisted traces toward head sampling `0.1` or revise that target from production evidence. External export requires a separate retention/access decision.

The 2026-12-26 bounded isolated-dev evidence showed zero controlled plaintext/canary/tenant/query-token/secret hits on scanned public surfaces, but also confirmed persisted client IP/network/geolocation, user-agent, TLS fingerprint, evaluation/request/trace/workflow/Durable Object identifiers, trace error strings, and broad automatic tracing. The operator accepts that documented seven-day platform retention and metadata exposure for the initial window. Observability evidence must still be treated as operational metadata with privacy significance, not as a harmless debug stream.

## Health and deployment verification

Use authenticated `GET /v1/health` for privacy-safe deployment facts:

- `productRevision` is Cloudflare version metadata for the running Worker version;
- backend `mode`/`status` exposes standby/starting/warm/degraded facts without waking the backend deliberately;
- capability revision is part of backend health metadata.

Use authenticated `GET /v1/capabilities` for exact capability composition and production-control disclosure. Do not use response timing alone as proof that a rollback or deployment picked up the intended version.
