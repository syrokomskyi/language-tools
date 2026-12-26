# Interactive `/v1/check` metering evidence — 2026-12-26

This document records implementation and isolated-dev evidence for measurement-only interactive `/v1/check` metering. It closes the missing **metering machinery** slice; it does not select production frequency, cost-budget, abuse, or rate-limit thresholds.

## Decision boundary

The implemented slice is deliberately measurement-only:

- no new numeric interactive `429` frequency or cost caps are introduced;
- interactive backend saturation remains the pre-existing typed fail-fast `429 rate_limited` behavior;
- final production thresholds remain operator decisions and still require dp7/cross-corpus measurement;
- malformed, schema-invalid, over-static-cap, unauthenticated, or otherwise pre-validation rejected requests are not metered because no accepted work admission occurs;
- every accepted interactive check is metered exactly once per attempt, including unsupported-only success and post-admission failure; client retries are separate attempts because they can consume separate work.

The implementation branch commits are:

```text
f8af2bc feat: meter interactive checks
abc23e7 feat: disclose interactive metering controls
408e3e6 fix: lowercase interactive probe tenants
```

## Implemented metering contract

A new additive D1 migration, `0002_interactive_check_metering.sql`, creates `interactive_check_metering` and tenant/time indexes. Rows are keyed by random `chk_<uuid>` and carry:

- tenant scope and tenant namespace metadata;
- `admitted` / `succeeded` / `failed` lifecycle state and timestamps;
- `interactive-check-metering-1`, contract `v1`, and the exact capability revision;
- detail level;
- input segment/character counts and checked segment/character counts;
- on success: response bytes, finding count, backend request/character/time counters, cache hit/miss/disabled counters, and cache write/invalid-artifact/lookup failure counters;
- on failure: typed error code only.

Rows do **not** store checked text, documentId, segmentId, finding messages, matched text, input/result digests, client IP, user agent, or Access credentials. The remote probe included positive-control exact needle scanning for synthetic plaintext, segment ids, and document ids before concluding that the rows contained none of those needles.

Metering starts after typed schema/static-limit validation and coverage classification, before cache/backend work. If the initial metering write or migration check fails, the request fails closed as typed retryable `503 metering_unavailable` and no backend analysis is attempted. Successful response completion is also metered before returning; if completion cannot be written, the otherwise successful response is not silently returned unmetered and the request fails as typed retryable `503 metering_unavailable`. Failure after admission is recorded with the typed error code when the failure-completion write succeeds. If the Worker isolate crashes after admission, an `admitted` incomplete row can remain until retention cleanup; that is intentional conservative evidence rather than silent loss.

Rows are retained for at most 30 days plus the next scheduled cleanup run. Scheduled retention cleanup now deletes expired interactive metering rows alongside evaluation metadata. The retention window is hard-coded as the versioned `interactive-check-metering-1` baseline; there is no hidden production override.

`/v1/capabilities` additively discloses:

```json
{
  "interactiveMetering": {
    "revision": "interactive-check-metering-1",
    "enforcement": "measurement-only",
    "metadataRetentionDays": 30
  }
}
```

This disclosure does not expose tenant usage. It does not change analysis semantics, capability composition, cache keys, coverage truth, or the capability revision.

## Local validation

Validation was run in the session worktree before deployment:

```text
pnpm format:check   pass
pnpm build:check    pass
pnpm test           pass — 21 test files / 147 tests
pnpm cf:build       pass
pnpm deploy:dry-run pass
pnpm provision:dev  pass dry-run
```

Targeted behavior tests cover:

- migration bookkeeping and exact additive table presence;
- admitted/succeeded/failed lifecycle writes;
- tenant aggregate usage counters;
- retention deletion only before the cutoff;
- successful cache-miss/cache-hit metering counters;
- unsupported-only success with zero checked/backend/cache cost;
- backend failure conversion from admitted to failed with typed `backend_unavailable` error code and no success counters;
- fail-closed `503 metering_unavailable` before backend analysis when the metering store is unavailable.

## Isolated-dev migration and deployment

Controlled isolated-dev provisioning applied only the additive migration and deployed the session build:

```text
environment:       dev.language.warpgogol.com
migration applied: 0002_interactive_check_metering.sql
schema check:      pass
worker version:    5eca720a-e34f-4e39-803d-bfbb96c3ebfc
cron:              17 3 * * *
failure injection: empty
worker secrets:    reused; no rotation
```

D1 preservation verification passed:

```text
evaluations:                 54 before / 54 after
evaluation input artifacts:  14 before / 14 after
interactive metering rows:   no preexisting table / 0 after migration
remaining migrations:        none
```

Production resources, production data, Werkstatt, clients, npm publication, git remotes, and the legacy local LanguageTool container were not mutated.

## Mechanical isolated-dev probe

The canonical probe artifact is `artifacts/measurements/interactive-metering-20261226T095759Z-probe-fixed.json`. It passed **26/26 checks**. An earlier non-canonical harness run failed before sending any API request because the generated tenant namespace violated the lowercase opaque-id schema; that harness bug was fixed in `408e3e6`, and the failed artifact is retained only as process evidence.

The canonical probe verified:

- exact migration/column/index inventory;
- additive capabilities disclosure;
- three typed successful synthetic requests;
- total D1 metering row count increased exactly from 33 to 36;
- exactly three rows for the unique synthetic tenant;
- exact cold, warm, and unsupported-only counter shapes;
- version/revision fields on every row;
- zero cache write/invalid/lookup failures;
- positive-control privacy scan, then absence of plaintext/document/segment needles in metering rows;
- page-level D1 size facts and lower-bound row-width estimates.

Probe request samples:

| sample              | status | client duration | coverage  | results | findings |
| ------------------- | -----: | --------------: | --------- | ------: | -------: |
| cold mixed de/uk/ru |    200 |   23,112.943 ms | covered   |       3 |        1 |
| repeated warm mixed |    200 |      196.326 ms | covered   |       3 |        1 |
| unsupported-only uz |    200 |       88.414 ms | uncovered |       0 |        0 |

The cold sample intentionally started the standby backend. Its summed backend time was `38,935 ms` across three concurrent segment analyses; this sum can exceed client wall time and is not a wall-clock measurement.

Probe row facts:

| row class        | input chars | checked chars | backend requests | backend chars | cache hits | cache misses | response bytes | serialized column chars lower bound |
| ---------------- | ----------: | ------------: | ---------------: | ------------: | ---------: | -----------: | -------------: | ----------------------------------: |
| cold mixed       |         175 |           175 |                3 |           175 |          0 |            3 |          2,011 |                                 366 |
| warm mixed       |         175 |           175 |                0 |             0 |          3 |            0 |          1,989 |                                 360 |
| unsupported-only |          42 |             0 |                0 |             0 |          0 |            0 |            418 |                                 356 |

D1 page-level size observed through read-query metadata changed from `188,416` to `192,512` bytes (`+4,096` bytes) across exactly three new rows. This is page-level database metadata, not exact per-row storage. Serialized column widths are lower-bound character counts and exclude SQLite page/index overhead.

## Warm-cache latency comparison

The same measurement harness ran before and after deployment against the same warm-cache tenant and request body. Both measured runs had 30/30 successful measured requests and zero backend-reported milliseconds because hits were served from cache.

| measurement | worker version                         | backend mode after |        min |        p50 |        p95 |        max | successful req/s |
| ----------- | -------------------------------------- | ------------------ | ---------: | ---------: | ---------: | ---------: | ---------------: |
| pre-change  | `a08704f2-115e-41a3-bc11-3d44fbf8c5e9` | warm               |  74.465 ms |  89.901 ms | 152.924 ms | 199.353 ms |           10.087 |
| post-change | `5eca720a-e34f-4e39-803d-bfbb96c3ebfc` | standby            | 105.984 ms | 124.494 ms | 147.469 ms | 147.764 ms |            8.002 |

Arithmetic deltas are `+31.519 ms` min, `+34.593 ms` p50, `-5.455 ms` p95, and `-51.589 ms` max. These are small isolated-dev samples over a network path, not production percentile evidence. The pre-change run ended with backend mode `warm`, while the post-change run remained `standby` because all measured requests were cache hits; therefore the comparison is useful metering-overhead evidence but is not a perfectly controlled latency experiment.

The post-change aggregate rows for the warm measurement tenant were mechanically queried after the run:

```text
requests:             33 total (3 warmup + 30 measured)
succeeded/failed:     33 / 0
segments:             99
input chars:          4,191
checked chars:        4,191
backend requests:      0
backend chars:         0
cache hits:           99
cache misses:          0
cache write failures:  0
invalid artifacts:     0
lookup failures:       0
response bytes:     52,734
```

This confirms that warm-cache cost is metered as zero backend requests/chars while still recording request, input, cache-hit, and response-size usage.

## Semantic non-regression

Public golden conformance against the deployed isolated-dev build passed:

```text
15/15 pass
de: 5/5
uk: 5/5
ru: 5/5
```

This supports the intended invariant that metering did not alter analysis semantics. It is not new conformance evidence beyond the measured public corpus.

## Artifact digests

Credential artifacts are deliberately excluded from this public inventory. The following ignored evidence artifacts were captured in the session worktree with mode `0600`:

| artifact                                                                                 | sha256                                                             |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `artifacts/measurements/interactive-metering-20261226T095759Z-validation.log`            | `5def4e76ffec4c1936e58a02bc110167d35cc2b3d9904106135dcdb3560bedd0` |
| `artifacts/measurements/interactive-metering-20261226T095759Z-deployment-validation.log` | `4123040fa517537acfa18038d9c6356c018935ceb3329bedb2d79afe9b274542` |
| `artifacts/measurements/interactive-metering-20261226T095759Z-provision-apply.log`       | `d6deb99fddec5dc435474d58bb81c7496893510731a6fdcb8393596211b5f97b` |
| `artifacts/measurements/language-tools-measurement-2026-12-26T053324-958Z.json`          | `c2b7dbbd84fb3079c9c3e7d69d5d91ba7797c6209db3ead542f5ec0edb19e026` |
| `artifacts/measurements/language-tools-measurement-2026-12-26T100133-461Z.json`          | `0c3370ae815c830ce492e542b3177d3b560e24ff63c307a94b6fcd2bf70351e4` |
| `artifacts/measurements/interactive-metering-20261226T095759Z-baseline-rows.json`        | `7deb786cf84fc9cefed518ced91b3b830b9eb0a10bdb7e0d6576512399454f20` |
| `artifacts/measurements/interactive-metering-20261226T095759Z-probe.json`                | `6c7fa3d45d81326c0e4433f2d4d17cf76b9117031e8596a9118cade041b2b3ad` |
| `artifacts/measurements/interactive-metering-20261226T095759Z-probe-console.log`         | `0b27735da03fd0adf987d3d633f586d81c6fa1996464104c8402ff00f39304aa` |
| `artifacts/measurements/interactive-metering-20261226T095759Z-probe-fixed.json`          | `94b1520f3302ed1b7d19f0ee5fc902c0dc1d31a57e291e922c7090d32a094b5c` |
| `artifacts/measurements/interactive-metering-20261226T095759Z-probe-fixed-console.log`   | `993e130417caa16dee62c478dcf5d1b08863f4fd08dc0e10260874737800e522` |
| `artifacts/measurements/interactive-metering-20261226T095759Z-public-goldens.json`       | `44ffa4343c47d214721df64be9b3519d529c306e140821aa653a0699cbc860b2` |
| `artifacts/measurements/interactive-metering-20261226T095759Z-public-goldens.log`        | `572a2e302c971eded93276c90731df35844178ee79b7a37dddbcbf9570503a25` |

## Limitations and remaining operator decisions

1. This is measurement-only. No final production frequency, cost-budget, abuse, or burst/cadence threshold is selected.
2. The event-row design is exact and audit-friendly, but row count is time-bounded rather than request-count-bounded until explicit abuse controls exist. Retention bounds duration, not maximum writes within that duration.
3. Failed post-admission requests record input/admission counts and typed error code, but not partial backend/cache work performed before a batch-level failure; those cost counters are therefore conservative lower bounds for failures.
4. Requests rejected before accepted-work admission are intentionally unmetered. A future abuse policy may need a separate pre-validation/network-level counter outside this zero-retention sync path.
5. Metering write availability is intentionally fail-closed. The latency/availability tradeoff of that choice must be considered when final production thresholds and observability posture are approved.
6. The latency comparison is a small isolated-dev warm-cache sample with network variance and imperfect backend-mode control; it must not be quoted as a production percentile.
7. Retention deletion is unit-tested and implemented in scheduled cleanup, but this lane did not accelerate cron or wait for a natural 30-day expiry cycle.
8. dp7/cross-corpus interactive/asynchronous measurement is still required before numeric contract limits are chosen.
9. Final production observability privacy/access/retention posture, tenant onboarding, npm publication, Werkstatt adapter implementation, and consumer cutover remain operator-gated.
