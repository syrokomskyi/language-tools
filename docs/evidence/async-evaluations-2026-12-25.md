# Async evaluations evidence — 2026-12-25

This document records the first conservative asynchronous evaluation slice for Warpgogol Language Tools. It is evidence, not a production approval.

## Boundary

- Environment: isolated development only, `dev.language.warpgogol.com`.
- Production `language.warpgogol.com` was not provisioned or deployed.
- Werkstatt, client sites, DNS, npm publication, git remotes, and the legacy local LanguageTool container were not mutated.
- The checked corpus was a small synthetic two-segment smoke input. It is a control-path proof, not a representative capacity measurement.

## Implemented slice

The session implements:

- typed `POST /v1/evaluations` creation and `GET /v1/evaluations/{evaluationId}` status/result retrieval;
- typed evaluation input bundles with corpus, editorial policy, baseline entries, editorial revision, coverage policy, limits, and idempotency keys;
- encrypted ephemeral input artifacts in R2:
  - versioned `v1.<base64>` 32-byte AES-GCM KEK material;
  - a random wrapped DEK per evaluation;
  - AES-GCM payload encryption;
  - evaluation id and input digest bound as authenticated associated data;
- plaintext exclusion from D1 rows, Workflow parameters, Workflow step outputs, and Workflow return output;
- Workflow execution through the `EvaluationWorkflow` export;
- D1 lifecycle metadata and application-immutable R2 evidence artifacts (unique write-once keys; no bucket-lock enforcement yet);
- deterministic input, corpus, policy, baseline, and evidence SHA-256 digests;
- tenant-scoped stable finding fingerprints;
- editorial `allowTerms` and `disabledRules` suppression;
- baseline new/matched/stale diffing;
- coverage facts and fail-closed coverage violations;
- mechanical fail-closed verdicts;
- bounded segment-atomic fan-out with concurrency 2;
- idempotent create replay and conflict detection;
- exact consumer-scoped status/result lookup checks;
- scheduled retention cleanup:
  - active evaluations older than 24 hours are marked `evaluation_timeout`;
  - encrypted input artifacts older than 24 hours are deleted;
  - evidence artifacts and D1 metadata older than 365 days are deleted;
- safe structured retention counts without plaintext;
- minimized Workflow parameters: only the evaluation id is passed to the Workflow instance; all other metadata is re-read from D1 inside steps;
- explicit RPC stub disposal and per-isolate caching of the idempotent local D1 schema bootstrap.

The cache remains deliberately disabled. The capability revision remains `languagetool-6.8+e807fcde.secoverlay-1.segment-atomic-1.no-cache-1`; it must not change until the segment-atomic cache contract is implemented and verified.

## Local verification

The session worktree passed:

```text
pnpm format:check  pass
pnpm test          pass — 7 files / 37 tests
pnpm build:check   pass
pnpm deploy:dry-run pass
```

The unit/integration-style tests cover:

- AES-GCM round trip, wrong KEK, wrong evaluation id, wrong digest, and malformed envelopes;
- canonical JSON stability;
- typed create parsing and typed evaluation limits;
- coverage expiry/missing-policy behavior;
- editorial suppression ordering;
- baseline diff and fail-closed verdict behavior;
- bounded findings behavior;
- retention object age selection and metadata deletion cutoffs;
- evaluation coverage document identity preservation;
- contradictory disabled-rule scope rejection;
- duplicate document/segment identity rejection.

A real local `cf dev` smoke also completed before the hardening passes:

- `POST /v1/evaluations` returned `202`;
- the Workflow instance reached `complete`;
- D1 reached `succeeded`;
- the encrypted input object was deleted;
- the evidence object remained in R2;
- real LanguageTool 6.8 returned `UPPERCASE_SENTENCE_START` for German text;
- the Uzbek island remained honestly uncovered without a coverage violation because an unexpired `allow-uncovered` policy was present.

After that smoke, local development key handling was made explicit: `pnpm dev` materializes a random local-only v1 input KEK in gitignored `packages/worker/.dev.vars` with mode `0600` when no valid key is supplied. File creation, key presence, mode, and gitignore coverage were verified; the key value was not printed.

## Isolated-dev deployment

Final current development deployment:

```text
worker version: 20612ca0-d3fa-4361-a985-691351fac7c4
workflow:       language-tools-dev-evaluations
D1:             language-tools-dev-evaluations
R2:             language-tools-dev-artifacts
cron:           17 3 * * *
```

The full asynchronous smoke below ran on immediate predecessor `e6783aeb-dbce-432f-932b-70c4ba40b05f`. The only later code change was typed duplicate document/segment-id validation. The final deployment was verified remotely without waking the container: authenticated health reported product revision `20612ca0-d3fa-4361-a985-691351fac7c4` with backend mode `standby`, and a duplicate-segment evaluation request failed closed as typed HTTP `400` / `invalid_request` before input storage or Workflow creation.

Provisioning reused the existing isolated-dev Access service token/policy/application and the local gitignored `dev-worker-secrets.env` artifact. The input KEK secret itself was uploaded through `cf deploy --secrets-file` and was not printed or committed.

Deployment verification passed:

- public `/`: reachable;
- unauthenticated `/v1/health`: HTTP `401`;
- authenticated `/v1/health`: HTTP `200`.

## Final remote smoke

Final evaluation:

```text
evaluationId:  eval_55eef336-bb0d-4ad6-9ec3-e54c88382995
createdAt:     2026-12-25T00:35:51.412Z
startedAt:     2026-12-25T00:35:53.356Z
completedAt:   2026-12-25T00:35:55.328Z
bundle digest: sha256:a2c59bb820ba5df150a7a55073c7bc7fd834b9fea20cd155574d311ed03f8bdd
evidenceRef:   sha256:db9a275163bb834733cd1f0ffa7fc44628b9ba2589661c41eadeedbc2109bc20
status:        succeeded
```

Observed behavior:

- German segment `s1` was checked by the real remote LanguageTool 6.8 backend;
- Uzbek segment `s2` was unsupported, checked=false, and covered by the smoke policy;
- coverage facts preserved both `documentId` and `segmentId` through the public API;
- one real finding was returned: `UPPERCASE_SENTENCE_START`, matched text `das`, replacement `Das`;
- verdict was `fail-closed` because the baseline was empty and the finding was new;
- cache status was `disabled` with zero hits/misses;
- result provenance contained product revision `e6783aeb-dbce-432f-932b-70c4ba40b05f`.

Idempotency behavior on the final revision:

- repeating the same create request returned HTTP `200` with the same evaluation id and status `succeeded`;
- reusing the same idempotency key with a changed payload returned typed HTTP `409` / `idempotency_conflict` in the preceding final-contract smoke;
- requesting a random evaluation id returned HTTP `404`;
- unauthenticated create returned HTTP `401` at the Access edge.

## Workflow privacy evidence

The final remote Workflow instance was inspected through the Cloudflare API.

Workflow parameters were exactly:

```json
{
  "evaluationId": "eval_55eef336-bb0d-4ad6-9ec3-e54c88382995"
}
```

The Workflow return output contained only:

```json
{
  "evaluationId": "eval_55eef336-bb0d-4ad6-9ec3-e54c88382995",
  "status": "succeeded",
  "evidenceRef": "sha256:db9a275163bb834733cd1f0ffa7fc44628b9ba2589661c41eadeedbc2109bc20"
}
```

The analysis step output contained only the evidence digest, mechanical verdict counts, finding count, and coverage-violation count. It did not contain corpus text, document text, matched text, artifact plaintext, the input KEK, or the encrypted input envelope.

## Storage privacy evidence

After the final smoke:

- `input/evaluations/` in R2 listed zero objects;
- `results/evaluations/eval_55eef336-bb0d-4ad6-9ec3-e54c88382995.json` existed with schema/sha256 custom metadata;
- D1 rows contained lifecycle metadata, artifact keys, digests, sizes, counts, and error metadata, but no corpus plaintext;
- workflow state did not duplicate tenant or service-token identity metadata after the minimization pass.

Durable evidence artifacts intentionally contain bounded finding evidence. `standard` detail includes exact matched substrings bounded by the existing 256-code-point rule. `minimal` removes exact matched text; `diagnostic` retains it and adds timing/backend diagnostics. Input plaintext is not stored in the result artifact as corpus text.

## Retention status

Retention cleanup is implemented and deployed on the daily schedule `17 3 * * *`, but no scheduled production-shaped run has been observed yet. The retention code is unit-tested with fixed clock/object-age fixtures. Therefore retention is currently implementation-plus-unit evidence, not operational cron evidence.

## Scale-to-zero status

Container scale-to-zero remains a required product property because `standard-2` memory allocation is cost-sensitive. After the successful final async smoke on `e6783aeb-dbce-432f-932b-70c4ba40b05f`, the backend-backed evaluation completed at `2026-12-25T00:35:55.328Z`. Cloudflare container instance `27463dbd242b` transitioned to `stopped` at `2026-12-25T00:43:28.216Z`, approximately `452.888` seconds later.

That delay closely matches the earlier platform-kernel measurement (`450.741` seconds) and is consistent with the configured five-minute inactivity timeout plus Durable Object eviction/runtime transition latency. This is one additional isolated-dev observation, not a percentile or production SLO. It does show that the async/RPC-disposal implementation did not obviously pin the container always-on. No application-owned alarm/destroy fallback was added in this slice.

## Known limitations and non-claims

- No representative Werkstatt corpus has been run through this async API; the smoke input is tiny and synthetic.
- No segment-atomic cache exists yet.
- No chunked/full-corpus execution exists yet.
- `semanticDiff` remains `not-requested`.
- Current typed evaluation limits are conservative: 64 documents, 512 segments, 256k total characters, 4k characters per segment, 1 MiB payload, and 5k findings.
- The input bundle is inline JSON. Artifact/reference input for very large corpora is not implemented.
- Runtime D1 schema bootstrap is idempotent and cached per isolate, but explicit migration files/provisioning are still undecided.
- Remote failure injection was not performed; failure deletion is implemented and unit-reviewable but not proven by a remote backend outage.
- Multi-consumer tenant isolation was code-inspected and exact-consumer negative lookup was smoke-tested with one token; distinct service-token consumers were not provisioned.
- Workers Observability privacy/retention and client IP/network metadata policy remain unresolved.
- Worker CPU-time, Workflow step cost, D1/R2 operation cost, and production numeric capacity/rate limits are not finalized.
- The deployed cron retention path has not yet executed operationally.
- Production remains unapproved and untouched.
