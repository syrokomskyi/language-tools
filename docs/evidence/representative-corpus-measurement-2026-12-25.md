# Representative corpus measurement evidence — 2026-12-25

This document records the measurement-readiness fixes, stratified findings-density sample, and representative full-corpus cold/warm asynchronous evaluation measurements for Warpgogol Language Tools. It is evidence, not a production approval.

## Boundary

- Environment: isolated development only, `dev.language.warpgogol.com`, plus local `cf dev` for tooling smoke checks.
- Production `language.warpgogol.com` was not provisioned or deployed.
- Werkstatt, client sites, DNS, npm publication, git remotes, and the legacy local LanguageTool container were not mutated.
- Werkstatt release evidence was read locally to construct measurement input; no Werkstatt file was changed.
- Measurement artifacts under `artifacts/` are ignored local evidence. Create-request and raw final-evidence artifacts contain plaintext or plaintext-derived findings and are mode `0600`; they are not committed.

## Measurement-readiness implementation slice

This session adds three measurement-readiness corrections before the full run:

1. finding-volume overflow during asynchronous evidence aggregation now fails closed as typed `payload_too_large` rather than an untyped workflow failure, with explicit limit/actual details in the service error;
2. `scripts/build-werkstatt-evaluation-input.mjs` now aligns generated measurement coverage with the honest capability floor:
   - `de` and `uk` use `allow-spell-only`, which admits `verified`, `supported`, or `spell-only` capability instead of requiring not-yet-attained `verified` evidence;
   - unsupported measurement-only islands still require explicit time-limited `allow-uncovered` allowances;
   - the builder validates detail level and idempotency-key length;
   - an optional tenant-namespace override allows cache-isolated measurement tenants;
3. `scripts/run-evaluation-measurement.mjs` provides a repeatable measurement runner:
   - validates the typed create schema before submission;
   - uses Access service-token credentials from the environment or the gitignored dev artifact without printing them;
   - submits and polls one evaluation with a bounded timeout;
   - writes a mode-`0600` aggregate summary artifact rather than another local plaintext final-evidence copy;
   - emits newline-delimited progress events on stderr while keeping the final stdout JSON machine-readable.

The typed `maxFindings` cap remains `5,000` in this slice. The stratified sample below showed that raising it was not necessary for the current representative corpus measurement.

## Why the full run was not started directly

Legacy Werkstatt/LanguageTool cache evidence contained about 7,146 raw findings. That count was not directly comparable to the current contract because it mixed historical cache entries, backend versions, page revisions, and semantic shapes. Nevertheless it created a fail-late economic risk: asynchronous aggregation enforces `EVALUATION_LIMITS.maxFindings = 5,000` only after expensive backend analysis has already run.

A stratified sample was therefore executed first to estimate current-contract finding density and throughput. The sample intentionally used the pre-fix `require-verified` measurement coverage rules, so its coverage violations are expected measurement-input artifacts. They do not block analysis of languages whose actual capability is `supported`; they only make the sample verdict fail closed. The full measurement input uses the corrected `allow-spell-only` floor instead.

## Stratified sample input

Input artifact:

```text
artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-stratified-sample-create.json
sha256: 89fd8888bebf502594afdc0ea432dbcb545b8dfcb5cd25d519760fe31863f091
bytes: 207,673
```

Shape:

- stride: every 30th segment, preserving document/language distribution ordering;
- documents: 112;
- segments: 945;
- characters: 29,598;
- languages: `de` 512, `uk` 425, `en` 8;
- detail level: `minimal`;
- tenant namespace: `warpgogol`;
- internal chunks: 8.

Because this sample ran in the production-shaped tenant namespace, it populated cache artifacts for a subset of the full corpus. The later full cold measurement deliberately uses the distinct tenant namespace `warpgogol-measurement` so those sample cache entries cannot contaminate the cold measurement. No cache-key rotation or secret mutation was needed.

## Stratified sample result

Evaluation:

```text
eval_b88b777d-1304-4edd-83c1-baa68a9f6d9c
createdAt:   2026-12-25T03:03:01.166Z
completedAt: 2026-12-25T03:07:22.180Z
status:      succeeded
```

Timing and counters:

| measurement                         | result                                                                                                                 |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| server created→completed            | `261.014s`                                                                                                             |
| runner API-visible elapsed          | `263.235s`                                                                                                             |
| findings                            | 68 (`de` 48, `uk` 20, `en` 0)                                                                                          |
| coverage facts                      | 945                                                                                                                    |
| coverage violations                 | 937, all expected `require-verified` violations for `de`/`uk` measurement input                                        |
| cache                               | 409 hits / 528 misses                                                                                                  |
| cache write/invalid/lookup failures | 0 / 0 / 0                                                                                                              |
| verdict                             | `fail-closed`, expected because the empty baseline makes every finding new and the pre-fix coverage policy is violated |

Top finding rules in the sample:

| rule                           | count |
| ------------------------------ | ----: |
| `GERMAN_SPELLER_RULE`          |    34 |
| `UPPERCASE_SENTENCE_START`     |    11 |
| `DE_CASE`                      |     4 |
| `EMAIL`                        |     3 |
| `MORFOLOGIK_RULE_UK_UA`        |     3 |
| `UK_SIMPLE_REPLACE`            |     3 |
| `COMMA_PARENTHESIS_WHITESPACE` |     2 |
| `DE_KOMMA_SPELLING_RULE`       |     1 |
| `F_ANSTATT_PH`                 |     1 |
| `ZUSAMMENGESETZTE_VERBEN`      |     1 |

Per-chunk workflow evidence:

| chunk |  duration | findings | cache hits | cache misses |
| ----: | --------: | -------: | ---------: | -----------: |
|     0 | `90.350s` |       28 |         17 |          111 |
|     1 | `59.531s` |        8 |         61 |           67 |
|     2 | `31.800s` |        6 |         85 |           43 |
|     3 | `65.784s` |       10 |         29 |           99 |
|     4 | `50.410s` |        8 |         44 |           76 |
|     5 | `24.545s` |        1 |         93 |           35 |
|     6 | `49.928s` |        6 |         55 |           73 |
|     7 | `18.262s` |        1 |         25 |           24 |

The sample's cache counters are not a full-corpus prediction: a stride sample over website text is unusually rich in repeated boilerplate. They do prove that exact duplicate reuse works across chunk boundaries inside one evaluation without write/invalid/lookup failures.

## Findings-cap decision from the sample

Uniform extrapolation from the stratified sample to the full corpus gives:

| projection method          |                     projected full-corpus findings |
| -------------------------- | -------------------------------------------------: |
| by segment count           |                                approximately 2,039 |
| by character count         |                                approximately 1,945 |
| by language segment counts | approximately 2,036 (`de` 1,434, `uk` 602, `en` 0) |

Even the highest projection is less than half of the typed `5,000`-finding cap. The sample is stratified across the same corpus rather than a hand-picked easy subset, so this is adequate evidence to run the representative measurement without first raising the cap. It is not a production limit decision: corpus growth, backend/rule changes, or a different tenant corpus can still exceed the cap. The typed overflow path is now explicit if that happens.

## Sample container/cost inputs

Cloudflare GraphQL container telemetry for the sample window `2026-12-25T03:03:00Z` through `2026-12-25T03:12:00Z` showed:

| measurement                                |                                                     result |
| ------------------------------------------ | ---------------------------------------------------------: |
| billing CPU time including microVM sandbox |           approximately `488.96 vCPU-s` = `8.149 vCPU-min` |
| billing allocated memory                   |             approximately `53.219 GiB-min` = `0.887 GiB-h` |
| billing allocated disk                     |              approximately `106.437 GB-min` = `1.774 GB-h` |
| workload max memory                        |                                  approximately `4.339 GiB` |
| workload memory P95                        |                                  approximately `3.986 GiB` |
| workload max CPU utilization               |          approximately `0.805` of the four-vCPU allocation |
| workload disk usage max                    | approximately `435.6 MiB`, about `3.63%` of allocated disk |

Using the current Workers Paid marginal rates before monthly allowances — memory `$0.0000025/GiB-s` (`$0.009/GiB-h`), active CPU `$0.000020/vCPU-s` (`$0.072/vCPU-h`), and disk `$0.00000007/GB-s` (`$0.000252/GB-h`) — arithmetic for that sample window is approximately `$0.00798` memory + `$0.00978` CPU + `$0.00045` disk = `$0.01821` before other Cloudflare service usage, taxes, plan minimums, or allowances. This is measurement arithmetic only, not an invoice. CPU is active-use metered; memory and disk are provisioned while the container is awake, so the idle scale-down tail still costs memory/disk even when active CPU is near zero.

The memory observation is operationally important: the four-vCPU shape retains 6 GiB memory, and the sample peak already reached about 4.34 GiB. Memory headroom is therefore meaningful but not large. Full chunks have the same 128-segment backend fan-out shape, so the sample does not imply linear memory growth with corpus size; it does warn against increasing backend concurrency without memory evidence.

## Retention cron control evidence

The full-corpus measurement intentionally began immediately before the configured daily `17 3 * * *` retention trigger. That trigger executed in the same isolated-dev deployment while the evaluation was running. Workers Observability shows one untruncated scheduled event at `2026-12-25T03:17:31.271Z` with message `Evaluation retention cleanup completed` and summary counters all zero:

- stale active jobs failed: 0;
- input artifacts deleted: 0;
- chunk-result artifacts deleted: 0;
- result artifacts deleted: 0;
- cache artifacts deleted: 0;
- job rows deleted: 0.

This is useful control evidence: the production-shaped cron wiring ran concurrently with a large active evaluation and did not delete or fail unexpired/current artifacts. It is not deletion correctness proof for expired objects because the test fixture was not expired. Operational deletion evidence remains a follow-up requirement.

## Full-corpus measurement setup

The full input is derived from the previously validated `warpgogol-r000083` Werkstatt corpus conversion. Only tenant namespace and idempotency key were changed for cache-isolated measurement; corpus documents, policy, baseline, editorial metadata, detail level, and input timestamps were not changed.

Cold input artifact:

```text
artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-full-cold-create.json
sha256: 5089bd462df30808ed6818072964f18acc8643e24789b1817745078934b422fa
bytes: 4,833,462
tenantNamespace: warpgogol-measurement
idempotencyKey: warpgogol-r000083-full-corpus-cold-measurement-1
```

Warm input artifact:

```text
artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-full-warm-create.json
sha256: c90fe66c5eeb166b3ef34cbce98027db95845c88ca18cb865a3b7fec9e553a8c
bytes: 4,833,462
tenantNamespace: warpgogol-measurement
idempotencyKey: warpgogol-r000083-full-corpus-warm-measurement-1
```

The warm input differs only in idempotency key. This is necessary because exact idempotent replay would return the cold evaluation instead of creating a second evaluation. The input bundle itself is byte/content-equivalent, so both evaluations measure the same corpus and cache identity namespace.

Full corpus shape:

- documents: 113;
- segments: 28,340;
- characters: 846,789;
- languages: `de` 15,296, `uk` 12,785, `en` 257, `zxx` 2;
- create-request payload: approximately 4.83 MiB;
- internal chunks: 222;
- maximum chunk shape: 128 segments / 19,452 characters;
- globally unique exact language/kind/text keys: 7,877;
- per-chunk unique-key sum before cross-chunk cache reuse: 18,437.

Exact language/kind/text duplicate economics:

| language | segments | characters | unique cache keys | unique raw texts | duplicate ratio |
| -------- | -------: | ---------: | ----------------: | ---------------: | --------------: |
| `de`     |   15,296 |    473,676 |             3,992 |            3,630 |          73.90% |
| `uk`     |   12,785 |    367,411 |             3,679 |            3,399 |          71.22% |
| `en`     |      257 |      5,675 |               204 |              199 |          20.62% |
| `zxx`    |        2 |         27 |                 2 |                2 |           0.00% |
| all      |   28,340 |    846,789 |             7,877 |            6,940 |          72.21% |

The 7,671 unique analyzed `de`/`uk` keys contain 493,395 characters. Repeated analyzed `de`/`uk` segment occurrences contain 841,087 characters, so exact segment-atomic caching can reduce cold-run backend character volume by about 41.3% even before considering request/cache-lookup overhead; an ideal warm repeat sends no analyzed text to the backend at all. These are volume bounds, not latency predictions; the cold and warm runs below measure lookup/orchestration overhead directly.

Coverage input:

- `de` and `uk`: `allow-spell-only`, satisfied by current `supported` capability;
- `en` and `zxx`: explicit measurement-only `allow-uncovered` allowances expiring `2027-01-01T00:00:00Z`;
- baseline: empty;
- editorial suppression: empty;
- detail level: `minimal`.

Before the cold run, live account container usage was zero instances / zero vCPU / zero memory / zero disk. The isolated-dev deployment for the measurement was Worker product revision `0f3e4bd7-08f4-4c0a-8d34-93a9d0109229`; authenticated health returned backend mode `standby` without waking the container.

Cold evaluation identity:

```text
evaluationId: eval_18e692ed-235e-4fc0-a670-fa260291a419
tenantNamespace: warpgogol-measurement
input bundle digest: sha256:66a2c8012460f0ca2052afa23c700d622a88002df522917955ac16b96128eee7
createdAt: 2026-12-25T03:16:30.996Z
workflow startedAt: 2026-12-25T03:16:32.794Z
canonical input bundle bytes recorded in D1: 4,833,200
```

The canonical input-bundle byte count differs from the create-request artifact size because the artifact is the complete typed create request rather than only canonicalized `inputBundle` content. The measurement runner process was started immediately before the runner-only stderr streaming commit; its `.log`/`.err` files therefore remain empty while it polls. That is expected for the pre-streaming runner version, not evidence that the workflow is unhealthy. The Workflow instance and final status endpoint are authoritative.

## Interim cache scheduling evidence

A static exact-key model explains the partial cache counters unusually closely. The workflow groups duplicate keys inside each chunk before analysis, and the fixed two-chunk wave barrier means a key whose first occurrence is in one chunk and whose next occurrence is in the paired concurrent chunk can be analyzed twice: both chunks perform their cache lookup before either analysis write can complete. Modeling that pair-boundary effect against the full input predicts exactly the observed partial miss overhead:

| completed chunks | observed misses | first-unique-key misses | observed overhead | static same-pair leakage model |
| ---------------: | --------------: | ----------------------: | ----------------: | -----------------------------: |
|               77 |           2,631 |                   2,550 |                81 |                             81 |
|               88 |           3,106 |                   3,023 |                83 |                             83 |
|               90 |           3,339 |                   3,255 |                84 |                             84 |

Across the whole corpus the model predicts 7,671 first-unique analyzed `de`/`uk` keys plus 221 same-pair duplicate analyses, or 7,892 cache misses in a no-failure cold run. If confirmed, this is strong evidence that exact cache-key identity and cross-chunk reuse are behaving as designed, while also measuring a small scheduling artifact. The artifact is count-based; many duplicated keys are very short boilerplate, so it is not automatically a 2.8% character-cost penalty. Future work can decide whether pair-aware cache reservation or scheduling is worth the extra complexity.

## Interim plaintext non-retention controls

Two plaintext-control scans were run while the full evaluation was still executing:

- partial Workflow-instance inspection contained zero exact segment plaintext hits among 15,589 full-corpus segments whose text length is at least 12 characters; artifact keys were present, but the measurement tenant namespace was not;
- the D1 metadata row contained the evaluation id, status, tenant namespace, digests, artifact keys, counts, timestamps, and no evidence reference while running; it contained zero exact segment plaintext hits among the same 15,589 tested segments.

These scans complement the earlier small remote smoke. They do not replace failure-path or observability privacy audits, and they do not scan immutable plaintext final evidence (which is intentionally evidence output rather than ephemeral input retention).

## Full-corpus cold measurement

The cold evaluation completed successfully:

```text
evaluationId: eval_18e692ed-235e-4fc0-a670-fa260291a419
status:       succeeded
createdAt:    2026-12-25T03:16:30.996Z
completedAt:  2026-12-25T04:13:03.088Z
evidenceRef:  sha256:c7f098c4d15cbdc22d3c8c6ea15cc24472e32784a958ede4a98a07fb5bcaf6ec
```

Timing:

| measurement                                    |                                           result |
| ---------------------------------------------- | -----------------------------------------------: |
| create-request acceptance latency              |                                        `21.836s` |
| Workflow queued→started                        |                           approximately `1.353s` |
| Workflow start→end                             |                     `3,390.435s` (`56m 30.435s`) |
| server created→completed                       |                     `3,392.092s` (`56m 32.092s`) |
| runner create-start→terminal status            |                      `3,422.939s` (`57m 2.939s`) |
| aggregate 222 encrypted chunk results          |                                         `4.788s` |
| delete ephemeral input/chunk-result artifacts  |                                        `15.435s` |
| chunk duration min / p50 / mean / p95 / max    | `0.815s / 18.990s / 24.968s / 67.335s / 92.452s` |
| end-to-end wall time per 1,000 corpus segments |                                       `119.693s` |
| end-to-end analyzed characters per wall second |                                        `247.955` |

The fixed two-chunk wave barrier used 82.29% of the two available chunk slots across completed waves. Aggregate idle was 1,192.911 slot-seconds, equivalent to about 596.456 seconds of one scheduling slot or 9.94 minutes. This does not mean a perfect scheduler would necessarily save the full amount — backend CPU saturation and Workflow orchestration still constrain throughput — but it is direct evidence for the already-open queue/chunk-tail scheduling decision.

Result and cache counters:

| measurement                         |                                      result |
| ----------------------------------- | ------------------------------------------: |
| coverage facts                      |                                      28,340 |
| coverage violations                 |                                           0 |
| findings                            |                                       3,163 |
| findings by language                |                        `de` 2,542; `uk` 621 |
| new findings                        |                                       3,163 |
| suppressed findings                 |                                           0 |
| stale baseline entries              |                                           0 |
| mechanical verdict                  | `fail-closed` because the baseline is empty |
| analyzed `de`/`uk` segments         |                                      28,081 |
| cache hits                          |                                      20,189 |
| cache misses                        |                                       7,892 |
| segment-level cold hit ratio        |                                    71.8956% |
| cache write/invalid/lookup failures |                                   0 / 0 / 0 |

The final cache counters exactly match the static no-failure scheduling model: 7,671 first unique analyzed keys plus 221 same-pair duplicate analyses equals 7,892 misses, and 20,189 hits is exactly the remaining analyzed-segment count. R2 object listing then found exactly 7,671 unique measurement-tenant cache objects, all with schema `language-tools/segment-analysis-cache@2`, totaling 7,880,029 bytes. Cache object writes ran from `2026-12-25T03:16:48.978Z` through `2026-12-25T04:12:42.055Z`. This is strong count- and object-level evidence for correct exact-key cold-cache behavior; it is not a semantic proof that every backend response is deterministic.

The modeled backend character volume was 498,529 characters rather than the ideal 493,395 because of the same-pair duplicate analyses. Against the exact 841,087 repeated analyzed `de`/`uk` characters, caching reduced cold backend character volume by 40.728%. The ideal no-pair-leakage reduction was 41.338%; pair leakage cost about 0.610 percentage points of total analyzed character volume, or 5,134 additional characters.

Artifact lifecycle verification after completion:

- `input/evaluations/eval_18e692ed-235e-4fc0-a670-fa260291a419/`: 0 objects;
- `results/evaluations/eval_18e692ed-235e-4fc0-a670-fa260291a419/chunks/`: 0 objects;
- `results/evaluations/eval_18e692ed-235e-4fc0-a670-fa260291a419.json`: present, 4,116,728 bytes, custom metadata SHA-256 exactly matching `evidenceRef` above;
- encrypted input artifacts before deletion comprised 223 objects and 6,669,873 bytes (222 chunk objects plus control metadata), illustrating JSON/encryption-envelope expansion over the 4.83 MiB canonical plaintext input;
- final exact-plaintext scans found zero hits among the 15,589 tested corpus segments in the completed Workflow instance, final D1 row, input-object metadata listing, or cache-object metadata listing. The measurement tenant namespace is present in the D1 row as metadata, but not in Workflow or R2 object keys/listings.

The create path itself is a production-relevant scaling signal. The runner started the POST at `03:16:09.564Z`; encrypted input chunks began appearing at `03:16:11.007Z`; control metadata landed at `03:16:30.713Z`; the create response completed at `03:16:31.400Z`. Most of the 21.836-second acceptance latency is therefore synchronous encrypted fan-out of 222 input chunks, not backend analysis. This strongly motivates the already-open artifact/reference input-bundle design before larger or latency-sensitive production use.

Container and scale-to-zero observations:

| measurement                                        |                                    result |
| -------------------------------------------------- | ----------------------------------------: |
| container started                                  |                `2026-12-25T03:16:37.229Z` |
| container stopped                                  |                `2026-12-25T04:20:14.916Z` |
| approximate scale-down delay after final chunk end |                                `452.127s` |
| billing CPU including microVM sandbox              |   `6,105.99 vCPU-s` = `101.7665 vCPU-min` |
| workload CPU excluding microVM sandbox             |          approximately `6,050.186 vCPU-s` |
| allocated memory                                   |                          `6.281063 GiB-h` |
| allocated disk                                     |                          `12.562127 GB-h` |
| workload memory max / p95 / p50                    | approximately `4.691 / 4.639 / 4.032 GiB` |
| workload CPU utilization max / p95                 |           `0.8254 / 0.7362` of four vCPUs |
| workload disk usage max                            |                 approximately `435.6 MiB` |

The stop delay is again consistent with the configured 300-second inactivity timeout plus Durable Object/runtime eviction latency. Memory pressure did not grow unboundedly during the 222-chunk run, but peak memory remained close enough to the 6 GiB allocation that backend concurrency should not be increased without separate memory evidence.

Cold-run marginal usage arithmetic is recorded in the cost artifact referenced below. The headline arithmetic before allowances, taxes, plan minimums, rounding, or shared-account usage is approximately:

| service/component                        | marginal arithmetic |
| ---------------------------------------- | ------------------: |
| Containers                               |           `$0.1818` |
| R2 operations                            |           `$0.0460` |
| Durable Object requests/duration         |           `$0.0068` |
| Workflow step-rate arithmetic            |           `$0.0018` |
| Worker requests/CPU                      |           `$0.0004` |
| D1 rows                                  |    under `$0.00001` |
| total including Workflow step arithmetic |           `$0.2369` |

This is not an invoice. It is deliberately conservative in places where R2 telemetry does not map one-for-one onto binding calls. The economic shape is nevertheless clear: container CPU and awake-time memory dominate cold full-corpus cost; R2 operations are the second material component; Worker, Workflow, D1, and Durable Object control-plane costs are small at this scale. Monthly included container allowances are the binding small-volume constraint: this run used about 6.28 of the 25 GiB-h memory allowance and 101.77 of the 375 vCPU-min CPU allowance, so CPU arithmetic allows only about 3.7 such cold runs per month before marginal container CPU usage, assuming no other container consumption.

## Full-corpus warm measurement

Before warm submission, the warm create artifact was inspected without printing plaintext. It uses the same `warpgogol-measurement` tenant namespace and a deep-equal `inputBundle`; the only top-level difference is the intentional fresh idempotency key. Both create requests therefore canonicalize to the same input-bundle digest:

```text
sha256:66a2c8012460f0ca2052afa23c700d622a88002df522917955ac16b96128eee7
```

The warm evaluation started only after the cold container had scaled to zero. It completed successfully without waking the container:

```text
evaluationId: eval_2b6db37d-37b9-4fa6-8863-1b42fe012dd3
status:       succeeded
createdAt:    2026-12-25T04:21:27.559Z
completedAt:  2026-12-25T04:29:33.224Z
evidenceRef:  sha256:0d5199b37642a46cc1c081a5c845394b82db143e982779bcefb55ac7670d948d
```

Timing:

| measurement                                    |                                        result |
| ---------------------------------------------- | --------------------------------------------: |
| create-request acceptance latency              |                                     `21.525s` |
| Workflow start→end                             |                      `484.087s` (`8m 4.087s`) |
| server created→completed                       |                      `485.665s` (`8m 5.665s`) |
| runner create-start→terminal status            |                     `512.245s` (`8m 32.245s`) |
| aggregate 222 encrypted chunk results          |                                      `6.109s` |
| delete ephemeral input/chunk-result artifacts  |                                     `14.888s` |
| chunk duration min / p50 / mean / p95 / max    | `0.791s / 4.294s / 3.969s / 6.605s / 11.094s` |
| end-to-end wall time per 1,000 corpus segments |                                     `17.137s` |
| server-side cold/warm wall-time ratio          |                                      `6.984x` |
| runner-visible cold/warm elapsed ratio         |                                      `6.682x` |

The cold runner polled every 10 seconds while the warm runner polled every 5 seconds, so the runner-visible ratio includes a small polling-granularity difference; the server-side ratio is the cleaner product comparison.

Warm fixed-pair slot utilization was 95.53%, much higher than cold because cache-hit chunk durations are comparatively uniform. The remaining warm bottleneck is therefore not primarily pair-tail idle. Across the 461.182 seconds of chunk-wave execution, 18,190 distinct analyzed key/chunk cache lookups imply about 39.44 lookups per second. With two concurrent chunks and six cache lookups per chunk, the effective average R2 cache-read latency is about 304 ms at 12-way aggregate lookup concurrency. This is the central warm-performance scaling fact: exact caching eliminates backend analysis, but it does not eliminate per-key cache reads, artifact orchestration, evidence aggregation, or ephemeral cleanup.

Result and cache counters:

| measurement                         |                                      result |
| ----------------------------------- | ------------------------------------------: |
| coverage facts                      |                                      28,340 |
| coverage violations                 |                                           0 |
| findings                            |                                       3,163 |
| findings by language                |                        `de` 2,542; `uk` 621 |
| mechanical verdict                  | `fail-closed` because the baseline is empty |
| analyzed `de`/`uk` segments         |                                      28,081 |
| cache hits                          |                                      28,081 |
| cache misses                        |                                           0 |
| cache write/invalid/lookup failures |                                   0 / 0 / 0 |

The warm cache-artifact digest exactly equals the cold cache-artifact digest:

```text
sha256:c3df77285eff27ae2fd2e48404ec2d8c22e9391c1870dd39bccb8867e7468982
```

A transient in-memory comparison of cold and warm final evidence found exact equality for findings, coverage facts, coverage violations, baseline diff, semantic diff status, provenance, errors, verdict, input digests, tenant namespace, and detail level. The comparison artifact stores only digests/equality booleans, not another plaintext evidence copy. This is strong semantic evidence that cached findings were hydrated correctly and reproduce the cold results for this exact corpus/backend/policy revision. It is not a general backend-determinism proof.

Container non-wake verification:

- the Cloudflare Containers instance list after warm completion still contained only the original cold-run `instance-0`, in state `stopped`, with the pre-warm stop timestamp `2026-12-25T04:20:14.916Z`;
- minute-level container billing telemetry for the warm window has zero rows and zero CPU/memory/disk/network totals;
- Durable Object invocation/periodic telemetry for the backend namespace in the warm window is empty;
- therefore warm full-corpus evaluation incurred no measured container allocation and no backend Durable Object work.

Artifact lifecycle verification after warm completion:

- `input/evaluations/eval_2b6db37d-37b9-4fa6-8863-1b42fe012dd3/`: 0 objects;
- `results/evaluations/eval_2b6db37d-37b9-4fa6-8863-1b42fe012dd3/chunks/`: 0 objects;
- `results/evaluations/eval_2b6db37d-37b9-4fa6-8863-1b42fe012dd3.json`: present, 4,116,725 bytes, custom metadata SHA-256 exactly matching the warm `evidenceRef` above;
- final exact-plaintext scans found zero hits among the 15,589 tested corpus segments in the completed warm Workflow instance or warm D1 row.

Warm-run usage telemetry and cost arithmetic are recorded in the warm cost artifact referenced below. Headline marginal arithmetic before allowances, taxes, plan minimums, rounding, or shared-account usage is approximately:

| service/component                        | marginal arithmetic |
| ---------------------------------------- | ------------------: |
| Containers                               |                   0 |
| backend Durable Object requests/duration |                   0 |
| R2 operations                            |           `$0.0089` |
| Workflow step-rate arithmetic            |           `$0.0018` |
| Worker requests/CPU                      |           `$0.0003` |
| D1 rows                                  |    under `$0.00001` |
| total including Workflow step arithmetic |           `$0.0110` |

The cold/warm marginal-arithmetic ratio is about 21.45x. This is not an invoice and low-volume monthly allowances can reduce actual marginal bill impact to zero. The important economic result is nevertheless structural: warm repetition is much cheaper than cold analysis but not free. Input fan-out, thousands of R2 cache reads, chunk-result artifacts, evidence assembly, and fixed Workflow steps remain. This directly informs the open cache-access optimization and artifact/reference input-bundle decisions.

## Production numeric implications

These implications are decision inputs, not production approval or percentile capacity certification.

### Correctness and cap fit

- The representative corpus fits current typed v1 caps with 28,340 of 32,768 segments and 846,789 of 1,000,000 characters.
- It produced 3,163 findings, 63.26% of `maxFindings = 5,000`. At the measured finding density, the cap-equivalent analyzed-segment volume is about 44,390 segments, above the typed 32,768-segment cap; therefore the segment cap would bind before the finding cap for similarly dense input. This supports the current cap shape for this corpus, but not for a different tenant/rule/language mix.
- `en`/`zxx` remain explicitly unchecked coverage facts, so production coverage decisions must not treat this measurement as whole-corpus language support.

### Throughput and latency shape

- Cold full-corpus server time was 56m 32s; warm server time was 8m 5.665s, a 6.984x reduction.
- Runner-visible time includes about 21.5–21.8 seconds of synchronous create acceptance dominated by encrypted input fan-out. Artifact/reference input bundles are therefore a production prerequisite for repeated large evaluations, not merely an ergonomics improvement.
- Warm time is dominated by exact-cache lookup/orchestration rather than backend analysis: about 39.44 distinct key/chunk cache reads per second at approximately 12-way aggregate concurrency. Increasing cache-lookup parallelism may reduce latency but will not reduce R2 operation count; reducing operation count requires a different cache/index/granularity design.
- Cold fixed-pair utilization was 82.29%; warm utilization was 95.53%. Queue/chunk scheduling is primarily a cold-run backend-utilization and awake-time optimization, while warm optimization must focus on cache reads and artifact orchestration.

### Cost and included-allowance shape

Simple multiplication of the measured marginal arithmetic gives about `$23.69` for 100 similar cold full-corpus evaluations or `$1.10` for 100 similar warm evaluations before allowances/taxes/rounding/shared usage. This is arithmetic scale intuition only, not an invoice.

Measured usage per evaluation compared with monthly included allowances:

| allowance/input                             |               cold arithmetic |               warm arithmetic |
| ------------------------------------------- | ----------------------------: | ----------------------------: |
| container CPU, 375 included vCPU-min        |               about 3.68 runs |               no measured use |
| container memory, 25 included GiB-h         |               about 3.98 runs |               no measured use |
| R2 Class A, 1M included operations          |                about 115 runs |              about 2,028 runs |
| R2 Class B, 10M included operations         |                about 516 runs |                about 536 runs |
| Durable Object duration, 400k included GB-s |                about 889 runs |               no measured use |
| Worker CPU, 30M included CPU-ms             | about 1,919 evaluations worth | about 2,384 evaluations worth |
| Workflow steps, 500k included steps         |              about 2,203 runs |              about 2,203 runs |

The binding small-volume constraint is container usage for cold evaluations. This is why scale-to-zero and warm-cache reuse are core product economics rather than optimizations. At higher volume, R2 operation counts become the persistent warm-run cost even when container use is zero.

### Concurrency/rate-control implication

One cold full-corpus evaluation already drives up to four concurrent backend requests (two concurrent chunks times two analysis workers), exactly matching the custom four-vCPU/backend concurrency shape. The Workflow class concurrency limit is two, so a second full evaluation can theoretically demand eight backend lanes while the Durable Object admits only four and returns typed saturation. Interactive `/v1/check` traffic can also observe typed saturation during a full evaluation. The measurement therefore does not validate multi-evaluation concurrency. Before production, the product needs an explicit backend-aware admission/queueing/rate policy — or a deliberate initial policy that serializes full evaluations and accepts bounded interactive `429` behavior.

## Artifact hashes

| artifact                                                                                                                | SHA-256                                                            |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-stratified-sample-create.json`                       | `89fd8888bebf502594afdc0ea432dbcb545b8dfcb5cd25d519760fe31863f091` |
| `artifacts/measurements/language-tools-remote-stratified-sample-final-2026-12-25T0405Z.json`                            | `476733db5192dbe2d1041cf4d7c0090dd67d5d98ba2d33dae245eb7014333995` |
| `artifacts/measurements/language-tools-remote-stratified-sample-workflow-2026-12-25T0405Z.json`                         | `bb19147a9d121822a4ba614096d6ef279435965286b51a1d7b00c7b640d20788` |
| `artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-stratified-sample-summary-2026-12-25T0405Z.json`     | `eb4a59a6f6d0e438ffe2e3c5f17d3426cb27b74a062ee3e32380a32773caa777` |
| `artifacts/measurements/language-tools-measurement-runner-remote-smoke-2026-12-25T0313Z.json`                           | `b6cdbbcad6c6c8e62c8eec9624f413f0e04c19ef5d431cadd4a246d048ce7885` |
| `artifacts/measurements/language-tools-remote-sample-scale-zero-2026-12-25T0315Z.txt`                                   | `982fea271efed73cba621ff6e8ba7dc87b2f8be63af105e251e8434f05eeb447` |
| `artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-full-cold-create.json`                               | `5089bd462df30808ed6818072964f18acc8643e24789b1817745078934b422fa` |
| `artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-full-warm-create.json`                               | `c90fe66c5eeb166b3ef34cbce98027db95845c88ca18cb865a3b7fec9e553a8c` |
| `artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-cache-static-model-2026-12-25.json`                  | `a7ff07a2314fcfbb1b5ed3918b8a89980203810fb9c608410d499ee56da137b6` |
| `artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-full-cold-summary-2026-12-25T0316Z.json`             | `b760467cfd4741044eefffbead8952be9bb970a0ef5276b8272f0b2f7048dbaa` |
| `artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-full-cold-workflow-2026-12-25T0316Z.json`            | `6adc13e4bc6ecd659f22dc91e41c6c59fe15bb65b364241a9bc8ccb95899a152` |
| `artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-full-cold-chunk-analysis-2026-12-25T0316Z.json`      | `25729a2730b1c2a725c6fb639c6f2967933dec25e333d53328775cf573da7f97` |
| `artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-full-cold-input-objects-2026-12-25T0316Z.json`       | `6ff2ee1fd5107cbfa4d405d9158d200fa8b051c2653230b758984cbb9c214fa3` |
| `artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-full-cold-cache-objects-2026-12-25T0316Z.json`       | `e3a8b803635a9dbc30a6a736ee508ed6e8887ecf859d830dec246fdd578abf34` |
| `artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-full-cold-d1-row-2026-12-25T0316Z.json`              | `9ee2931aa9160be3d3b3f224baf83edde8f0dc383b9a3b449bd8ef3bdbb33ce0` |
| `artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-full-cold-final-object-2026-12-25T0414Z.json`        | `a468b749d85e0859f4917aa5ea96633d1dca5bc6d48ad8ee9371e3e43735d2a9` |
| `artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-full-cold-scale-zero-2026-12-25T0420Z.json`          | `6b9517b5139ba7789c103a45dae2af7080a5c9c28ec0d7bed74439435237846b` |
| `artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-full-cold-usage-cost-2026-12-25T0425Z.json`          | `7f14c77fff50ed844dd41e46a52eb0ec3eab54616ead1321a29eb3df0e2a05b1` |
| `artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-full-warm-summary-2026-12-25T0421Z.json`             | `3ab2d2bb7da577adb07c9e06347948f1e4c7c153f2f153befd487a94b132760a` |
| `artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-full-warm-workflow-2026-12-25T0421Z.json`            | `cb59edc88292c0035ec5f1ff40a793f237ab14acc3bfffceb004e938b6b7e169` |
| `artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-full-warm-chunk-analysis-2026-12-25T0421Z.json`      | `2afb8233eefd6f0622802bafeb89153f7fc819f7d2e233aa68399f6a545aaed4` |
| `artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-full-warm-final-object-2026-12-25T0430Z.json`        | `9b83fb4a48e0be8c4ff89cad41f1618c898b16daa68f708897a198f85c0133ac` |
| `artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-full-warm-d1-row-2026-12-25T0421Z.json`              | `6e4f9e84318a821c939f45815fadb4203ccfcdbcab9a4d7fd7e9af7096735ad2` |
| `artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-full-warm-container-nonwake-2026-12-25T0430Z.json`   | `1b727cad27d50d17976d321021ce297577f1ffddb26dacf9254b886cafa3947e` |
| `artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-cold-warm-evidence-comparison-2026-12-25T0431Z.json` | `2492a2044cb569e214ba2fdd48482726c22fb7e9f8428a1e0ee89e817ec3add0` |
| `artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-full-warm-usage-cost-2026-12-25T0435Z.json`          | `e48c03a288ecaa0340d5d411d37eef3c6bd175b1d6cc2bfb27e0848efe39c39d` |
| `artifacts/measurements/language-tools-retention-cron-2026-12-25T0317Z.json`                                            | `35b690c8adaf460958966ef9330aced1a1ea3ed3336417b5f45b34e4ab80b277` |
| `artifacts/measurements/language-tools-remote-measurement-readiness-health-2026-12-25T0316Z.json`                       | `86f4c52b07102845e40c4e4cbc33184ffe4a167af1f8644b79d4cd135c7c4755` |

## Known limitations and non-claims

- The full measurement is isolated-dev evidence, not production capacity certification.
- The empty baseline means the mechanical verdict intentionally fails closed on every new finding; this is measurement policy, not a Werkstatt release decision.
- `en` and `zxx` are not analyzed by the current backend capability matrix; they are explicit unchecked coverage facts.
- The corpus is a representative current snapshot, not a conformance golden corpus and not a percentile performance model.
- Cache-key normalization remains exact `unicode-identity-1`; whitespace/NFC normalization remains an open contract decision.
- The cold/warm cost model is minute-level measurement evidence and marginal-rate arithmetic, not an invoice, billing-system reconciliation, or percentile cost model. R2 operation telemetry does not fully reconcile one-for-one with binding-call counts; where they differ, product counters are used for correctness and GraphQL rows for conservative cost magnitude.
- The exact cold/warm evidence equality result applies to this corpus, policy, backend, cache-key, and product revision. It demonstrates correct cache hydration/reuse in this measurement, not universal backend determinism.
- Retention cron execution was observed as a non-interfering control, but deletion efficacy for actually expired artifacts remains unproven.
- Failure-path plaintext retention, observability privacy/access/retention, remote failure injection, artifact/reference input bundles, backend queue/chunk scheduling, rate/concurrency controls, and the Werkstatt adapter remain follow-up work.
- Production remains unapproved and untouched.
