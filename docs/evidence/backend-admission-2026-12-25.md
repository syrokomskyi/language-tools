# Backend-aware admission evidence — 2026-12-25

This document records the initial backend-aware admission, queueing, and backend-saturation controls for Warpgogol Language Tools. It is evidence for an isolated-development implementation slice, not production approval and not the final production frequency/cost policy.

## Boundary

- Environment: local `cf dev` plus isolated development at `dev.language.warpgogol.com`.
- Production `language.warpgogol.com` was not provisioned or deployed.
- Werkstatt, client sites, DNS, npm publication, git remotes, and the legacy local LanguageTool container were not mutated.
- Probe artifacts under `artifacts/measurements/` are ignored local evidence and are mode `0600`. They contain evaluation ids, typed error metadata, and synthetic probe text shape, but no Access or worker secret values.
- The existing isolated-dev input/cache encryption namespace was reused; no secret rotation occurred in this session.

## Implemented initial policy

The implemented slice deliberately separates backend oversubscription control from the still-open production frequency/cost decision:

1. Asynchronous evaluations are serialized through the deployed Workflow concurrency limit `1`. Additional Workflow instances are queued by the Cloudflare Workflows platform rather than rejected.
2. Evaluation creation is bounded by an atomic conditional D1 insert counting jobs in `queued` or `running` status:
   - maximum `2` inflight evaluations per tenant scope;
   - maximum `4` inflight evaluations globally.
3. Exact idempotent evaluation replay is resolved before admission. Replaying an already-created evaluation does not depend on current inflight load.
4. Admission rejection is typed retryable `429 rate_limited` with details naming the scope, limit, maximum, and counted inflight statuses.
5. If an artifact-reference evaluation is rejected after its one-shot artifact was reserved, the reservation is released. Rejected inline evaluation input objects are deleted immediately.
6. Interactive `/v1/check` remains fail-fast: backend concurrency saturation is typed retryable `429 rate_limited` with `saturationBehavior: "fail-fast"`.
7. Asynchronous evaluation analysis treats backend saturation as transient and performs bounded exponential backoff before failing closed. The bounded retry exists so short interactive traffic cannot turn every evaluation chunk step into a retrying/failing step merely because four backend lanes are momentarily occupied.
8. Retention cleanup now protects consumed input artifacts and inline ephemeral input objects while their consuming evaluation is still `queued` or `running`. This matters because platform serialization can legitimately keep an accepted evaluation queued before it starts.
9. Stale active evaluations are first terminated best-effort at Workflow level and then marked failed as `evaluation_timeout`; termination errors are deliberately non-blocking because the D1 lifecycle must still fail closed.

These numbers are an initial anti-oversubscription policy. They are not final production tenant-rate, frequency, cost-budget, or circuit-breaker thresholds. LT-D42 still requires a separate measured production decision for those controls.

## Implementation validation

Validation in the session worktree:

```text
pnpm format:check   pass
pnpm build:check    pass
pnpm test           pass — 11 files / 72 tests
pnpm cf:build       pass
pnpm deploy:dry-run pass
pnpm provision:dev  pass in dry-run planning mode
```

The unit/integration suite includes coverage for:

- atomic per-tenant and global conditional admission insertion, including admission release after a terminal status;
- bounded evaluation-path retry on backend concurrency saturation;
- continued fail-fast behavior for synchronous checks;
- retention protection for ephemeral input objects belonging to queued/running evaluations;
- retention protection for consumed one-shot input artifacts while the consuming evaluation is active;
- best-effort Workflow termination before stale active jobs are marked failed.

## Local probe and emulator limitation

The admission probe was run against local `cf dev` before deployment. Locally it proved the create-admission branch:

- two initial inline evaluations were accepted with HTTP `202`;
- a third artifact-reference evaluation was rejected with HTTP `429 rate_limited`, scope `tenant`, limit `maxInflightEvaluationsPerTenant`, max `2`;
- after capacity became available, the same artifact reference was accepted with HTTP `202`, demonstrating that the rejection had released the one-shot artifact reservation.

The local run deliberately failed its serialization assertion: both initial evaluations overlapped. This is a local Workflow emulator limitation, not remote execution evidence. The local emulator does not enforce the deployed per-Workflow concurrency limit, so serialization must be verified against the deployed Workflow runtime. Local probe artifact:

```text
artifacts/measurements/admission-local-probe.json
sha256: 60ca415b71fe35340e61e0185bed37cf7c29fe7065657a5c82ed3bccb2770244
mode: 0600
```

## Isolated-development deployment

The implementation was deployed only to isolated development through the normal provisioning path:

```text
pnpm provision:dev -- --apply
```

Result:

```text
Worker version: e18193c7-6f49-45d5-936e-e0ad9ab3be31
hostname:       dev.language.warpgogol.com
D1 binding:     language-tools-dev-evaluations
R2 binding:     language-tools-dev-artifacts
Workflow:       language-tools-dev-evaluations
cron:           17 3 * * *
```

Provisioning results:

- Access service token, policy, and application: unchanged;
- Worker secrets: existing local artifact reused, no encryption-namespace rotation;
- Worker deployment: applied;
- public landing: `200`;
- unauthenticated `/v1` probe: `401`;
- authenticated health after deployment: `200`, backend initially `standby`, product revision `e18193c7-6f49-45d5-936e-e0ad9ab3be31`;
- capability revision remained `languagetool-6.8+e807fcde.secoverlay-1.segment-atomic-1.cache-2` because analysis semantics did not change.

## Remote admission, idempotency, and serialization probe

The combined probe was run against `https://dev.language.warpgogol.com` with tenant namespace `language-tools-admission-probe-remote-20261225b`:

```text
runId:      f42145e7-5752-4d24-bc25-f8422602a11b
artifactId: inb_272e9316-ef68-4cb7-8231-56d105013bf3
input:      1 document / 4 segments / 124 chars / 871 canonical bytes
outcome:    pass
```

Probe artifact:

```text
artifacts/measurements/admission-remote-probe-full.json
sha256: 8659ee730c46054a3186b5c860d6f59051c1eaf0e3ab84f31fb1cea3aba5be6b
mode: 0600
```

### Admission outcomes

The probe created two inline evaluations concurrently. While both were inflight:

| probe case                                              | observed result                                                                                      |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| exact replay of the first create request                | HTTP `200`, original evaluation id `eval_01edbaf3-e349-4db1-a9c3-d20604446d30`                       |
| new artifact-reference evaluation                       | HTTP `429 rate_limited`, retryable, scope `tenant`, limit `maxInflightEvaluationsPerTenant`, max `2` |
| new inline evaluation                                   | HTTP `429 rate_limited`, retryable, same tenant admission details                                    |
| same artifact reference after capacity became available | HTTP `202`, evaluation id `eval_c06b1d24-fc3b-418a-810c-d78ad9ed0e2f`                                |

The artifact-reference reuse after rejection is the important one-shot reservation proof: the first rejected create had transiently reserved the artifact, but the reservation was released; the artifact was not consumed until the later accepted evaluation.

### Serialization timeline

Application-visible evaluation timestamps were:

| evaluation                                  | createdAt                  | startedAt                  | completedAt                | status      |
| ------------------------------------------- | -------------------------- | -------------------------- | -------------------------- | ----------- |
| `eval_01edbaf3-e349-4db1-a9c3-d20604446d30` | `2026-12-25T06:21:53.683Z` | `2026-12-25T06:21:55.690Z` | `2026-12-25T06:22:03.230Z` | `succeeded` |
| `eval_0caea9eb-f652-4545-993a-84abaf814bb1` | `2026-12-25T06:21:53.774Z` | `2026-12-25T06:22:04.661Z` | `2026-12-25T06:22:09.254Z` | `succeeded` |
| `eval_c06b1d24-fc3b-418a-810c-d78ad9ed0e2f` | `2026-12-25T06:22:04.064Z` | `2026-12-25T06:22:10.720Z` | `2026-12-25T06:22:15.503Z` | `succeeded` |

No execution intervals overlapped. Platform Workflow instance data independently showed the same serialization boundary:

| instance                                    | created_on                 | started_on                 | ended_on                   | status     |
| ------------------------------------------- | -------------------------- | -------------------------- | -------------------------- | ---------- |
| `eval_01edbaf3-e349-4db1-a9c3-d20604446d30` | `2026-12-25T06:21:54.135Z` | `2026-12-25T06:21:55.000Z` | `2026-12-25T06:22:03.000Z` | `complete` |
| `eval_0caea9eb-f652-4545-993a-84abaf814bb1` | `2026-12-25T06:21:54.166Z` | `2026-12-25T06:22:04.000Z` | `2026-12-25T06:22:09.000Z` | `complete` |
| `eval_c06b1d24-fc3b-418a-810c-d78ad9ed0e2f` | `2026-12-25T06:22:04.330Z` | `2026-12-25T06:22:10.000Z` | `2026-12-25T06:22:15.000Z` | `complete` |

The second instance was created before the first finished but started only after the first ended. The third was created while the second was inflight and started only after the second ended. This is the desired durable platform queueing behavior.

Workflow API evidence artifact:

```text
artifacts/measurements/admission-remote-workflow-instances.json
sha256: c99048e86bf6beb99fe6fb0c1d1b6b3fb7097987bf9f6d6fd0d4df4e37a12c3b
mode: 0600
```

## Interactive fail-fast saturation evidence

After the asynchronous probes completed, the probe sent eight concurrent `/v1/check` requests. Each request contained six unique German segments, so two concurrent checks could occupy all four backend lanes.

Observed distribution:

```text
requests:   8
HTTP 200:   2
HTTP 429:   6
unexpected: 0
```

Every `429` body was typed `rate_limited`, retryable, and carried:

```text
backend:             languagetool
limit:               maxConcurrentBackendRequests
max:                 4
saturationBehavior:  fail-fast
```

This verifies that the bounded retry policy applies only to asynchronous evaluation analysis and did not weaken the interactive fail-fast contract.

## Remote lifecycle and cleanup evidence

Read-only D1 and R2 checks after the remote probe showed:

- all three admitted evaluation rows were `succeeded` with matching started/completed timestamps;
- artifact row `inb_272e9316-ef68-4cb7-8231-56d105013bf3` was `consumed` by `eval_c06b1d24-fc3b-418a-810c-d78ad9ed0e2f` and had `deleted_at: 2026-12-25T06:22:12.503Z`;
- the consumed source artifact object was absent from R2;
- `input/evaluations/` listed zero remaining objects, covering both completed inline inputs and the immediately rejected inline input cleanup path;
- final evidence objects existed for all three admitted evaluations, each 6,091 bytes.

Evidence artifacts:

```text
artifacts/measurements/admission-remote-d1-lifecycle.json
sha256: 22248e60653aed8ce8be1f945e2969814437d4889f0ed6364e940b8bd93f74af

artifacts/measurements/admission-remote-input-objects.json
sha256: 37517e5f3dc66819f61f5a7bb8ace1921282415f10551d2defa5c3eb0985b570

artifacts/measurements/admission-remote-source-artifact-objects.json
sha256: 37517e5f3dc66819f61f5a7bb8ace1921282415f10551d2defa5c3eb0985b570

artifacts/measurements/admission-remote-result-objects.json
sha256: 39047976580eff263271f0d13496b775916809e06d57b212e694531f8a132397
```

The two empty R2 listing artifacts have the same digest because both API responses are empty arrays. This does not imply that the queried prefixes were the same; the command paths are preserved in this document.

## Scale-to-zero

The admission slice did not weaken scale-to-zero behavior. The interactive probe's terminal event at `2026-12-25T06:22:21.603Z` is a conservative upper bound for the last backend-backed activity. The container instance transitioned to `stopped` at `2026-12-25T06:27:21.667Z`; live account usage at `2026-12-25T06:29:08Z` reported zero instances, zero vCPU, zero memory, and zero disk.

Because the exact final backend response completion inside the interactive burst is not separately timestamped, the measured interval is at least approximately `300s` and no precise sub-minute eviction percentile is claimed. It is consistent with the configured five-minute inactivity timeout plus normal runtime/accounting latency.

Evidence artifacts:

```text
artifacts/measurements/admission-remote-container-instances.json
sha256: 828b9cf5d44ab2b43067ff3feef49a2c90e22739c6bda0dee57c2250d6f467be

artifacts/measurements/admission-remote-container-usage.json
sha256: 23a9f49711f841633cb6c576ff6df7fffa091e23d1a06d5cc55fea279e42e729
```

## Interpretation and remaining gaps

This slice closes the immediate backend oversubscription design flaw identified by representative corpus measurement: one full evaluation can use all four backend lanes, while previously two evaluations could demand eight lanes. It replaces that uncontrolled overlap with serialized evaluations, bounded inflight creation, durable platform queueing, typed admission rejection, idempotency replay before admission, and retention protection for queued work.

Important limitations remain:

- the global inflight cap is unit-tested but was not remote-load-tested across multiple tenants because doing so would consume more backend time without adding much semantic evidence;
- bounded evaluation-path saturation retry is unit-tested, but remote fault injection was not performed;
- the retention protection for active jobs is unit-tested and logically required for queued evaluations, but natural expiry deletion efficacy for genuinely expired artifacts remains open;
- local Workflow emulation cannot prove concurrency serialization;
- serialization intentionally trades full-corpus throughput for backend safety; interactive contention remains explicit typed `429` behavior rather than uncontrolled oversubscription. Queue-aware chunk scheduling and warm-cache access optimization remain separate lanes;
- no production frequency/cost thresholds, tenant metering, or LT-D42 circuit-breaker policy is set by this slice;
- production remains unapproved and untouched.
