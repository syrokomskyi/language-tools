# Artifact input bundle evidence — 2026-12-25

This document records the artifact/reference input-bundle transport implementation, local lifecycle/privacy validation, and isolated-development deployment evidence for Warpgogol Language Tools. It is evidence, not a production approval.

## Boundary

- Environment: local `cf dev` plus isolated development at `dev.language.warpgogol.com`.
- Production `language.warpgogol.com` was not provisioned or deployed.
- Werkstatt, client sites, DNS, npm publication, git remotes, and the legacy local LanguageTool container were not mutated.
- Measurement artifacts under `artifacts/` are ignored local evidence. Create-request artifacts contain plaintext and are mode `0600`; they are not committed. Secret-bearing provisioning artifacts are also mode `0600` and were never printed.
- The isolated-dev Worker input/cache secrets were regenerated during this fresh session deployment because the session worktree did not initially contain the canonical ignored dev-secret artifact. This rotates only the isolated-dev encryption/cache namespace; it does not affect production. Existing dev cache objects become unreachable by design and are not rewritten. A post-deployment D1 status count showed only succeeded evaluation rows and no queued/running rows.

## Implemented transport contract

The product now exposes two evaluation input transports under the same typed v1 contract:

1. compatibility inline transport: `POST /v1/evaluations` embeds `inputBundle` directly;
2. artifact/reference transport:
   - `POST /v1/evaluation-input-artifacts` accepts a typed `language-tools/evaluation-input-artifact-create@1` request;
   - the Worker validates the typed bundle and evaluation limits, canonicalizes the typed object, computes bundle/corpus/policy/baseline SHA-256 digests, encrypts the complete canonical bundle as `language-tools/encrypted-input-bundle@1`, stores it in R2, and records tenant-scoped metadata in D1;
   - the response returns `artifactId`, expiry, canonical digests, counts, canonical input bytes, and `inputBundleRef`;
   - `POST /v1/evaluations` then requires exactly one of `inputBundle` or `inputBundleRef`; reference creation carries only the artifact id and canonical bundle digest rather than plaintext input.

Artifact semantics are deliberately one-shot:

- artifacts expire after one day;
- an artifact reference can be consumed by at most one evaluation;
- workflow preparation decrypts and revalidates the bundle, writes the existing encrypted control/chunk artifacts, deletes the sealed source object, and preserves the D1 audit row as `consumed` with `deleted_at` set;
- repeating the same evaluation creation with the same evaluation idempotency key returns the original evaluation, including if a semantically identical bundle was uploaded as a different artifact id;
- deliberately reusing a consumed artifact reference for a new evaluation fails closed as typed `409 input_artifact_already_consumed`;
- missing/cross-tenant references are indistinguishable typed `404 input_artifact_not_found`;
- digest mismatch is typed `409 input_bundle_digest_mismatch`;
- expired or otherwise unavailable artifacts fail closed with typed `410` errors;
- artifact upload itself is idempotent under its own optional idempotency key, with typed `409 idempotency_conflict` for conflicting reuse.

Evaluation semantics are intentionally transport-independent. The evaluation idempotency digest is computed from schema, tenant namespace, detail level, canonical input-bundle digest, client metadata, and idempotency key — not from whether the bundle arrived inline or by reference.

## Local validation

Validation in the session worktree before deployment:

```text
pnpm format:check   pass
pnpm build:check    pass
pnpm test           pass — 10 files / 63 tests
pnpm cf:build       pass
pnpm deploy:dry-run pass
pnpm provision:dev  pass in dry-run planning mode
```

### Tiny end-to-end artifact evaluation

A one-segment German evaluation was submitted locally through the artifact transport:

```text
evaluationId: eval_b3d90285-dbfb-4a08-add6-b2bd7334e08a
artifactId:   inb_80a7a757-9bd7-42cb-ad24-47e4989f9baa
status:       succeeded
createdAt:    2026-12-25T05:24:14.214Z
completedAt:  2026-12-25T05:24:45.791Z
server elapsed: 31.577s
findings:     3
cache:        0 hits / 1 miss
```

Client-observed request timings on localhost:

| operation                                      | elapsed  |
| ---------------------------------------------- | -------- |
| upload tiny artifact                           | `0.457s` |
| create evaluation from tiny artifact reference | `0.239s` |

The same bundle was then submitted through compatibility inline transport with a distinct evaluation idempotency key. It succeeded in `0.247s` server time because the first evaluation had already populated the exact segment cache entry. Cache counters therefore differed as expected. Semantic core evidence — schema, detail level, tenant, canonical input digests, provenance, coverage, findings, baseline diff, semantic diff, verdict, and errors — was exactly equal between inline and artifact transports.

### Large-ish stratified end-to-end evaluation

A 945-segment stratified Werkstatt sample was compacted and submitted locally through artifact transport:

```text
evaluationId: eval_ed851050-ea45-4694-bad9-fe3536c84db6
artifactId:   inb_3d749f96-18ed-47cd-b282-62e0112f396a
documents:    112
segments:     945
characters:   29,598
canonical input bytes: 170,314
status:       succeeded
createdAt:    2026-12-25T05:26:27.006Z
completedAt:  2026-12-25T05:28:03.074Z
server elapsed: 96.068s
findings:     68
cache:        409 hits / 528 misses
cache write/invalid/lookup failures: 0 / 0 / 0
```

The measurement request artifact is ignored local plaintext evidence:

```text
artifacts/measurements/artifact-reference-stratified-create.json
sha256: 6a68268811977c41298847b34d5fc30904d6d6c103060748d7724ad7c6dce703
bytes: 170,573
mode: 0600
```

Client-observed localhost timings:

| operation                                              | elapsed  |
| ------------------------------------------------------ | -------- |
| upload 170 KiB artifact                                | `0.098s` |
| create evaluation from compact reference (`407` bytes) | `0.086s` |

The important structural difference is not the absolute localhost latency. It is that evaluation-create acceptance no longer performs plaintext chunking, per-chunk encryption, or per-chunk R2 fan-out. Those operations moved into asynchronous Workflow preparation, where they are retryable and do not occupy the client-facing create request.

### Representative-corpus artifact upload probe

The full representative corpus shape was uploaded locally as an artifact without starting a full evaluation:

```text
request bytes:       4,833,428
canonical input bytes: 4,833,198
documents:           113
segments:            28,340
characters:          846,789
HTTP status:         201
client-observed upload elapsed: 0.364s
```

This is a local single sample, not a production latency target. It demonstrates that the typed 8 MiB-cap artifact path accepts the representative input shape and that whole-bundle validation/canonicalization/encryption is not the dominant former cost. The former representative inline create spent about `21.5–21.8s` synchronously, dominated by encrypted fan-out of 222 internal chunks. In the new architecture that fan-out happens inside the asynchronous Workflow after acceptance.

### Idempotency and failure semantics

Observed local API outcomes:

| case                                                                                 | result                                     |
| ------------------------------------------------------------------------------------ | ------------------------------------------ |
| artifact upload replay with same key and same canonical request                      | HTTP `200`, same artifact id               |
| artifact upload replay with same key and changed bundle                              | HTTP `409 idempotency_conflict`            |
| evaluation replay with same evaluation key, same digest, but a different artifact id | HTTP `200`, original evaluation id         |
| wrong bundle digest for an existing artifact                                         | HTTP `409 input_bundle_digest_mismatch`    |
| reuse of an artifact already consumed by another evaluation                          | HTTP `409 input_artifact_already_consumed` |
| reuse of an artifact deleted after consumption by an older build                     | HTTP `410 input_artifact_unavailable`      |
| missing artifact id                                                                  | HTTP `404 input_artifact_not_found`        |
| cross-tenant reference to an existing artifact id                                    | HTTP `404 input_artifact_not_found`        |
| expired artifact fixture                                                             | HTTP `410 input_artifact_expired`          |

The cross-tenant case intentionally uses the same not-found surface as a missing artifact rather than disclosing artifact existence across tenant scopes.

### Artifact lifecycle and plaintext controls

Local emulator state was inspected after the tiny, inline, and stratified evaluations:

- no R2 objects remained under the completed evaluations' `input/evaluations/<evaluationId>/` prefixes;
- no R2 chunk-result objects remained under `results/evaluations/<evaluationId>/chunks/`;
- the consumed tiny and stratified artifact objects were deleted from R2;
- consumed artifact D1 rows retained their `consumed_evaluation_id` audit binding;
- the current implementation preserves status `consumed` while setting `deleted_at`; rows deleted before that refinement had status `deleted`, which remains a valid historical lifecycle state;
- intentionally never-consumed upload probes remained sealed and encrypted, as expected.

Plaintext scans were byte scans over local D1, Workflow durable state, and local Workers Observability state. They used exact full segment text for all tested segments with length at least eight characters and printed only counts:

| scan surface           | files | bytes     | tested plaintexts | exact hits |
| ---------------------- | ----: | --------- | ----------------: | ---------: |
| D1                     |     4 | 90,192    |               599 |          0 |
| Workflow durable state |    15 | 1,642,960 |               599 |          0 |
| Workers Observability  |     6 | 8,503,216 |               599 |          0 |

The sealed representative-corpus artifact was also scanned as an encrypted R2 blob. Exact full segment plaintexts from 15,589 corpus segments with length at least 12 characters were tested:

```text
encrypted blob size: 6,444,634 bytes
exact plaintext hits: 0
```

Immutable final evidence artifacts were not treated as ephemeral-input violations: they are the intended retained evaluation output and may contain bounded matched substrings. The scan boundary here is input plaintext in Workflow/D1/sealed-input artifacts.

## Isolated-development deployment

The implementation was deployed only to isolated development through the normal provisioning path:

```text
pnpm provision:dev -- --apply
```

Result:

```text
Worker version: a3f7f22b-bb94-4702-8ace-f86c32f57f5f
hostname:       dev.language.warpgogol.com
D1 binding:     language-tools-dev-evaluations
R2 binding:     language-tools-dev-artifacts
Workflow:       language-tools-dev-evaluations
cron:           17 3 * * *
```

Provisioning results:

- Access service token, policy, and application: unchanged;
- Worker deployment: applied;
- public landing: `200`;
- unauthenticated `/v1` probe: `401`;
- authenticated health after deployment: `200`, backend `standby`, product revision `a3f7f22b-bb94-4702-8ace-f86c32f57f5f`;
- authenticated verification in the provisioning script itself was partial because the fresh session worktree did not contain the pre-existing service-token secret artifact; the secret artifact was then copied locally from the primary ignored dev artifact with mode `0600` and used without printing it.

### Isolated-dev artifact evaluation smoke

A one-segment artifact-transport evaluation was executed remotely:

```text
evaluationId: eval_37a87e31-27a4-478d-ae53-785c33b27e95
artifactId:   inb_5c3777b6-bfb2-4067-b904-6ec3a5f68952
status:       succeeded
createdAt:    2026-12-25T05:34:28.566Z
completedAt:  2026-12-25T05:34:48.837Z
server elapsed: 20.271s
runner elapsed: 23.074s
findings:     3
cache:        0 hits / 1 miss
evidenceRef:  sha256:a3a6534fd9e8b99aed75b152b42103dc517957202db069c9de40f17afe6e551d
```

Client-observed remote request timings:

| operation                                 | elapsed  |
| ----------------------------------------- | -------- |
| upload tiny artifact                      | `0.830s` |
| create evaluation from artifact reference | `0.573s` |

These timings include normal client/network/Access latency and are not meaningful throughput measurements. They demonstrate that reference creation is a compact control-plane operation.

Remote lifecycle verification used read-only Cloudflare API queries:

- D1 artifact row: status `consumed`, `deleted_at` set, `consumed_evaluation_id` equal to the evaluation id;
- D1 evaluation row: status `succeeded`, no error code;
- R2 listing for `input/artifacts/inb_5c3777b6-bfb2-4067-b904-6ec3a5f68952`: empty;
- R2 listing for `input/evaluations/eval_37a87e31-27a4-478d-ae53-785c33b27e95`: empty;
- R2 final evidence object exists at `results/evaluations/eval_37a87e31-27a4-478d-ae53-785c33b27e95.json`, size 2,898 bytes, schema `language-tools/evaluation-evidence@1`, SHA-256 matching the status evidence reference.

Scale-to-zero remained intact after the remote smoke. The container instance transitioned to `stopped` at `2026-12-25T05:42:11.064Z`; a read-only live-usage check at `2026-12-25T05:43:44Z` reported zero instances, zero vCPU, zero memory, and zero disk. This is consistent with the configured five-minute inactivity timeout plus runtime eviction latency, not a new percentile measurement.

## Interpretation and remaining gaps

This slice closes the specific production prerequisite that synchronous evaluation-create acceptance must not perform encrypted fan-out of hundreds of input chunks. It does not make large evaluations cheap or production-ready by itself:

- artifact upload is still a synchronous whole-bundle operation bounded by the typed 8 MiB cap;
- the one-day artifact lifetime is an upload/evaluation handoff lifetime, not a long-lived corpus store;
- no remote full-corpus artifact-transport evaluation was run in this session; remote end-to-end evidence is intentionally a one-segment smoke, while large-ish end-to-end evidence is local;
- the isolated-dev cache namespace was reset by the fresh dev cache key, so prior dev cache-hit measurements are not continuity evidence for this deployment;
- retention deletion efficacy for naturally expired artifacts, remote failure injection, backend-aware admission/queueing, warm-cache access optimization, observability privacy, and explicit D1 migration decisions remain open production blockers;
- production remains unapproved and untouched.
