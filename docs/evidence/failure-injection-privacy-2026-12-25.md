# Failure injection and retry-path privacy evidence — 2026-12-25

This document records controlled remote failure-injection evidence for Warpgogol Language Tools asynchronous evaluation retry, terminal failure classification, cleanup, and privacy behavior. It closes the previous remote failure-injection/retry-path evidence gap for the tested backend-failure classes. It is evidence, not production approval and not a complete observability privacy audit.

## Boundary

- Environment: isolated development at `dev.language.warpgogol.com` only.
- Production `language.warpgogol.com` was not provisioned or deployed.
- Werkstatt, client sites, DNS, npm publication, git remotes, and the legacy local LanguageTool container were not mutated.
- Probe artifacts under `artifacts/` are ignored local evidence and are mode `0600`; they are not committed. They contain synthetic canary digests/lengths, evaluation ids, counts, object metadata, and typed error metadata, but no raw synthetic plaintext, object bodies, raw observability payloads, Access secrets, or encryption keys.
- The existing isolated-dev input/cache encryption namespace was reused; no secret rotation occurred in this session.
- Workers Observability was queried only for the isolated-dev Worker and only for the bounded proof window. Raw query responses are not committed.

## Non-production failure-injection control

The product now has a deliberately narrow development-only fault-injection control at the Durable Object backend boundary:

- deployment-time binding: `LANGUAGE_TOOLS_DEV_FAILURE_INJECTION`;
- exact activation value: `ltfi-v1`;
- production configuration always evaluates the binding to the empty string, regardless of process environment;
- normal local/dev provisioning leaves the binding empty;
- malformed, expired, or absent markers never inject a fault.

The marker is carried only inside synthetic test plaintext. Its grammar is:

```text
ltfi1.<saturation|unavailable>.<expiry epoch milliseconds>.<32-128 lowercase hex chars>
```

The marker is self-expiring. `saturation` returns the same backend-boundary result as real concurrency saturation; `unavailable` returns the same backend-boundary result as backend failure. Because the injection occurs before normal concurrency admission in `LanguageToolBackend.proxyLanguageToolCheck`, the Worker/Workflow retry, error-classification, cleanup, cache, artifact, D1, and observability paths under test are the real product paths rather than mocked workflow branches.

Unit tests cover:

- exact activation-value matching and rejection of empty/generic/future activation values;
- active saturation and unavailable markers;
- expired, malformed, wrong-version, and short-token markers;
- ignoring an expired marker while using a later active marker.

Production deploy dry-run confirmed the production resource names and the empty injection/retention override bindings:

```text
env.EVALUATION_DB (language-tools-evaluations)
env.EVALUATION_ARTIFACTS (language-tools-artifacts)
env.LANGUAGE_TOOLS_DEV_FAILURE_INJECTION ("")
--dry-run: exiting now.
```

Artifact:

```text
artifacts/measurements/failure-injection-production-deploy-dry-run-20261225.txt
sha256: 349d8f4a7bccfe3ce0de6d3e4ff072d421f032dad610012a0890dd31aff74e02
mode: 0600
```

A repeatable remote-only harness was added as `scripts/probe-failure-injection-privacy.mjs` and exposed through `pnpm probe:failure-injection-privacy`. The harness:

1. requires `--mode remote`, an explicit isolated-dev base URL, and `--allow-remote-mutation`;
2. refuses any hostname other than `dev.language.warpgogol.com`;
3. refuses to start while any evaluation is queued or running;
4. uses synthetic plaintext canaries unique to each phase;
5. records a positive control proving that the scanner detects the exact canary and marker in the create request;
6. scans Workflow instance/attempt state, D1 evaluation rows, captured encrypted ephemeral artifacts, newly written cache artifacts, final evidence when present, and Workers Observability events;
7. scans for exact plaintext, the form-urlencoded plaintext encoding, the fault marker, the exact Access client secret, the exact input KEK, and the exact cache key;
8. writes only digests, lengths, counts, and surface metadata.

## Validation

Validation in the session worktree after the final fix:

```text
pnpm format:check   pass
pnpm build:check    pass
pnpm test           pass — 13 files / 87 tests
pnpm cf:build       pass
pnpm deploy:dry-run pass
pnpm provision:dev  pass in dry-run planning mode
```

## Failure-classification defect found and fixed

The first remote proof already showed clean privacy scans and correct transient retry behavior, but exposed a real failure-classification defect. Persistent injected backend unavailability produced three typed step failures, yet the terminal D1/API error was generic:

```text
evaluation_failed — Evaluation workflow failed without a typed error.
```

The cause was lossy error serialization across the Workflow step/engine/user boundaries. Custom `ServiceError` properties such as `code` and `retryable` did not reliably survive as live object identity or complete custom fields. The first corrective attempt encoded typed metadata into the error name. That made the step-attempt evidence typed, but the outer Workflow catch still did not receive the direct name shape because the outgoing boundary can flatten the custom name into the message as `<name>: <message>`.

The final fix in `packages/worker/src/lib/workflow-error.ts` therefore handles all of the following without propagating ordinary exception text:

- a live `ServiceError` instance;
- a structurally valid direct serialized service-error name/message shape;
- the flattened `Error` representation in which the reserved service-error name is embedded in the message;
- repeated consistent flattening;
- malformed, ambiguous, empty, overlong, or inconsistent shapes, which fail closed as generic `evaluation_failed`.

`ServiceError` names now encode only typed public metadata in the form:

```text
ServiceError:<code>:<retryable|terminal>
```

They do not contain plaintext, details, secrets, segment text, or arbitrary exception data. Ordinary `Error` messages are still never copied into D1/API failure metadata.

The two diagnostic failing summaries were preserved as evidence of the defect and iteration, not as passing proof:

```text
artifacts/measurements/failure-injection-classification-failure-initial-20261225.json
sha256: 7106cc5db33a13447b5d6fa6969ce24b3a20c7a9879dc1d512ba509017a540b8
mode: 0600

artifacts/measurements/failure-injection-classification-failure-second-20261225.json
sha256: 6c3e0e9fd291c568c57fba8142092f3a94e63f39c170a056dbd2bb30524ca435
mode: 0600
```

## Passing isolated-dev proof

The final passing run used worker version:

```text
d71f5330-cf05-45be-8375-2e8e2cc2cb6e
```

with `LANGUAGE_TOOLS_DEV_FAILURE_INJECTION` temporarily set to `ltfi-v1`, normal cron `17 3 * * *`, and normal empty retention overrides.

Run summary:

```text
runId:      5f3a2263-a373-4852-8983-9e91fdd81dd5
measuredAt: 2026-12-25T07:48:48.671Z
outcome:    pass
failures:   []
```

Passing evidence artifact:

```text
artifacts/measurements/failure-injection-privacy-remote-20261225T0748Z.json
sha256: 8f35a6e28324545e005c747e641947df2ad877858a1e80a2de7cd39c7ce57c52
mode: 0600
```

### Phase 1: transient saturation retry success

The first phase embedded a short-lived saturation marker in synthetic plaintext. The marker expired after the first backend-boundary failure, so the Workflow step retry then used the real backend successfully.

Observed lifecycle:

```text
evaluationId: eval_cb0b2753-1a9e-43d4-811e-d321c581a85e
createdAt:    2026-12-25T07:47:09.553Z
startedAt:    2026-12-25T07:47:11.443Z
completedAt:  2026-12-25T07:47:38.437Z
status:       succeeded
```

Workflow evidence:

- workflow status: `complete`;
- workflow success: `true`;
- analyze step: `analyze-input-chunk-000000-1`;
- attempts: `2`;
- failed attempts: `1`;
- final step success: `true`.

The failed attempt error was typed and contained no plaintext or marker:

```json
{
  "name": "ServiceError:rate_limited:retryable",
  "message": "Language backend concurrency limit is currently saturated."
}
```

Artifact outcomes:

- ephemeral input prefix objects remaining: `0`;
- encrypted chunk-result prefix objects remaining: `0`;
- final evidence object exists: `true`;
- newly written tenant cache artifacts in the phase window: `1`;
- scanned cache artifacts: `1`.

The probe captured and scanned encrypted source/control/chunk artifacts before cleanup:

```text
source-bundle bytes: 1999
control bytes:       2207
chunk bytes:         1191
```

### Phase 2: persistent backend-unavailable terminal failure

The second phase embedded a longer-lived unavailable marker, so all retry attempts failed at the same real backend boundary.

Observed lifecycle:

```text
evaluationId: eval_965f296d-5819-44a5-9dc0-c38915c6703a
createdAt:    2026-12-25T07:47:56.844Z
startedAt:    2026-12-25T07:47:58.608Z
completedAt:  2026-12-25T07:48:30.881Z
status:       failed
```

The terminal typed API/D1 error was correct:

```json
{
  "code": "backend_unavailable",
  "message": "Language backend request failed.",
  "retryable": true
}
```

Workflow evidence:

- workflow status: `errored`;
- workflow success: `false`;
- analyze step: `analyze-input-chunk-000000-1`;
- attempts: `3`;
- failed attempts: `3`;
- final step success: `false`.

This attempt count matches the configured retry limit of two plus the initial attempt. Every failed attempt error was typed as:

```json
{
  "name": "ServiceError:backend_unavailable:retryable",
  "message": "Language backend request failed."
}
```

Artifact outcomes:

- ephemeral input prefix objects remaining: `0`;
- encrypted chunk-result prefix objects remaining: `0`;
- final evidence object exists: `false`;
- newly written tenant cache artifacts in the phase window: `0`.

The probe again captured and scanned encrypted source/control/chunk artifacts before cleanup:

```text
source-bundle bytes: 2019
control bytes:       2211
chunk bytes:         1203
```

## Privacy scan results

Both positive controls detected exactly one exact plaintext hit and one marker hit in the in-memory create request. This makes the zero-hit durable-state scans meaningful rather than vacuous.

Scanned surfaces and results:

| surface                                | transient bytes | persistent bytes | exact plaintext | form-encoded plaintext | marker | exact secrets |
| -------------------------------------- | --------------: | ---------------: | --------------: | ---------------------: | -----: | ------------: |
| Workflow instance JSON                 |           6,003 |            5,265 |               0 |                      0 |      0 |             0 |
| Workflow step-attempt payloads         |             368 |              579 |               0 |                      0 |      0 |             0 |
| D1 evaluation row                      |           1,286 |            1,129 |               0 |                      0 |      0 |             0 |
| captured encrypted ephemeral artifacts |           5,397 |            5,433 |               0 |                      0 |      0 |             0 |
| newly written cache artifacts          |           8,940 |                0 |               0 |                      0 |      0 |             0 |
| final evidence object                  |          13,180 |           absent |               0 |                      0 |      0 |             0 |
| Workers Observability events           |         311,814 |      same window |               0 |                      0 |      0 |             0 |

Workers Observability coverage for the combined proof window `2026-12-25T07:47:00.419Z` through `2026-12-25T07:48:51.716Z`:

```text
events scanned: 80
event types:    fetch, jsrpc, workflow
bytes scanned:  311,814
```

The exact secret needles tested were:

- Access client secret;
- input KEK;
- cache key.

Total exact secret hits across all scanned surfaces: `0`.

The synthetic canary facts recorded in the proof artifact are digests and lengths only:

| phase                                  | plaintext length | plaintext sha256                                                   |
| -------------------------------------- | ---------------: | ------------------------------------------------------------------ |
| transient saturation retry success     |              457 | `6a17ffe09240621bb794a9111ca8ae47ebadc1052c3cd3173c9148ee9ac676c3` |
| persistent backend-unavailable failure |              462 | `c11f9eba644cbe1385e8f952bd504ee5682804f59b85a1b1cccf591e60a5b7c8` |

## Restoration of isolated development

Immediately after the passing proof, isolated dev was redeployed with the injection control empty. The restored deployment shows:

```text
env.LANGUAGE_TOOLS_DEV_FAILURE_INJECTION ("")
cron: 17 3 * * *
retention overrides: all empty
Current Version ID: ccf0064e-23bf-42e2-ad50-56c4e71dac1c
```

Authenticated health after restoration returned:

```json
{
  "restored": true,
  "productRevision": "ccf0064e-23bf-42e2-ad50-56c4e71dac1c",
  "backend": "warm",
  "status": "ok"
}
```

Thus the temporary `ltfi-v1` activation is not active after the proof. Normal isolated-dev provisioning remains non-injecting by default.

## Scope and remaining gaps

This evidence proves the tested backend-saturation retry path and backend-unavailable terminal path in isolated dev. It does not prove every possible R2/D1/Workflow/platform failure mode. The privacy scans are exact-substring scans over bounded evidence windows and captured artifacts; they are strong evidence for the synthetic canaries/secrets tested, but they are not a complete semantic plaintext audit, not a client IP/network metadata review, and not the final Workers Observability access/retention decision. Those remain separate production blockers.
