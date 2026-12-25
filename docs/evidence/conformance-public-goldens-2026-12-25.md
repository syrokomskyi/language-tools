# Public golden conformance evidence — 2026-12-25

Status: **public synthetic golden evidence only; languages remain `supported`, not `verified`.**

This document records the first public synthetic conformance corpus and harness for `de`, `uk`, and `ru`, and the isolated-dev run that validates them against the deployed Language Tools API.

It does not claim private Warpgogol-domain conformance, and it does not upgrade any language to `verified`.

## Boundary

- Environment mutated remotely: isolated development only at `dev.language.warpgogol.com`.
- Production was not deployed or mutated in this lane.
- Werkstatt, client sites, npm publication, git push, and the legacy local LanguageTool container were not mutated.
- All fixture text is synthetic and operator-approved for public repository use. No real client corpus is copied into the repository.
- Evidence artifacts under `artifacts/measurements/` are ignored local evidence with mode `0600`; they contain resource/version facts and case results, but no Access secret or encryption-key value.

## Fixture corpus

The checked-in corpus is:

```text
fixtures/conformance/public-goldens-v1.json
schema:      language-tools/conformance-fixture@1
revision:    public-goldens-v1
provenance:  synthetic operator-approved public fixtures; no client corpus
```

It contains 15 cases:

| Language | Spelling | Grammar | Punctuation | Style/redundancy | Clean control |
| -------- | -------: | ------: | ----------: | ---------------: | ------------: |
| `de`     |        1 |       1 |           1 |                1 |             1 |
| `uk`     |        1 |       1 |           1 |                1 |             1 |
| `ru`     |        1 |       1 |           1 |                1 |             1 |

Each positive case pins the expected rule id, code-unit offset, length, and matched text. Each clean control expects zero findings. The corpus intentionally does not claim exhaustive rule coverage.

The corpus is pinned to capability revision:

```text
languagetool-6.8+e807fcde.secoverlay-1.segment-atomic-1.cache-2
```

The harness refuses to run when the target capability revision differs. This prevents stale public goldens from silently validating a changed backend.

## Harness

The typed harness is:

```text
scripts/probe-conformance.mjs
pnpm probe:conformance -- --base-url <url> --output <report.json>
```

It validates:

- typed `language-tools/check-response@1`;
- expected tenant namespace and document identity;
- expected coverage status and per-segment capability status;
- that the segment was checked;
- exact expected rule id, offset, length, and matched text;
- zero unexpected findings;
- zero findings for clean controls;
- target capability revision equality with the corpus;
- that each modeled conformance language is present in `/v1/capabilities` with `supported` or `verified` status and `publicGoldens: "pass"`.

Unit coverage proves corpus parsing, exact-finding matching, missing-finding failure, clean-control failure, identity drift failure, and capability-revision-gated public-golden evidence.

## Isolated-dev deployment

Before the final conformance run, the conformance-aligned capabilities document was deployed to isolated dev:

```text
deployment version: 793da3aa-fb94-4e64-a5da-22f6b8d0064a
```

Provisioning reused the existing development Access chain, worker secrets, D1 database, and migrations. The D1 preservation check remained `pass`:

```text
evaluations:                42 -> 42
evaluation_input_artifacts: 13 -> 13
d1Migrations:               already-current
deployment:                 deployed
verification:               pass
```

Authenticated capabilities then reported, for `uk`, `de`, and `ru`:

```text
status:             supported
publicGoldens:      pass
privateConformance: not-run
```

`uz` remains `unsupported` with `publicGoldens: "not-run"` and `privateConformance: "not-applicable"`.

## Final conformance run

The final run used the deployed isolated-dev API and the public-goldens tenant namespace:

```text
target:   https://dev.language.warpgogol.com
tenant:   language-tools-conformance-public-goldens
auth:     configured
corpus:   public-goldens-v1
platform: 793da3aa-fb94-4e64-a5da-22f6b8d0064a / languagetool-6.8+e807fcde.secoverlay-1.segment-atomic-1.cache-2
```

Result:

```text
cases:  15
passed: 15
failed:  0
```

By dimension:

```text
spelling:    3/3 pass
grammar:     3/3 pass
punctuation: 3/3 pass
style:       3/3 pass
clean:       3/3 pass
```

By language:

```text
de: 5/5 pass
uk: 5/5 pass
ru: 5/5 pass
```

## Capability interpretation

The public golden suite now passes, but the language capability matrix remains honest:

- `uk`, `de`, and `ru` remain `supported`, not `verified`;
- `verified` still requires applicable private Warpgogol-domain conformance evidence;
- `uz` remains explicitly unsupported;
- the public goldens prove selected synthetic spelling, grammar, punctuation, redundancy/style, and clean-control behavior, not exhaustive linguistic quality.

The `style` fixtures use backend word-repeat/redundancy rules. The backend reports some of these rules with category/type `other`; the fixture dimension is the product-level conformance dimension, not a claim that the backend category label is `style`.

## Evidence artifacts

| Artifact                                                                  | SHA-256                                                            |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `artifacts/measurements/conformance-public-goldens-20261225t2252z.json`   | `4b7524522d9cbc46ee17777208cb5869e66920933b4380b2f65087e9dd2484b4` |
| `artifacts/measurements/conformance-dev-capabilities-20261225t2252z.json` | `3d2af485e51f97e67db7da4acb252d026f0eb4e51c0fcc0a507c0bcfa6c20113` |
| `artifacts/measurements/conformance-dev-deploy-20261226t0000z.log`        | `85357d98be14b05d801d314e306fcbd600dc865ece77226594fd32e8d85b9111` |

## Validation

Validation in the session worktree after implementation:

```text
pnpm format:check   pass
pnpm build:check    pass
pnpm test           pass — 16 files / 110 tests
pnpm cf:build       pass
pnpm deploy:dry-run pass
pnpm provision:dev  pass in dry-run planning mode
```

## Remaining limits

- Private Warpgogol-domain conformance remains not run.
- No language is upgraded to `verified`.
- The corpus is small and synthetic; it is not a full linguistic quality benchmark.
- Backend rule changes that alter the pinned capability revision require corpus re-approval and a new harness run before public-golden evidence can again report `pass`.
- Production rate/metering/circuit-breaker policy, cache-orphan lifecycle doctrine, observability privacy policy, shadow migration, and consumer cutover remain open.
