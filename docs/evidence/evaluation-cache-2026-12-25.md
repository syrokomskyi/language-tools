# Evaluation cache and chunked execution evidence — 2026-12-25

This document records the segment-atomic cache, chunked asynchronous execution, representative input-shape validation, and isolated-dev performance measurements for Warpgogol Language Tools. It is evidence, not a production approval.

## Boundary

- Environment: isolated development only, `dev.language.warpgogol.com`, plus local `cf dev`.
- Production `language.warpgogol.com` was not provisioned or deployed.
- Werkstatt, client sites, DNS, npm publication, git remotes, and the legacy local LanguageTool container were not mutated.
- Werkstatt release evidence was read locally to construct measurement input; no Werkstatt file was changed.
- The full representative corpus was schema- and chunk-shape-validated but **not** executed end-to-end. Executing it cold would intentionally consume hours of backend analysis and is a separate measurement decision.

## Implemented slice

The session implements:

- tenant-scoped segment-atomic analysis cache artifacts in R2;
- content-addressed immutable write-once cache object keys of the form `cache/v1/tenants/<tenantDigest>/segments/<cacheKeyDigest>.json`;
- HMAC-scoped tenant, normalized-text, language/kind/profile, contract-version, capability-revision, and cache-policy inputs; raw tenant namespace and raw text are not object-key inputs;
- explicit `unicode-identity-1` as the initial normalization form: byte/plaintext identity after Unicode string representation, not whitespace or NFC folding;
- cache artifact schema `language-tools/segment-analysis-cache@2` and capability revision `languagetool-6.8+e807fcde.secoverlay-1.segment-atomic-1.cache-2`;
- AEAD protection of cached findings:
  - HKDF-SHA-256 separation between cache-key HMAC material and cache payload encryption material;
  - AES-GCM with random 96-bit nonces;
  - tenant digest and cache-key digest bound as authenticated associated data;
  - no plaintext `matchedText`, `matchedTextHash`, replacement list, or findings array in the durable cache artifact;
- deterministic hydration of exact matched text from the requester's identical segment text, with offset/length and truncation validation before a cache hit is accepted;
- immutable write-once R2 puts through `ifNoneMatch: "*"`; conflicting writes are accepted only if the existing object is a valid readable cache hit;
- explicit cache evidence: hits, misses, write failures, invalid artifacts, lookup failures, stable sorted artifact digest, and truncated diagnostic artifact-id lists;
- cache correctness invalidation through capability revision and fixed cache-policy context. Editorial suppression remains post-cache policy evaluation, so editorial policy changes do not change linguistic analysis cache entries;
- chunked asynchronous input preparation:
  - at most 128 segments or 64,000 characters per internal chunk;
  - encrypted control artifact plus encrypted chunk artifacts;
  - encrypted per-chunk results;
  - chunk descriptors carry digests and counts, not plaintext;
- deterministic parallel chunk execution in pairs through direct top-level `step.do` calls rather than nested Workflow steps, while preserving per-chunk retry/durability boundaries;
- parallel artifact fan-out for encrypted input writes, cache reads, and encrypted chunk-result aggregation;
- typed v1 evaluation caps sufficient for the current representative corpus shape: 8 MiB request payload, 256 documents, 32,768 segments, 1,000,000 total characters, 4,000 characters per segment, and 5,000 findings;
- Worker subrequest ceiling raised for corpus-scale artifact fan-out and Workflow step ceiling set to 1,000;
- a custom container shape with 4 vCPU, 6 GiB memory, and 12 GB disk. This keeps the previous memory/disk allocation while removing the one-vCPU `standard-2` bottleneck;
- reproducible local construction of a Werkstatt-shaped evaluation-create request through `scripts/build-werkstatt-evaluation-input.mjs` without importing Werkstatt types or mutating Werkstatt;
- local development now materializes the typed contract package before starting `cf dev`, preventing stale generated constants/schemas from invalidating verification.

## Local verification

The session worktree passed:

```text
pnpm format:check    pass
pnpm build:check     pass
pnpm test            pass — 10 files / 54 tests
pnpm cf:build        pass
pnpm deploy:dry-run  pass
pnpm provision:dev   pass, dry-run plan only
```

Unit/integration coverage now includes:

- cache hit/miss deduplication and repeated identical segments;
- cache artifact schema and encrypted-payload minimization;
- tenant/policy separation, cache-key material rotation, and plaintext-free object keys;
- schema-invalid, cross-segment-copied, and ciphertext-tampered cache artifacts counted as invalid rather than silently trusted;
- write-once conflict handling;
- cache-policy/capability revision invalidation inputs;
- input chunking boundaries, encrypted input/chunk/result round trips, and wrong-evaluation/wrong-digest authentication failures;
- duplicate document/segment identity rejection;
- baseline/coverage/editorial behavior from the previous slice;
- concurrency ordering, active-work ceiling, and all-settled failure behavior so parallel artifact writes do not race cleanup through an early rejection.

A real local `cf dev` run with LanguageTool 6.8 completed the same 130-segment diagnostic evaluation twice:

| local measurement         | result                                                                       |
| ------------------------- | ---------------------------------------------------------------------------- |
| cold cache evaluation     | API-visible elapsed `41.315s`; 0 hits / 130 misses; write/invalid failures 0 |
| warm cache evaluation     | API-visible elapsed `0.366s`; 130 hits / 0 misses; write/invalid failures 0  |
| cold Workflow chunk steps | chunk 0 `40.602s`; chunk 1 `5.718s`; both started within 10 ms               |
| warm Workflow chunk steps | chunk 0 `86 ms`; chunk 1 `30 ms`; both started within 11 ms                  |

The local warm measurement is not a remote performance prediction; local R2/D1/Workflow operations are machine-local.

## Cache artifact privacy evidence

A real local R2 cache object was fetched through Local Explorer and inspected. Structural report:

- schema `language-tools/segment-analysis-cache@2`;
- size `1274` bytes for the sampled object;
- outer analysis keys exactly `backend`, `encryptedFindings`, `serverVersion`;
- encrypted payload keys exactly `ciphertext`, `nonce`, `schema`;
- key-input fields are scoped digests and metadata (`tenantDigest`, `normalizedTextDigest`, language/kind/profile/capability/contract/policy/form), not raw tenant or raw text fields;
- plaintext markers were absent: sample source text, replacement text, `matchedText`, `matchedTextHash`, `replacements`, and tenant namespace string `warpgogol`.

This is object-shape evidence, not a cryptographic proof. It does show that the durable cache artifact no longer stores plaintext findings or unkeyed text hashes.

## Isolated-dev deployments

Relevant development deployments:

```text
cache/artifact fan-out deployment: 59f0d631-ae69-469f-8815-6e4116c413ad
custom four-vCPU deployment:       934a4e4f-bcce-4720-acd8-707338441a7e
workflow:                          language-tools-dev-evaluations
D1:                                language-tools-dev-evaluations
R2:                                language-tools-dev-artifacts
cron:                              17 3 * * *
```

The custom-vCPU deployment was first applied as an isolated-dev measurement build and then committed after the measurement showed improved throughput without increasing memory or disk allocation. The deployed Worker bits are the same as the committed custom-vCPU source.

Deployment verification passed for the final pre-custom deployment:

- public `/`: reachable;
- unauthenticated `/v1/health`: HTTP `401`;
- authenticated `/v1/health`: HTTP `200`;
- worker secrets were reused, not printed or rotated;
- no secret-like `v1.<base64>` key material appeared in provisioning logs.

## Isolated-dev cache measurements

The small measurement corpus contains 130 unique short German segments split into two chunks: 128 segments plus 2 segments. It is useful for control-path and scaling evidence but has a tail-utilization distortion: once the two-segment chunk finishes, only the large chunk remains active.

| measurement                                            | result                                                                                                                                                                                  |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| one-vCPU cold cache, before custom shape               | evaluation `eval_c1c9c14c-b65c-477d-84aa-42b0ac7b76c7`; created→completed `156.131s`; 0 hits / 130 misses; 130 findings; no write/invalid/lookup failures                               |
| one-vCPU cold Workflow evidence                        | chunk 0 `151.891s`; chunk 1 `6.110s`; both started at `2026-12-25T02:26:24.125Z`, proving parallel chunk-step execution                                                                 |
| warm cache after artifact fan-out, before custom shape | evaluation `eval_4858024d-1632-4b3d-9b0d-50d3e93124e1`; API-visible elapsed `8.732s`; created→completed `6.849s`; 130 hits / 0 misses; no write/invalid/lookup failures                 |
| warm Workflow evidence                                 | chunk 0 `2.956s`; chunk 1 `0.927s`; both started at `2026-12-25T02:32:32.838Z`; aggregate `0.876s`; deletion `1.019s`                                                                   |
| custom four-vCPU comparable cold cache                 | evaluation `eval_cc698de0-0036-4ece-b066-3c3e94c783b9`; API-visible elapsed `97.212s`; created→completed `94.861s`; 0 hits / 130 misses; 130 findings; no write/invalid/lookup failures |
| custom four-vCPU cold Workflow evidence                | chunk 0 `90.866s`; chunk 1 `2.339s`; both started at `2026-12-25T02:42:59.207Z`                                                                                                         |
| custom four-vCPU warm cache                            | evaluation `eval_2a49a1c5-109a-4660-a698-1b91d5495c0c`; API-visible elapsed `10.610s`; created→completed `8.221s`; 130 hits / 0 misses; no write/invalid/lookup failures                |

The most comparable cold-cache chunk measurement improved from `151.891s` on one vCPU to `90.866s` on four vCPUs, approximately **1.67x** throughput improvement. It is not a 4x improvement because the 128+2 chunk shape leaves only one chunk active for most of the run and each chunk currently uses backend concurrency 2. Full-size corpus chunks should keep two chunks active for a much larger fraction of execution, but that remains to be measured.

Warm-cache time is dominated by remote R2/Workflow artifact access rather than container CPU. For the two-chunk smoke corpus, end-to-end warm evaluations are currently in the roughly 8–11 second API-visible range, including creation, scheduling, polling, aggregation, and deletion. This is adequate evidence that the cache avoids backend analysis; it is not yet a full-corpus warm-performance proof.

## Representative Werkstatt corpus shape

`warpgogol-r000083` text-corpus evidence was converted locally into a typed evaluation-create request. The generated request artifact is ignored local evidence and contains plaintext, so it is not committed.

Validation result:

- typed schema validation: pass;
- documents: 113;
- segments: 28,340;
- characters: 846,789;
- effective languages: `de` 15,296, `uk` 12,785, `en` 257, `zxx` 2;
- create-request bytes: 4,833,373;
- within current typed caps for payload bytes, documents, segments, and total characters: yes;
- internal chunks under the 128-segment/64,000-character rule: 222;
- max segments in a chunk: 128;
- max characters in a chunk: 19,452.

Cache-key shape proxy using exact effective language + kind + text:

- global unique exact keys: 7,877;
- sum of unique keys per chunk: 18,437;
- min/max unique keys in a chunk: 4 / 128;
- amplification versus global unique keys: approximately 2.34x because exact duplicates recur across chunk boundaries.

This validates that the current typed caps and chunking contract can represent the current full `warpgogol` corpus as one inline input bundle. It does not prove that a full evaluation will fit the 5,000-finding evidence cap, finish within desired cost/time, or produce acceptable Worker/Workflow/D1/R2 consumption.

## Container shape and scale-to-zero

Cloudflare's documented `standard-2` shape is 1 vCPU, 6 GiB memory, and 12 GB disk. The active custom isolated-dev instance was observed as:

```json
{
  "vcpu": 4,
  "memory": 6144,
  "disk": 12000
}
```

Before the custom shape, the previous one-vCPU instance stopped at `2026-12-25T02:37:21.583Z`; live account usage then reported zero instances, zero vCPU, zero memory, and zero disk. This confirms scale-to-zero after the cache/fan-out deployment.

The custom four-vCPU instance stopped at `2026-12-25T02:52:04.214Z` after the last backend-backed cache-miss work finished at approximately `2026-12-25T02:44:30.073Z`, an elapsed interval of approximately `454.141s`. Live account usage after the stop reported zero instances, zero vCPU, zero memory, and zero disk. This is consistent with the two earlier approximately 450-second observations: the configured 300-second inactivity timeout plus Durable Object eviction/runtime latency. Scale-to-zero is therefore preserved after both the cache slice and the custom-vCPU shape change, though these remain isolated-dev observations rather than percentile proof.

Because billing usage meters actual CPU time while memory/disk are allocation-time sensitive, increasing vCPU allocation without increasing memory/disk allocation is expected to improve CPU-bound batch economics if it reduces active allocation time. Exact cost impact still requires GraphQL usage comparison and production numeric modeling.

## Artifact hashes

| artifact                                                                                                | SHA-256                                                            |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `artifacts/measurements/language-tools-local-cache-cold-2026-12-25T0221Z.json`                          | `261efc427ff53d52703f0cd0f8f97fc355b5370d91d1ee20f2cf99c153f63917` |
| `artifacts/measurements/language-tools-local-cache-warm-2026-12-25T0221Z.json`                          | `8b1e25adb2732684ab05ab3203b54b60421a1aee6da7a2a4a222572cf9358765` |
| `artifacts/measurements/language-tools-local-cache-artifact-privacy-2026-12-25T0234Z.json`              | `58aa13284803d41efbaea2fd524ba63c024dfd05e287a798ee49e8cdc3ed474b` |
| `artifacts/measurements/language-tools-remote-cache-hardened-cold-2026-12-25T0228Z.json`                | `8c71f92efa64c340c50fb2893b8c1b24d25ab45c903de24ce04d6b76bdfba03f` |
| `artifacts/measurements/language-tools-remote-cache-hardened-cold-workflow-2026-12-25T0228Z.json`       | `bab7a1abeb9cb16c088e089ca350fe4da3b93a7303ab336f9a66d75959adc5f5` |
| `artifacts/measurements/language-tools-remote-cache-hardened-warm-2026-12-25T0238Z.json`                | `cfd28f17e2508b3dfc2a58d4041dae8ae76d21d8b81452e31cc4092b71cf8e76` |
| `artifacts/measurements/language-tools-remote-cache-hardened-warm-workflow-2026-12-25T0232Z.json`       | `31d8e9b013749b171b131611194819ff8b018fa84860a4a80af2cc11ba2c18a5` |
| `artifacts/measurements/language-tools-remote-container-stopped-2026-12-25T0239Z.json`                  | `f58f7b80e6a42b690801540f364e70a0793aab8ec048522dbe6d24841e023032` |
| `artifacts/measurements/language-tools-remote-container-usage-zero-2026-12-25T0239Z.json`               | `23a9f49711f841633cb6c576ff6df7fffa091e23d1a06d5cc55fea279e42e729` |
| `artifacts/measurements/language-tools-remote-customcpu-active-instance-2026-12-25T0241Z.json`          | `d38f771776c960231cb6fa757f53a0f2061a473bd4fef6e4122cdd8a4b3d508c` |
| `artifacts/measurements/language-tools-remote-customcpu-comparable-cold-2026-12-25T0244Z.json`          | `d63001ca1f7da6cccbeac24d626bc4746cba6b06ea7a88aefaf855e9eb349e74` |
| `artifacts/measurements/language-tools-remote-customcpu-comparable-cold-workflow-2026-12-25T0244Z.json` | `c2e39f8732fbcc842d720ea96d95584a4148b59303a68c7c4e0bdbc07c1a223f` |
| `artifacts/measurements/language-tools-remote-customcpu-comparable-warm-2026-12-25T0245Z.json`          | `1c61d4b67eff948ac3ab8c04a72aa6ac4777aa00cb8ce375c561b46ee6d5ead3` |
| `artifacts/measurements/language-tools-remote-customcpu-comparable-warm-workflow-2026-12-25T0245Z.json` | `b507d8fb335b1858ce9e8303555aaed4a588cbe35384cd5a013aec95befa36bd` |
| `artifacts/measurements/language-tools-remote-customcpu-stopped-2026-12-25T0252Z.json`                  | `530ddc43a923f98c29d034f8a57dbc7ea605005dd8868dadce87a5a275a36ccc` |
| `artifacts/measurements/language-tools-remote-customcpu-usage-zero-2026-12-25T0252Z.json`               | `23a9f49711f841633cb6c576ff6df7fffa091e23d1a06d5cc55fea279e42e729` |
| `artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-create-script.json`                  | `d7ce9f4598a06d5271f6e339912bfb81b779987477f3833ec8eec95df2cde74c` |
| `artifacts/measurements/language-tools-werkstatt-warpgogol-r000083-validation-2026-12-25T0246Z.json`    | `fe1c9f5594f0d25c52d8199d4bda8ecefacc420cf8078800ec7e0baa89cb346b` |

## Known limitations and non-claims

- The full representative corpus was not executed. Cold execution is expected to be expensive and warm execution first requires a cold cache population.
- Warm full-corpus time is not yet measured. Per-chunk cache reads are parallel, but cross-chunk duplicate keys can still cause repeated remote cache lookups.
- The small 128+2 smoke corpus under-utilizes backend concurrency after the small chunk finishes. Async queueing/chunk scheduling may need redesign before production.
- The cache uses exact `unicode-identity-1` normalization. NFC/whitespace normalization is a future explicit contract decision because it changes cache identity and possibly linguistic semantics.
- Cache artifacts are deliberately retained beyond individual evaluations. Retention cleanup currently covers ephemeral inputs and evaluation evidence/metadata, not cache artifacts. Cache-key rotation deliberately orphans old artifacts; orphan garbage collection is not implemented.
- R2 object writes are application-immutable, but bucket-level lock/immutability enforcement is not yet enabled.
- The input bundle remains inline JSON; artifact/reference input bundles are not implemented.
- Runtime D1 schema bootstrap remains in use; explicit migration files/provisioning are still undecided.
- Remote failure injection, multi-consumer tenant isolation, full Workers Observability privacy review, Worker CPU-time/Workflow/D1/R2 cost modeling, and production numeric rate/capacity limits remain open.
- Production remains unapproved and untouched.
