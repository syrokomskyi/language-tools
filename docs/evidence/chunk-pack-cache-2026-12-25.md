# Chunk-pack evaluation cache evidence — 2026-12-25

## Scope and boundary

This document records the cache-access optimization lane: an immutable encrypted exact-chunk-pack cache tier above the existing segment-atomic cache. The optimization reduces repeated warm-path object reads while preserving exact-input semantics, tenant isolation, incremental one-segment economics, encrypted payloads, immutable write-once objects, and fail-closed fallback to segment cache.

All runtime evidence is isolated development at `https://dev.language.warpgogol.com`. Production `language.warpgogol.com`, production DNS/Worker/Container/D1/R2 state, Werkstatt, client mutation, npm publication, git remotes, and the legacy local LanguageTool container were not touched.

This document complements:

- `evaluation-cache-2026-12-25.md` for the original segment-atomic cache design;
- `chunk-scheduling-2026-12-25.md` for deterministic cost-balanced chunk lanes;
- `retention-efficacy-2026-12-25.md` for lifecycle classification and deletion evidence.

## Implemented design

### Segment cache remains byte-compatible

The final design deliberately keeps the existing capability revision:

```text
languagetool-6.8+e807fcde.secoverlay-1.segment-atomic-1.cache-2
```

Existing `language-tools/segment-analysis-cache@2` object keys and payloads therefore remain valid across rollout. Deploying the chunk-pack reader/writer does not invalidate segment cache entries and does not require backend re-analysis.

### Exact-chunk-pack cache tier

For each internal evaluation chunk, the Workflow computes a canonical digest of the chunk's exact cache-relevant content. That digest is passed to chunk analysis as cache-pack input. The worker derives one immutable object key:

```text
cache/v1/tenants/<tenantDigest>/chunks/<chunkPackCacheKeyDigest>.json
```

Chunk-pack key inputs include:

- tenant HMAC digest;
- contract version;
- capability revision;
- cache-policy digest;
- chunk schema;
- chunk content form `evaluation-input-chunk-canonical-json-1`;
- HMAC-scoped canonical chunk-content digest;
- format-scoped artifact schema `language-tools/chunk-analysis-cache@1`;
- format-scoped payload schema `language-tools/chunk-analysis-cache-findings@1`.

The object key does not contain raw tenant namespace, raw text, rule results, replacement text, or plaintext language content.

### Positional payload and deterministic ordering

The encrypted payload is positional:

```text
{
  "schema": "language-tools/chunk-analysis-cache-findings@1",
  "entries": [[finding...], [finding...], ...]
}
```

It does not repeat a 64-hex segment cache-key digest for every entry. The exact canonical chunk digest cryptographically binds the complete canonical chunk content, while the reader independently reconstructs the sorted unique segment-key digest order from the same canonical content. Entries are sorted with an explicit deterministic code-unit comparator. For lowercase hexadecimal SHA-256/HMAC digests this is the same byte order as lexicographic byte ordering.

The payload is encrypted with the existing AEAD pattern: HKDF-separated key material, AES-GCM, random nonce, and authenticated associated data binding the chunk-cache AAD schema, tenant digest, and chunk-pack cache-key digest. The artifact's outer key inputs must exactly match independently derived key inputs before the payload is trusted.

### Fail-closed fallback

On a pack hit, the worker hydrates every positional entry against the exact same segment text and validates offset/length/truncation invariants. It accepts the pack only if the number of entries exactly matches the unique segment-key count and every entry hydrates successfully.

A missing, schema-invalid, copied, key-input-mismatched, ciphertext-tampered, incorrectly sized, or incorrectly hydrated pack is not trusted. The path falls back to the existing per-segment immutable cache/backend analysis. Outputs after fallback carry segment artifact ids rather than the rejected pack id. Invalid artifacts, lookup failures, and write failures remain explicit counters.

### Format-scoped versioning correction

The first controlled experiment initially bumped the global capability revision from `cache-2` to `cache-3`. Measurement exposed that this was the wrong migration semantics: it invalidated byte-compatible segment entries even though backend analysis semantics had not changed.

The final implementation corrects this by leaving capability revision at `cache-2` and versioning only the pack format through `cacheArtifactSchema` and `cachePayloadSchema` key inputs. A future incompatible pack-format change creates new pack keys but does not invalidate segment cache entries. A real backend semantic/capability rotation still belongs in the capability revision and intentionally invalidates both segment and pack keys.

## Local validation

Final session gates before integration:

```text
pnpm format:check   pass
pnpm build:check    pass
pnpm test           pass — 15 files / 104 tests
pnpm cf:build       pass
pnpm deploy:dry-run pass
pnpm provision:dev  pass in dry-run planning mode
```

The cache tests cover:

- exact unchanged chunk served by one encrypted pack without per-segment object reads;
- changed chunk falling back to segment cache;
- cross-tenant copied pack rejected;
- schema-invalid pack rejected;
- key-input-mismatched/copied pack rejected;
- ciphertext-tampered pack rejected, including the non-no-op final-character mutation case;
- malformed chunk digest/schema fail-closed behavior;
- positional entry count/order hydration;
- deterministic code-unit ordering;
- no plaintext source segment text, `matchedText`, replacement text, tenant namespace, or secret material in cache object keys or durable artifact bodies;
- immutable write-once behavior and valid existing-object conflict handling.

## Controlled rotation experiment and correction evidence

The initial `cache-3` experiment was retained as a negative/positive control, not as final rollout semantics.

### Negative control: unnecessary capability rotation is expensive

A genuinely cold full-corpus priming run under the initial global `cache-2 → cache-3` rotation was:

```text
evaluationId: eval_8ab01906-6b09-426a-aa4d-47aaf3e77b29
server elapsed: 2950.356s
cache hits:     20407
cache misses:   7674
findings:       3163
write/invalid/lookup failures: 0
```

Container allocation for that priming run measured:

```text
workload CPU:        6489.297s
allocated memory:    5.5830367 GiB·h
allocated disk:      11.1660752 GB·h
marginal arithmetic: $0.18284712096
```

This is the migration cost the final format-scoped design avoids when backend semantics are unchanged.

### Positive control: pack hits materially reduce cache access

After that initial cache-3 prime, an exact warm repeat measured:

```text
evaluationId: eval_2a0baa86-2639-403d-8bf4-4435accc0e6c
server elapsed: 158.035s
chunk span:     105.324s
cache hits:     28081
cache misses:   0
```

Against the pre-change segment-only warm baseline:

```text
evaluationId: eval_37505dc7-1f16-4d48-bcfb-a67899cf5dc1
server elapsed: 348.141s
chunk span:     305.650s
cache hits:     28081
cache misses:   0
```

Controlled-experiment comparison:

| metric                    | segment-only warm | cache-3 pack warm |  delta |
| ------------------------- | ----------------: | ----------------: | -----: |
| server elapsed            |          348.141s |          158.035s | −54.6% |
| chunk execution span      |          305.650s |          105.324s | −65.5% |
| successful R2 `GetObject` |            18,968 |               837 | −95.6% |
| Worker CPU                |         13,691 ms |          5,424 ms | −60.4% |
| marginal arithmetic total |  `$0.01138392584` |  `$0.00450957414` | −60.4% |

The cache-3 experiment used rotated keys, so its retained-object inventory includes duplicated segment generations. It remains valid evidence for pack-hit read behavior but not for clean rollout storage cost.

## Final migration-compatible rollout proof

The corrected build was deployed to isolated dev with capability revision still `cache-2` and format-scoped pack keys. Deployment verification passed: public landing reachable, unauthenticated `/v1/health` returned `401`, authenticated `/v1/health` returned `200`, secrets were reused rather than rotated, and backend mode remained `standby`.

### First post-rollout exact evaluation

```text
evaluationId: eval_59692a6b-ad57-4578-93ac-1eddba99633c
server elapsed: 431.072s
chunk span:     386.806s
cache hits:     28081
cache misses:   0
write/invalid/lookup failures: 0
cache artifact digest: sha256:37135280628298f2c7c54173bd1070fd4f61af0d73ac9895daf0dff32af63609
```

The cache artifact digest exactly matches the pre-change segment-only warm baseline. This is the central migration-compatible proof: rollout reused existing byte-compatible `cache-2` segment entries and performed zero backend re-analysis while writing new-format chunk packs.

### Exact warm repeat before deterministic-ordering hardening

```text
evaluationId: eval_0a1a7c52-a222-45de-9cf5-aaecdd76ad1b
server elapsed: 146.640s
cache hits:     28081
cache misses:   0
cache artifact digest: sha256:0dfcaeea1f46e04659203a0bd7898b462d7eec476a8c8c14dd2473710c002417
```

Semantic comparison against the segment-only warm baseline reported:

- semantic equality: true;
- exact tenant-bound semantic equality: true;
- detail level equal: true;
- stable input digests equal: true;
- stable provenance components equal: true;
- findings: 3163 vs 3163.

## One-segment mutation proof

A controlled input mutation changed exactly one character in one same-length German segment without changing chunk boundaries. Result:

```text
evaluationId: eval_0b7a535e-fcae-44d4-9dde-89b967001eda
server elapsed: 155.139s
cache hits:     28080
cache misses:   1
findings:       3164 versus baseline 3163
write/invalid/lookup failures: 0
cache artifact digest: sha256:e42791c0accf513c0484c8335a6fee235ecf48dae2b051a55a4e9415b2f0404f
```

Cloudflare GraphQL Durable Object rows for the measurement window reported exactly one successful `jsrpc` request. The backend container started only for that one miss. Container allocation evidence:

```text
first sample:       2026-12-25T11:53:19Z
last sample:        2026-12-25T12:00:55Z
workload CPU:       28.457s
allocated memory:   0.7499633 GiB·h
marginal arithmetic: $0.00769679158
```

Semantic comparison intentionally differed because the input differed: findings and verdict changed, while coverage facts/violations and semantic diff structure remained equal. This proves incremental economics: one changed segment requires only that segment's backend analysis, while unchanged chunks continue to use packs and changed chunks reuse unchanged segment entries through fallback.

## Final clean warm measurement

After the deterministic-ordering hardening commit, the final build was deployed to isolated dev as Worker version:

```text
5bc88ad4-6052-4278-bfdc-b45257dc531b
```

The measurement window was deliberately kept clean: deployment verification finished before the window, no artifact/control-plane analysis ran inside the window, and evidence collection began only after the minute-aligned window closed.

Final warm run:

```text
evaluationId: eval_b5a2e038-1f34-4067-8ab4-a32bbd6cf337
artifact transport upload: 2.038s for 4,833,473 bytes
compact create request:    412 bytes, accepted in 0.713s
server created→completed: 126.526s
chunk execution span:      83.523s
cache hits:                28081
cache misses:              0
write/invalid/lookup failures: 0
cache artifact digest:     sha256:0dfcaeea1f46e04659203a0bd7898b462d7eec476a8c8c14dd2473710c002417
```

The cache artifact digest exactly matches the pre-hardening warm run. This confirms that the deterministic-ordering hardening did not change ordering for lowercase hexadecimal digests.

Workflow shape:

```text
chunks:              222 successful / 222
scheduling:          greedy-char-lpt-v1, two balanced lanes
lane 0:              111 chunks / 14,208 segments / 423,457 estimated chars
lane 1:              111 chunks / 14,132 segments / 423,332 estimated chars
max parallelism:     2
slot utilization:    98.0448%
fully busy share:    96.0897%
mean chunk duration: 0.738s
p95 chunk duration:  0.859s
```

Non-chunk fixed work is now a large share of end-to-end warm time:

```text
prepare input:       18.151s
aggregate results:    4.551s
ephemeral deletion:  17.796s
```

Semantic comparison against the segment-only warm baseline again reported exact semantic equality, exact tenant-bound equality, equal detail level, equal stable input digests, equal stable provenance components, and 3163 findings on both sides.

## Final warm cost/operation evidence

Minute-aligned isolated-dev GraphQL window:

```text
2026-12-25T12:05:00Z/2026-12-25T12:08:00Z
```

Rows:

| component                     |   final warm |
| ----------------------------- | -----------: |
| successful R2 `GetObject`     |          884 |
| successful R2 `PutObject`     |          423 |
| successful R2 `ListObjects`   |            1 |
| successful R2 `DeleteObjects` |            2 |
| Worker RPC CPU                | 3,895.859 ms |
| Worker fetch CPU              |   923.370 ms |
| Durable Object invocations    |            0 |
| container allocation          |            0 |
| D1 read queries               |          266 |
| D1 write queries              |            6 |

Final marginal arithmetic:

```text
container:     $0
worker:        $0.00010508458
durable object:$0
R2:            $0.00222624
D1:            $0.000015273
total:         $0.00417059758 including workflow-step arithmetic
```

Compared with the segment-only warm baseline:

| metric                    | segment-only warm |  final pack warm |        delta |
| ------------------------- | ----------------: | ---------------: | -----------: |
| server elapsed            |          348.141s |         126.526s | **−63.657%** |
| chunk execution span      |          305.650s |          83.523s | **−72.674%** |
| successful R2 `GetObject` |            18,968 |              884 | **−95.340%** |
| Worker CPU                |         13,691 ms |     4,819.229 ms | **−64.800%** |
| marginal arithmetic total |  `$0.01138392584` | `$0.00417059758` | **−63.379%** |

These are marginal-rate arithmetic comparisons, not invoices. They exclude included monthly allowances, taxes, plan minimums, billing-unit rounding, and shared-account usage. Operation counts are minute-aligned account aggregates, not per-request traces; however the windows were deliberately kept free of post-completion evidence analysis.

## Privacy probe of a deployed pack object

A compatible-generation pack object written during the isolated-dev prime was fetched after the measurement window and scanned transiently. The report persists only object-key SHA-256, sizes, schema names, counts, and booleans; it omits object key names, plaintext samples, tenant namespace, and secret values.

Result:

```text
schema:               language-tools/chunk-analysis-cache@1
bytes:                7400
plaintext samples:    25 tested / 0 matches
secret needles:       tested / 0 matches
tenant needle:        tested / 0 matches
probe pass:           true
```

Observed outer shape:

- artifact schema `language-tools/chunk-analysis-cache@1`;
- key inputs scoped to digests/schema/capability/policy/chunk-content form;
- payload keys limited to encrypted payload envelope fields;
- no plaintext `matchedText`, replacement list, source segment text, tenant namespace, or provisioned secret material in the object body or key.

This is strong object-shape evidence, not a substitute for cryptographic proof or a full information-flow audit.

## Artifact lifecycle evidence

For the final warm evaluation:

- managed input artifact row status: `consumed`;
- consumed evaluation id matches the final evaluation;
- managed input object deleted at `2026-12-25T12:06:00.737Z`;
- ephemeral input objects after completion: 0;
- encrypted chunk-result objects after completion: 0;
- final evidence object exists and schema-validates;
- evidence-ref digest matches object SHA-256;
- final evidence size: 4,116,744 bytes.

The final development-bucket cache inventory after all controlled experiments was:

```text
total cache objects: 15,788
total cache bytes:   17,596,493
segments:            15,343 objects / 15,761,717 bytes
chunk packs:            445 objects /  1,834,776 bytes
other:                    0 objects /          0 bytes
```

This inventory intentionally includes dev-only controlled-experiment duplication: the original cache-2 generation, the deliberately rotated cache-3 generation, compatible-generation packs, and one mutated-input generation. It is evidence of cache rotation consequences, not a clean production rollout storage counterfactual.

## Security and privacy interpretation

The design preserves the existing cache trust model:

- exactness is content-addressed: a chunk pack applies only to the exact canonical chunk content digest;
- tenant separation is HMAC-scoped and raw tenant namespace is absent from keys;
- format rotation is scoped to pack keys rather than global semantic capability;
- AEAD plus exact outer key-input equality prevents copied or tampered packs from being trusted;
- positional hydration is fail-closed: wrong count, wrong ordering assumptions, wrong text, invalid offsets, or truncation inconsistency invalidate the pack;
- write-once R2 conditional puts preserve application-level immutability;
- cache artifacts remain shared across evaluations of the same tenant by design and are not ephemeral evaluation artifacts.

Remaining assumptions:

- SHA-256/HMAC collision resistance is part of exactness and tenant-isolation design;
- bucket-level object lock/immutability enforcement is not yet enabled;
- cache orphan garbage collection remains unimplemented;
- cache artifacts are intentionally retained beyond evaluation retention and require explicit lifecycle doctrine;
- encryption keys remain platform-provisioned secrets; key rotation/orphan cleanup is still future work.

## Operational consequences

1. Warm exact-input evaluations no longer perform backend/container work: final warm measured zero Durable Object/container rows.
2. The dominant warm-path cost shifted from per-segment R2 reads to fixed Workflow artifact preparation, aggregation, and deletion.
3. Incremental input changes retain segment-atomic economics; the one-segment mutation caused exactly one backend miss.
4. Rollout does not require cache purging or backend re-analysis when backend semantics are unchanged.
5. Future pack format changes should bump only `cacheArtifactSchema`/`cachePayloadSchema`; backend semantic changes should bump capability revision deliberately and accept migration cost.
6. A production rollout still requires explicit production approval, production cache lifecycle/retention doctrine, and production cost/frequency thresholds.

## Artifact hashes

| artifact                                                                | SHA-256                                                            |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `cache-access-segment-warm-run-20261225t1124z.json`                     | `6c1f09daa0c29f863df5135a2095a0a1c3e46ab995818489d82b7225f0512beb` |
| `cache-access-segment-warm-usage-telemetry-20261225t1124z.json`         | `c2bb377c3aa18d72cf0922eeda234bfd6a406a285d85dd258f5104e8a25c7cd2` |
| `cache-access-segment-warm-usage-cost-20261225t1124z.json`              | `98f40286291588d064f8250e6bb270c9b3ede48b2f46103a736e4ebcfa7dff60` |
| `cache-access-pack-cold-run-20261225t1124z.json`                        | `b94cc0ca3c0627a05d479076347a048e1bebd20b33c4c04153d5fce5d0682880` |
| `cache-access-pack-cold-container-allocation-usage-20261225t1124z.json` | `6ca57f7b9b2251bb1f1f8116f0ce29bbe066b6568911375d898b6d77091472e9` |
| `cache-access-pack-warm-run-20261225t1124z.json`                        | `fd5a10ed7d389a053741e9e934a014e5fd03c7bb67eddfda8800132a2498c8e5` |
| `cache-access-pack-warm-usage-telemetry-20261225t1124z.json`            | `690797017b4e7a5f792edbf6351a1612d02e9642503de6ec39fce508ed1f62c7` |
| `cache-access-pack-warm-usage-cost-20261225t1124z.json`                 | `f64a321e6bc9ab8eddc7c9f9256723211dc17825f6d0bacdbeeb62c4be777964` |
| `cache-access-compatible-prime-run-20261225t1124z.json`                 | `f24df53a393942b807a75cbae150a4c323373b19c598beff677dc5e49cd36e23` |
| `cache-access-compatible-warm-run-20261225t1124z.json`                  | `c641b0ed9771e5d0130fe414bb01135d95680627d506e4d6a5ee3910833b560e` |
| `cache-access-compatible-warm-evidence-comparison-20261225t1124z.json`  | `e5d89d6a621e0146f1290fb04a672aa5ee218dc0885cb25b34aa3c149c60ea9e` |
| `cache-access-mutated-run-20261225t1124z.json`                          | `bd7658fda14495dca79053c867abe92fbafef4b87d7d3649dcc1ffd3e8a99d24` |
| `cache-access-mutated-container-allocation-usage-20261225t1124z.json`   | `e792f81d65ef134aaa9d915cdfb981e889faff64a6def3046937c761e3b6bc48` |
| `cache-access-final-warm-run-20261225t1124z.json`                       | `edf8ddf4ad7b020812f76315144a3d04f3e839bb4fe548a6a7e20b33ebf81093` |
| `cache-access-final-warm-workflow-analysis-20261225t1124z.json`         | `eb2589683e9615408618c40dc7b693608213aac3038cb00126414e188b35c7a3` |
| `cache-access-final-warm-evidence-comparison-20261225t1124z.json`       | `0f90ec4cd816e089239b080bb5b75ade280a980c88e404bc095110c3eb57d5fb` |
| `cache-access-final-warm-usage-telemetry-20261225t1124z.json`           | `712cdc7a29e4703dfa0a203e3bfe62ed17b964dd53d20d071aacfc6fedc7931c` |
| `cache-access-final-warm-usage-cost-20261225t1124z.json`                | `2fe5a784f3e391d89f7bc3085755501cd72f983e933e78c2eb46cce73106ef28` |
| `cache-access-final-warm-comparison-20261225t1124z.json`                | `e16cf20340842c389a451a28b2965a7f6bfc54cdeb4117a5720ea87e12401b37` |
| `cache-access-chunk-pack-privacy-probe-20261225t1124z.json`             | `9a323d85691049d3a00b66056cdb244c9f4be7828f68cb7b24a035c2cefbc867` |

## Non-claims

- This is not production approval and no production resource was mutated.
- These are representative full-corpus isolated-dev measurements, not percentile or multi-tenant production benchmarks.
- Marginal arithmetic is not an invoice and does not include shared-account noise outside the measured windows.
- The final warm comparison measures the current artifact-transport workflow shape; fixed input preparation/deletion/aggregation costs are not yet optimized.
- Cache-pack hits are exact-input optimization. They do not make approximate/NFC/whitespace-normalized matching semantically valid.
- The dev bucket retains controlled-experiment duplicate cache generations deliberately; production orphan cleanup remains undecided.
