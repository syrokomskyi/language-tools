# Evaluation chunk scheduling evidence — 2026-12-25

## Scope and boundary

This document records the isolated-development evidence for deterministic cost-balanced evaluation chunk scheduling. The work addresses the measured fixed-wave tail/idle-capacity problem in the representative full-corpus cold evaluation without changing public analysis semantics, cache identity, tenant isolation, durability, retry policy, or production resources.

Production `language.warpgogol.com`, production DNS/Worker/Container/D1/R2 state, Werkstatt, client mutation, npm publication, and the legacy local LanguageTool container were not touched. All runtime evidence is isolated dev at `https://dev.language.warpgogol.com`.

## Implementation under test

The Workflow keeps the public/internal chunking contract unchanged: at most 128 segments or 64,000 characters per internal chunk, one durable step per chunk, stable `analyze-input-chunk-000001`-style step names, and the existing retry/timeout policy.

The execution order is now deterministic lane scheduling rather than fixed input-order pairs:

- algorithm id `greedy-char-lpt-v1`;
- chunks are sorted by descending `charCount`, then descending `segmentCount`, then ascending chunk index;
- each chunk is assigned greedily to the lane with the lowest accumulated estimated characters;
- at most two lanes are created, and never more lanes than chunks;
- every lane executes its assigned chunk steps sequentially;
- outcomes are flattened and sorted by input chunk index before aggregation, so ordering is canonical regardless of completion order;
- scheduling metadata in the Workflow output is limited to algorithm, lane indexes, counts, estimated characters, and chunk indexes;
- malformed scheduling metadata fails closed before any chunk step is started.

The design deliberately does not use dynamic `Promise.race` scheduling or dynamically invented step names. Cloudflare Workflows replay requires deterministic step construction and stable names; fixed deterministic lanes preserve per-chunk durability while removing the fixed-pair barrier.

## Validation before remote measurement

Targeted scheduler tests: `packages/worker/test/evaluation-schedule.test.ts`, 6 tests passing. They cover deterministic balancing, equal-cost ordering, segment-count tie-breaking, input immutability/exactly-once assignment, lane-count bounds, invalid parallelism, duplicate indexes, and invalid count metadata.
Final pre-measurement session gates:

```text
pnpm format:check   pass
pnpm build:check    pass
pnpm test           pass — 15 files / 97 tests
pnpm cf:build       pass
pnpm deploy:dry-run pass
pnpm provision:dev  pass in dry-run planning mode
```

The container/image build completed from cache; no backend image or capability revision changed.
The deployment dry-run was non-mutating. The real isolated-dev deployment was executed only through the normal provisioning/development-mode path, not through a raw production-named deploy.

Isolated-dev deployment used the normal provisioning path with migrations apply-before-deploy. The final measured Worker version was:

```text
29cd5e72-4790-483a-ba57-82291c7c6207
```

The deployment reused the existing isolated-dev encryption/cache secrets; no encryption namespace rotation occurred in this lane. Normal configuration remained unchanged: failure injection empty, retention overrides empty, cron `17 3 * * *`.

## Small-shape runtime proof

A deliberately small/skewed four-document input was measured first only to prove runtime ordering and lane behavior, not to estimate full-corpus performance.

```text
evaluationId: eval_6362c615-10dd-48c2-bc16-b739eae4c821
artifactId:   inb_33757ca6-ece6-4b84-93f0-2b395cae99a8
status:       succeeded
createdAt:    2026-12-25T08:30:59.247Z
completedAt:  2026-12-25T08:31:48.537Z
input:        4 documents / 512 segments / 66,816 chars
cache:        448 hits / 64 misses
scheduling:   greedy-char-lpt-v1, valid metadata
parallelism:  max observed 2
```

The synthetic shape had four chunks with generation targets `[24, 300, 150, 48]` segments. Cache misses were exactly the 64 first-unique analyzed keys. Ephemeral input/chunk-result cleanup and final evidence-object existence were verified.

The decisive ordering evidence was:

```text
chunks 1 and 2 both started: 2026-12-25T08:31:02.965Z
chunk 2 ended:               2026-12-25T08:31:26.921Z
chunk 3 started:             2026-12-25T08:31:26.928Z
chunk 1 ended:               2026-12-25T08:31:27.813Z
chunk 0 started later:       2026-12-25T08:31:36.653Z
```

Thus lane order was `[1]` versus `[2, 3, 0]`, not input order or fixed pairs.

This proves that the next chunk in a lane started as soon as that lane became free instead of waiting for the unrelated chunk in the old fixed pair. The smoke shape was intentionally small and imbalanced, so its slot-utilization number is not a full-corpus performance claim.

## Full-corpus measurement setup

The full-corpus input is the representative `warpgogol-r000083` corpus with only the tenant namespace changed to a fresh measurement namespace:

```text
tenant namespace:       lt-schedule-cold-20261225t083105z
source corpus sha256:   ea728b8b031de4e807745fbe13ff4d3972ca4679ad73079c1f17cef7dad8efb4
transformed input:      corpus/policy/baseline/editorial unchanged; tenantNamespace and measurement bundleRevision changed
documents:              113
segments:               28,340
compact bundle chars:   846,789 total input characters
create artifact:        artifacts/measurements/schedule-cold-create-20261225t083105z.json
create artifact sha256: f7d746f526708faeb2d864ae13a4bd8f9477f56ca93a81f3a92e6e3837893da6
```

The compact artifact upload reported 113 documents, 28,340 segments, and 846,789 input characters. The analyzed character subset remains the smaller backend-analyzed `de`/`uk` volume used by the baseline cache model.

Because the tenant namespace is new, the cache is cold. Because corpus/policy/baseline/editorial content is unchanged, chunking and semantic evidence remain directly comparable with the archived fixed-wave baseline; only tenant identity and measurement provenance revision differ.

The run used artifact/reference transport. This also makes it the first remote full-corpus artifact-mode evaluation, closing the artifact-transport evidence gap left by the earlier one-segment remote smoke.

Pre-measurement state was genuinely cold:

```text
premeasurement artifact: artifacts/measurements/schedule-cold-premeasurement-20261225t0845z.json
active evaluations:                 0
active container instances:         0
live container usage:               0 vCPU / 0 MiB memory / 0 MB disk
prior smoke instance state:         stopped at 2026-12-25T08:43:02.106Z
evaluation rows before the run:     29 succeeded / 4 failed historical rows
input-artifact rows before the run: 5 historical rows
```

## Artifact-transport and create acceptance

```text
artifact id:                 inb_444d3119-0803-4ecb-99d7-f127c5886905
canonical bundle digest:     sha256:c5a2c71e7ea465827509c5c1593cbaec79e35919127c214e981645f442b5624a
compact artifact request:    4,833,457 bytes
artifact upload acceptance:  2026-12-25T08:45:18.013Z → 2026-12-25T08:45:20.681Z (2.708s)
evaluation create body:      404 bytes
evaluation create acceptance: 2026-12-25T08:45:20.682Z → 2026-12-25T08:45:21.306Z (0.624s)
evaluation id:               eval_8118e264-e66c-4eaf-bf59-4ff8c7c0fa3d
```

By contrast, the archived inline full-corpus create required about 21.5–21.8 seconds of synchronous encrypted fan-out before workflow execution.

The create acceptance path therefore remained compact even for the 4.83 MiB compact input bundle; encrypted per-chunk fan-out occurred asynchronously in workflow preparation.

## Workflow preparation and lane order

Workflow preparation materialized and encrypted the full corpus asynchronously:

```text
mark-evaluation-running:     2026-12-25T08:45:22.599Z → 2026-12-25T08:45:22.658Z
prepare-evaluation-input:    2026-12-25T08:45:22.670Z → 2026-12-25T08:45:43.576Z (20.906s)
delete-sealed-input-bundle:  2026-12-25T08:45:43.589Z → 2026-12-25T08:45:44.022Z
first chunk steps started:   2026-12-25T08:45:44.033Z
```

The one-shot sealed artifact was deleted immediately after successful asynchronous fan-out, before chunk analysis began.

The first two chunk steps were chunks `21` and `125`, started at the same millisecond. This matches the static lane assignment and confirms that the largest estimated-cost chunks started first rather than input-order chunks 0 and 1.

## Measured full-corpus execution

```text
evaluationId:       eval_8118e264-e66c-4eaf-bf59-4ff8c7c0fa3d
status:             succeeded
createdAt:          2026-12-25T08:45:20.838Z
completedAt:        2026-12-25T09:33:32.362Z
server elapsed:     2,891.524s
runner elapsed:     2,903.123s from artifact-upload start through observed success
workflow version:   42711ea8-cd5e-40d4-affe-eaa8f38b599c
workflow queued:    2026-12-25T08:45:21.240Z
workflow start/end: 2026-12-25T08:45:22.556Z → 2026-12-25T09:33:32.394Z
workflow steps:     228 total; 222 chunk steps plus 6 lifecycle steps
chunk attempts:     222 first-attempt successes; no retry occurred in the full-corpus run
coverage facts:     28,340
coverage violations: 0
findings:           3,163
suppressed:         0
new/stale baseline: 3,163 / 0
cache:              20,403 hits / 7,678 misses / 0 write failures / 0 invalid artifacts / 0 lookup failures
```

All 222 chunk steps completed. Aggregation took 6.866s and ephemeral input/chunk-result deletion took 15.230s; both are included in server elapsed time but not in chunk-execution span.

Chunk-step interval analysis:

| metric                                  |                                    measured value |
| --------------------------------------- | ------------------------------------------------: |
| first chunk start                       |                        `2026-12-25T08:45:44.033Z` |
| last chunk end                          |                        `2026-12-25T09:33:10.218Z` |
| chunk execution span                    |                                      `2,846.185s` |
| occupied lane wall-time (`workSeconds`) |                                      `5,672.635s` |
| two-lane capacity in span               |                                      `5,692.370s` |
| lane-slot utilization                   |                                        `99.6533%` |
| fully busy time                         |                                      `2,826.572s` |
| fully busy share of span                |                                        `99.3109%` |
| max observed chunk-step parallelism     |                                               `2` |
| duration min / p50 / mean / p95 / max   | `0.779s / 17.353s / 25.552s / 73.771s / 108.688s` |

Lane analysis:

| lane | chunks | segments | estimated chars | occupied wall-time | first start     | last end        | overlaps / order violations |
| ---- | -----: | -------: | --------------: | -----------------: | --------------- | --------------- | --------------------------: |
| 0    |    111 |   14,208 |         423,457 |         2,845.053s | `08:45:44.033Z` | `09:33:10.218Z` |                       0 / 0 |
| 1    |    111 |   14,132 |         423,332 |         2,827.582s | `08:45:44.033Z` | `09:32:52.802Z` |                       0 / 0 |

The actual occupied lane-time difference was only 17.471s across a 47.4-minute execution span. Direct workflow-output scheduling metadata was present and valid.

## Comparison with the archived fixed-wave baseline

The archived baseline is evaluation `eval_18e692ed-235e-4fc0-a670-fa260291a419`, the same corpus in the older fixed-pair implementation.

| metric                                      | fixed-wave baseline | lane-scheduled measured |                          delta |
| ------------------------------------------- | ------------------: | ----------------------: | -----------------------------: |
| chunk execution span                        |          3,369.821s |              2,846.185s |       **−523.636s / −15.539%** |
| lane-slot utilization                       |            82.2417% |                99.6533% | **+17.4116 percentage points** |
| fully busy share of span                    |            64.5418% |                99.3109% | **+34.7691 percentage points** |
| server created→completed                    |          3,392.092s |              2,891.524s |       **−500.568s / −14.757%** |
| client measurement start→observed success   |          3,422.939s |              2,903.123s |       **−519.816s / −15.186%** |
| cache misses                                |               7,892 |                   7,678 |             **−214 / −2.712%** |
| miss overhead above 7,671 first-unique keys |                +221 |                      +7 |            **−214 / −96.832%** |
| cache hits                                  |              20,189 |                  20,403 |                           +214 |

Static archived-duration replay had predicted a 17.631% span reduction for the LPT assignment. The measured reduction was 15.539%. The small difference is expected ordering-dependent reality (JVM/backend warm-up, cache timing, CPU contention, and queueing), not a contradiction of the deterministic ordering proof.

The static replay also explains why this simple algorithm was chosen: input-order greedy-char balancing predicted a 2,830.875s makespan, greedy char-LPT 2,775.682s, and a non-implementable perfect-duration oracle 2,771.437s. Thus greedy char-LPT captured nearly all of the oracle replay improvement without requiring future duration knowledge.

Aggregate `workSeconds` increased slightly from 5,542.799s to 5,672.635s. This means measured chunk wall durations were somewhat longer in the lane-ordered run. It is occupied lane wall-time, not consumed CPU time: wall duration includes ordering-dependent JVM/backend warm-up, cache timing, queueing, and CPU contention. Container CPU telemetry below is the authoritative CPU comparison.

The measured delta is the authoritative result. The static replay prediction was only a pre-measurement estimate because cache timing and backend duration can change when chunk order changes.

One deliberate measurement confound is documented rather than hidden: the lane run is also the first full-corpus artifact-transport run, while the archived baseline used inline create transport. Chunk-span, lane-ordering, utilization, retry-shape, cache-overlap, and semantic-equality evidence isolate the scheduler. End-to-end user latency and account-level cost include both scheduling and artifact transport. This makes the cost comparison conservative for scheduling rather than inflated: artifact transport adds the sealed-bundle lifecycle, one workflow step, D1 artifact bookkeeping, and plausibly contributes to the additional Worker CPU, while the measured total still decreased.

## Cache behavior and overlap model

```text
execution-independent distinct first-use keys: 7,671
measured cache misses:                         7,678
measured miss overhead:                        7
measured cache hits:                           20,403
write/lookup/invalid artifact failures:        0 / 0 / 0
cache objects after completion:                7,671 objects / 7,880,029 bytes
```

The execution-order chunk-overlap model counted 19 potentially duplicate first-use keys (`7,690` expected misses), while the actual overhead was only 7. The model does not know intra-chunk key timing, so the small positive difference is expected and conservative.

The archived fixed-wave baseline had 7,892 misses: 221 duplicate first-use overhead above the same 7,671-key lower bound. Lane scheduling reduced that duplicate first-use overhead by 96.832%. R2 conditional-write telemetry below independently shows `PutObject/userError` collisions falling from 337 to 27.

The lane schedule intentionally keeps backend slots fuller. That is a utilization improvement, not an admission-policy change: one evaluation may still saturate the backend, interactive saturation remains typed/fail-fast, and cross-evaluation frequency/cost/circuit-breaker policy remains open.

## Semantic evidence equality

The evidence comparator schema was refined during analysis because the first naive comparison failed closed. The reason was intentional input design, not semantic drift: finding fingerprints cryptographically include `tenantScope`, and the cold-cache measurement deliberately used a fresh tenant namespace. Raw cross-tenant fingerprints therefore cannot be byte-equal by construction.

The final comparison artifact uses a stronger explicit normalization:

1. compare every tenant-independent finding field as an exact ordered sequence;
2. build a one-to-one translation from left to right tenant-bound fingerprints using that exactly aligned sequence;
3. require the translation to be consistent and conflict-free;
4. translate baseline-diff fingerprint arrays into the right tenant namespace and compare them as exact ordered arrays;
5. compare coverage, semantic diff, errors, and verdict exactly.

Result:

```text
comparison schema:                         language-tools/evaluation-evidence-comparison@2
semanticEquality:                          true
exactTenantBoundSemanticEquality:          false — expected by fresh-tenant design
stable input corpus/policy/baseline digests: equal
stable backend/capability/schema provenance: equal
detail level:                              equal
findings:                                  3,163 / 3,163
tenant-independent finding sequence:       exact equal
tenant-independent finding sha256:         sha256:9e1a7fd67d3c3275b13d06ef7d04ffe15b1d3dc5a3419d5b0c3fa3f35a97c4ce
fingerprint translation:                   3,163 aligned pairs, 3,163 unique left, 3,163 unique right, 0 conflicts
translated baselineDiff new/matched/stale: exact ordered equality
translated baselineDiff sha256:            sha256:79b4ee37a2caf9476072c55d7c949b961facd4e1a4e6da1d60bfe98f591f0ccb
coverage facts/violations:                 exact equality
semanticDiff/errors/verdict:               exact equality
```

Thus the lane reorder did not reorder, drop, duplicate, or alter tenant-independent semantic findings. The initial failing comparison artifact is retained as evidence of the comparator iteration rather than being hidden.

Tenant-normalized exact equality here is strong scheduling-correctness evidence: reordering execution did not reorder, drop, duplicate, or alter semantic findings/coverage/diffs.

## Artifact lifecycle and tenant cache objects

Captured after workflow completion at `2026-12-25T09:35:04.364Z`:

```text
managed input artifact row:       consumed by eval_8118e264-e66c-4eaf-bf59-4ff8c7c0fa3d
managed input artifact deleted:   2026-12-25T08:45:43.992Z
managed input artifact objects:   0 remaining
ephemeral evaluation input objects: 0 remaining / 0 bytes
ephemeral chunk-result objects:     0 remaining / 0 bytes
final evidence object:              exists
final evidence bytes:               4,116,739
final evidence uploaded:            2026-12-25T09:33:16.807Z
final evidence sha256:              f46178ad3e711e549688209d7bdd84575f8a78ed9d2fef9daf70ef8c93ad28b8
schema:                             language-tools/evaluation-evidence@1
evidenceRef match:                  true
tenant cache objects:               7,671 objects / 7,880,029 bytes
```

This is both scheduling evidence and the first successful full-corpus remote artifact-transport lifecycle proof.

## Container utilization and scale-to-zero

Pre-measurement account/container state was zero, so the measured instance is attributable to this run:

```text
container instance:  27463dbd242b8f4fe468944c5adbf973ccf4f000b4dc8a89445435f59dc32a3c
started:             2026-12-25T08:45:52.637Z
last chunk end:      2026-12-25T09:33:10.218Z
stopped:             2026-12-25T09:40:40.943Z
post-chunk idle tail: 450.725s (7.512 minutes)
```

Exact SQL workload-container comparison using `events.containerMetrics`:

| metric, allocation window              | fixed-wave baseline replay | lane-scheduled measured |                    delta |
| -------------------------------------- | -------------------------: | ----------------------: | -----------------------: |
| workload CPU                           |                 6,050.265s |              6,058.050s |                  +0.129% |
| capacity-weighted CPU utilization      |                    39.702% |                 46.891% | +7.189 percentage points |
| allocated memory                       |               6.3497 GiB-h |           5.38307 GiB-h |             **−15.223%** |
| allocated disk                         |               12.6994 GB-h |           10.76614 GB-h |             **−15.223%** |
| marginal workload-container arithmetic |               0.1813526276 |            0.1723216977 |              **−4.980%** |

For the active chunk-execution window specifically, weighted CPU utilization rose from 44.984% to 53.490%, allocated memory fell from 5.5997 GiB-h to 4.71644 GiB-h (**−15.773%**), and workload CPU was almost unchanged (`6,045.550s` baseline replay versus `6,054.810s` lane, +0.153%). This is exactly the intended signature: the same useful CPU work compressed into substantially less allocated awake time.

GraphQL billing-oriented allocation telemetry (`containersUsageAdaptiveGroups`, which includes microVM/sandbox CPU overhead) gives:

| metric                        | fixed-wave baseline | lane-scheduled measured |        delta |
| ----------------------------- | ------------------: | ----------------------: | -----------: |
| billing CPU                   |          6,105.990s |              6,112.820s |      +0.112% |
| workload CPU metrics          |          6,050.186s |              6,058.161s |      +0.132% |
| microVM/sandbox CPU overhead  |             55.804s |                 54.659s |      −1.145s |
| allocated memory              |      6.281063 GiB-h |          5.477865 GiB-h | **−12.787%** |
| allocated disk                |      12.562127 GB-h |          10.955730 GB-h | **−12.787%** |
| container marginal arithmetic |       $0.1818150259 |           $0.1743180290 |  **−4.123%** |

The small SQL/GraphQL memory-ratio difference comes from minute/adaptive telemetry semantics; the evidence keeps the two sources separate rather than mixing them.

Container metrics are workload CPU/allocated-memory evidence from `events.containerMetrics`; they are not an invoice and do not include microVM/sandbox CPU overhead unavailable in that SQL dataset. CPU is active-use metered, while memory/disk are provisioned while awake. Therefore scheduling primarily compresses awake time and idle capacity; it does not by itself remove the CPU cost of useful backend analysis.

## Account-level usage-cost comparison

The usage-cost comparison uses the archived baseline marginal arithmetic and the new lane artifact generated by the calculator from explicit GraphQL telemetry, both under the same documented marginal-rate model. These are arithmetic results, not invoices.

| component                          | fixed-wave baseline | lane-scheduled measured |                        delta |
| ---------------------------------- | ------------------: | ----------------------: | ---------------------------: |
| container                          |       $0.1818150259 |           $0.1743180290 |                  **−4.123%** |
| R2 operations                      |       $0.0460326600 |           $0.0433503000 |                  **−5.827%** |
| Durable Object                     |       $0.0068090856 |           $0.0059294946 |                 **−12.918%** |
| Worker                             |       $0.0004149176 |           $0.0005414328 |           **+$0.0001265151** |
| D1                                 |       $0.0000065920 |           $0.0000155940 |           **+$0.0000090020** |
| total without workflow storage     |       $0.2350782812 |           $0.2241548503 |                  **−4.647%** |
| total including workflow step rate |   **$0.2368942812** |       **$0.2259788503** | **−$0.0109154308 / −4.608%** |

Important operational detail: Worker cost increased in absolute terms. Worker CPU rose from 15,630.881ms to 22,511.638ms, mostly in the Workflow RPC event (`14,091.206ms` to `20,659.849ms`), while fetch requests fell from 339 to 303 because the shorter run needed fewer polls. The increase is consistent with artifact transport/asynchronous preparation and changed orchestration shape; it is included in the net result rather than hidden. It is small relative to container and R2 savings.

Durable Object evidence is especially direct:

```text
backend invocation requests: 7,678 — exactly the measured cache-miss count
baseline requests:             7,893 — one more than its measured 7,892 cache-miss count
duration:                      450.010851456 GB-s → 382.223570048 GB-s (−15.063%)
errors/rows read/rows written: 0 / 0 / 0
```

R2 operation telemetry:

| operation/status      | fixed-wave baseline | lane-scheduled |
| --------------------- | ------------------: | -------------: |
| PutObject/success     |               8,316 |          8,130 |
| PutObject/userError   |                 337 |         **27** |
| ListObjects/success   |                  26 |             14 |
| GetObject/success     |              11,755 |         10,626 |
| GetObject/userError   |               7,626 |          7,654 |
| DeleteObjects/success |                   2 |              1 |
| Class A total         |               8,679 |          8,171 |
| Class B total         |              19,381 |         17,280 |

The large conditional `PutObject/userError` reduction independently supports the cache-race improvement. `GetObject/userError` is not one-for-one with cache misses because timing, retries, and conditional operations do not reconcile exactly with binding-level counters; product counters remain authoritative for correctness and GraphQL operations are conservative cost telemetry.

Retained object storage is effectively unchanged because both runs wrote one object per distinct first-use key:

```text
cache objects:       7,671 / 7,880,029 bytes in both runs
final evidence:      4,116,728 bytes baseline; 4,116,739 bytes lane
one-year arithmetic: about $0.002159 per evaluation at the documented legacy Standard rate
```

The workflow step count increased from 227 to 228 because artifact transport adds the managed sealed-input lifecycle step; the marginal step-rate difference is only $0.000008 and is already included.

Telemetry-method asymmetry is bounded explicitly. The archived baseline service window included small observer traffic and one daily cron invocation, while post-completion evidence-collection operations after `09:34:00Z` are excluded from the primary lane service window. A sensitivity query through `09:40:00Z` found only +12 successful `ListObjects`, +8 successful `GetObject`, and +1 D1 read query relative to the primary lane window. Conservatively attributing all of them to the lane run adds only `$0.00005688` marginal R2 arithmetic and does not affect the direction or material size of the cost conclusion.

## Chained-lane retry proof

Because the full-corpus run had zero retries, a separate small controlled proof validated the specific replay shape introduced by chained lanes. The proof temporarily activated the already governed non-production-only `ltfi-v1` failure-injection control in isolated dev, used a self-expiring saturation marker in synthetic plaintext, and then restored the empty binding immediately after success.

```text
proof evaluation:       eval_4b045136-3eb4-4590-8653-f6f3024564ef
input:                  4 chunks / 512 synthetic segments
activation version:     57e34805-7676-4956-b860-23e4eda45ee9
restore version:        b05ae9d1-54a9-44e4-a95b-294509e66c1c
restored binding:       LANGUAGE_TOOLS_DEV_FAILURE_INJECTION ("")
final status:           succeeded
workflow:               complete / success
lanes:                  lane 0 [0, 3]; lane 1 [1, 2]
```

Exact retry behavior:

```text
chunk 0 attempt 1: 09:47:08.189Z → 09:49:43.904Z
                   failed as ServiceError:rate_limited:retryable
chunk 1 completed: 09:48:38.372Z while chunk 0 was still retrying
chunk 2 started:   09:48:38.382Z — the other lane advanced independently
chunk 0 retry:     09:49:53.904Z → 09:50:01.660Z, success
chunk 3 started:   09:50:01.666Z — 6ms after the retried chunk succeeded
lane overlaps:     0
lane order errors: 0
```

The successful retry of chunk 0 had 127 cache hits and only 1 cache miss. Thus retried work reused all segments already completed in the failed first attempt and reanalyzed only the injected segment. The long first-attempt duration is explained by the existing intra-chunk `mapWithConcurrency`/`Promise.allSettled` behavior: the sibling in-chunk worker finishes its assigned items before the chunk step can reject. That is not a lane-scheduling replay defect, but it is useful evidence for the separate cache-access/failure-cost optimization lane.

The synthetic plaintext and marker remain only in the local mode-0600 create artifact; the proof artifact stores digests/counts. This small proof validates deterministic chained-lane retry behavior, not full-corpus performance. Broader privacy scanning was already completed in the failure-injection lane and was not repeated here.

## Final validation after evidence-harness corrections

After the last analyzer corrections and the final evidence document was formatted, the complete session gate set passed again:

```text
pnpm format:check   pass
pnpm build:check    pass
pnpm test           pass — 15 files / 97 tests
pnpm cf:build       pass
pnpm deploy:dry-run pass
pnpm provision:dev  pass in dry-run planning mode
validation log:     artifacts/measurements/schedule-final-gates-20261225t0959z.log
```

## Measurement-method notes

- Active container utilization and allocation-window cost are deliberately separated. Active utilization excludes the configured post-completion idle scale-down window; allocation cost includes it because memory/disk remain allocated until the instance stops.
- Weighted container CPU utilization is `workloadCpuSec / sum(wallTimeSeconds * vcpus)`. It is not expected to equal lane-slot utilization: lane slots measure orchestration occupancy, while the backend itself may not saturate all four vCPUs even when both lanes are occupied.
- Cloudflare GraphQL `containersUsageAdaptiveGroups` CPU is billing telemetry and includes microVM/sandbox CPU overhead; `containersMetricsAdaptiveGroups` and `events.containerMetrics` CPU are workload CPU. The evidence keeps both rather than silently mixing them.
- Workflow final-output scheduling metadata is validated directly when the control-plane API returns it. If the API omits/truncates that field, the analysis artifact independently recomputes the deterministic assignment from exact chunk counts and labels that source explicitly; recomputation is not represented as proof that the final output field itself was retrievable.

## Interpretation

The measured result is a real scheduling win, with a precise rather than inflated interpretation:

1. **Orchestration idleness is essentially removed.** Lane-slot utilization rose from 82.2417% to 99.6533%, and fully busy share rose from 64.5418% to 99.3109%. Zero lane overlaps and zero order violations were observed.
2. **End-to-end cold latency improved materially.** Chunk execution span fell by 15.539%; server created-to-completed time fell by 14.757%; client artifact-upload-to-observed-success time fell by 15.186%.
3. **Useful backend CPU work did not materially change.** SQL workload CPU moved only +0.129%, and GraphQL billing CPU moved only +0.112%. This is expected because both runs analyze the same corpus.
4. **Infrastructure cost improved modestly, not by the latency percentage.** Total marginal arithmetic fell 4.608%. The savings come primarily from allocated awake-time memory/disk, Durable Object duration, and fewer R2 cache-race operations. CPU dominates cost but is mostly useful work and therefore does not disappear.
5. **Cache first-use races nearly disappeared.** Duplicate first-use miss overhead fell from 221 to 7; conditional `PutObject/userError` collisions fell from 337 to 27.
6. **Semantic behavior is preserved.** Under explicit tenant normalization, findings, baseline diff, coverage, errors, and verdict are exactly equal; fingerprint translation is consistent one-to-one with zero conflicts.
7. **Artifact transport is now full-corpus proven.** The 4.83 MiB compact input was accepted through a 404-byte evaluation create after artifact upload, the managed artifact was consumed/deleted exactly once, ephemeral objects were absent, and final evidence existed with a matching digest.
8. **The design does not solve admission/cost policy.** One evaluation can still deliberately use both backend lanes. Interactive/request admission, cross-evaluation frequency, tenant metering, and LT-D42 circuit-breaker policy remain separate production blockers.

This evidence closes the queue-aware chunk-scheduling blocker at isolated-dev measurement scope. It does not close cache-access optimization, production frequency/cost thresholds, tenant metering, circuit-breaker policy, broader observability privacy/access/retention decisions, conformance, Werkstatt migration, or production cutover.

## Evidence artifacts

All artifacts are local ignored measurement artifacts with mode `0600`; hashes below are SHA-256. Artifacts contain counts, hashes, metadata, workflow/cache evidence, or encrypted-object references as documented. The create artifact necessarily contains the local plaintext measurement corpus and remains local-only.

Paths in the table are the original session-relative measurement paths. After Forge session teardown, the byte-identical preserved copies live under `artifacts/session-archives/auto-session-261225-01-queue-aware-scheduling/` in the primary checkout (for example, `artifacts/measurements/x` is preserved as `artifacts/session-archives/auto-session-261225-01-queue-aware-scheduling/artifacts/measurements/x`). The hashes apply to those preserved file bytes.

| artifact                                                                                         | sha256                                                             |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `artifacts/measurements/schedule-baseline-container-active-usage-replay-20261225t0845z.json`     | `3954aaaba1c678c92a58563a4310a96ae90ab680633982be8f035791eaca6840` |
| `artifacts/measurements/schedule-baseline-container-allocation-usage-replay-20261225t0845z.json` | `1f0d806b5479c5206f1fb9e0dda9df2716ac3ce817d09363fee6254b27154885` |
| `artifacts/measurements/schedule-cold-cache-prefix-20261225t083105z.txt`                         | `f6359ff5278c2f01c774a80f4749d5d47357bb1b19812204ba8caa25a066bffc` |
| `artifacts/measurements/schedule-cold-collect-cost-20261225t0845z.sh`                            | `be08095b89a50fbef6714a62b1786369091fdc9cc695710595283fd3abcade47` |
| `artifacts/measurements/schedule-cold-collect-final-20261225t0845z.sh`                           | `b4bbc9bedc2769e140a738c8699c76d65acdc49d52b24d728cffb29da904f0d6` |
| `artifacts/measurements/schedule-cold-container-active-usage-20261225t0845z.json`                | `0dca35af5e1534ed6031fae30f63cbaedc8fd419f0d586ed05006f4be09c62ef` |
| `artifacts/measurements/schedule-cold-container-allocation-usage-20261225t0845z.json`            | `afe98f445358ee69774d1faebda4ecc03602d075ffe9a12e1a6bbd35ef6442b4` |
| `artifacts/measurements/schedule-cold-container-scale-zero-20261225t0845z.json`                  | `3b29067586526588a59b86fe7dc402cb8f1961f85272e1f6da4360275e059c57` |
| `artifacts/measurements/schedule-cold-create-20261225t083105z.json`                              | `f7d746f526708faeb2d864ae13a4bd8f9477f56ca93a81f3a92e6e3837893da6` |
| `artifacts/measurements/schedule-cold-evidence-comparison-20261225t0845z.json`                   | `09b0877ea500ef72f1106ed418cda5203856606aac30100021d1cd49927a8632` |
| `artifacts/measurements/schedule-cold-evidence-comparison-initial-20261225t0845z.json`           | `54e8145f8846db873f9ab0120a04d6ec23d7342ab66738398e7ae3418cde3a5c` |
| `artifacts/measurements/schedule-cold-input-transform-20261225t083105z.json`                     | `d9b1133c7a6114e0c7351712071d39b909ebca6e7cb73771a61e2b9f779bb80f` |
| `artifacts/measurements/schedule-cold-premeasurement-20261225t0845z.json`                        | `9a74c80228828f27c6fe23638e94ebffdc83fd74f040860e0ab93f2411a6ea32` |
| `artifacts/measurements/schedule-cold-run-20261225t0845z.err`                                    | `1221f11cebe7217fd540f10136b70eea12b6340fcbd30a4dd20e739101642ec1` |
| `artifacts/measurements/schedule-cold-run-20261225t0845z.json`                                   | `3fb891e8145410cdef8dd0658cb4cd88b33d3cd165640d301735df4f88bfed86` |
| `artifacts/measurements/schedule-cold-run-20261225t0845z.log`                                    | `7e713470a9863b6567585ce50964c8e495b4cb94dd72724dcf85acb3f9c78274` |
| `artifacts/measurements/schedule-cold-service-window-sensitivity-20261225t0845z.json`            | `7b5b94e2ab14d77175a8e3fa70b5b9aef800c4e014431969da129dd00205f104` |
| `artifacts/measurements/schedule-cold-static-cache-overlap-20261225t083105z.json`                | `4b9e704c09c173a3f7ddeb1231999a0313db88f8196ce778f7b647c108ca2bbc` |
| `artifacts/measurements/schedule-cold-usage-cost-20261225t0845z.json`                            | `be748ba782f073d51041433c706bc94c836fee2e38bb7abdf6c34f676ab45d00` |
| `artifacts/measurements/schedule-cold-usage-cost-comparison-20261225t0845z.json`                 | `f6759d778281d86505b1d09159f41b62a196567818000b9367d9fa30d11e7607` |
| `artifacts/measurements/schedule-cold-usage-telemetry-20261225t0845z.json`                       | `5eeaa6ea0000de677a63a3abdf6e348fe035d4e97bd1d6d285f899f29358c6b2` |
| `artifacts/measurements/schedule-cold-usage-windows-20261225t0845z.json`                         | `0939ac2dc0adece77c08f04ea93159e854bf16b459639d6d5f4c08783145f23a` |
| `artifacts/measurements/schedule-cold-workflow-20261225t0845z.json`                              | `81192eeed734853554929743d4c7512da43df3458e587e55ad098031146dfb6a` |
| `artifacts/measurements/schedule-cold-workflow-analysis-20261225t0845z.json`                     | `2b54e2503fb00efbd3fd3eba126c50e031695267431823a21dfca51f83837251` |
| `artifacts/measurements/schedule-final-gates-20261225t0959z.log`                                 | `8dfd44dccd8e4569b207c922bbac8bf81589e603211502204c10329225b4d742` |
| `artifacts/measurements/schedule-lane-retry-create-20261225t0845z.json`                          | `1c57372f7577772650c1848a7fbf943ac4c57c117789d7d148c6e6a231b718fe` |
| `artifacts/measurements/schedule-lane-retry-input-meta-20261225t0845z.json`                      | `7cb7bed54da9858baba706c513d640a4aa323091fa22f8a9227f1db22e378a6a` |
| `artifacts/measurements/schedule-lane-retry-proof-20261225t0845z.json`                           | `f1fc9a2326ca915ccc94b260f2edf68ef5d91fcbadcbbd6d39148eaa22fa892b` |
| `artifacts/measurements/schedule-lane-retry-provision-activate-20261225t0845z.log`               | `82c0b317b681b615881668a5f4bb30a5cf76987c08f6282719c01cc101350930` |
| `artifacts/measurements/schedule-lane-retry-provision-restore-20261225t0845z.log`                | `f36a4deace75c4c7dcfd47a45f37d402d9b79929f4e55ef10342e84523619e46` |
| `artifacts/measurements/schedule-lane-retry-run-20261225t0845z.err`                              | `7c32fec5071e81c259b04c431cd73760cb6997666a3315b2f16780e2f9944d61` |
| `artifacts/measurements/schedule-lane-retry-run-20261225t0845z.json`                             | `cf5c88adc77e33d5115f7ac275d32f3336d10dee02dde256bb497f007df1eb4d` |
| `artifacts/measurements/schedule-lane-retry-run-20261225t0845z.log`                              | `f254767409ffdb0b7b5c798dbddd070511c7dbce2d9c47b9b2e816df1670a616` |
| `artifacts/measurements/schedule-lane-retry-workflow-20261225t0845z.json`                        | `4c72e2f3f42ba8ef3f83ff443eae4771b312c43cf3e998a2c72afb2bc1530379` |
| `artifacts/measurements/schedule-lane-retry-workflow-analysis-20261225t0845z.json`               | `523490e4f5029d152097f9be4662c44a43cc3b41677f97a6593f26b1b82991e1` |
| `artifacts/measurements/schedule-smoke-create-20261225t083055z.json`                             | `ac4124dacce665b4b8f32370e55f0f90028567d330462e321b468198daac8a59` |
| `artifacts/measurements/schedule-smoke-run-20261225t083055z.err`                                 | `5096100e88815d44cf655a9d4d7d79c5866721aad4738efc5d7db47f3f76d60f` |
| `artifacts/measurements/schedule-smoke-run-20261225t083055z.json`                                | `87a0f2e3bfed2fe1a8318e9d9a6a5b0f208fcde43a54bf04e4036edb343ce5fd` |
| `artifacts/measurements/schedule-smoke-run-20261225t083055z.log`                                 | `2b8e71ad9c564ffd5a304f56895c89e4a5aedc4a00837b97a378411bde1c03fa` |
| `artifacts/measurements/schedule-smoke-workflow-analysis-20261225t083055z.json`                  | `49c0857fff4222415422b654bf3deed9b10186897d5c09d797e6780ce9abe147` |
