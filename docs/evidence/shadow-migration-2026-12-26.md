# Shadow migration enablement evidence — 2026-12-26

Status: **product-side shadow-migration enablement evidence; not consumer cutover approval.**

This document records the versioned migration contracts, shared fingerprint/digest helpers, reference Werkstatt baseline re-key probe, representative reconciliation output, and end-to-end isolated-development evaluation of the adapted input bundle.

It does not mutate Werkstatt, does not publish `@warpgogol/language-tools`, does not cut over any consumer, and does not operator-approve the classified semantic or coverage differences.

## Boundary

- Environment read/mutated: isolated development only at `dev.language.warpgogol.com`.
- Production `language.warpgogol.com` was not deployed or mutated in this lane.
- Werkstatt and client sites were not mutated. The legacy grammar baseline/config were read from the read-only `systems-cache/warpgogol` mirror.
- The legacy local LanguageTool container was not stopped, started, reconfigured, or otherwise mutated.
- No git remote push and no npm publication was performed.
- The full Werkstatt input-bundle adapter remains future Werkstatt-side work because Werkstatt must consume the published typed package and publication is a separate operator approval. This lane implements only the product-side contracts/helpers/reference probe that make that adapter auditable.
- Local measurement artifacts under `artifacts/` are ignored evidence. Artifacts containing input plaintext or plaintext-derived findings are mode `0600` and are not committed.
- The reconciliation report and exception ledger are plaintext-minimized: they contain counts, schema facts, artifact digests, rule/language identifiers, document/segment identity labels, fingerprints, and key digests, but no matched text, finding messages, replacements, sentences, or corpus text.

## Implemented product-side surface

The typed package now exports the canonical helper surface used by the Worker and by migration tooling:

- `canonicalJson` and `sha256Hex` for exact contract digest semantics;
- `inputBundleCounts` and `summarizeEvaluationInputBundle` for canonical bundle/corpus/policy/baseline digests and input counts;
- `computeFindingFingerprint` for the versioned `language-tools/finding@1` fingerprint form.

The Worker no longer carries independent copies of those algorithms. It imports the same package helpers for input canonicalization/digests and finding fingerprints. This is a behavior-preserving refactor proven mechanically by fingerprint reproduction below.

The package also carries two versioned plaintext-minimized migration evidence contracts:

- `language-tools/shadow-reconciliation-report@1` classifies shadow differences as `identical`, `expected-semantic-diff`, `unexplained-diff`, or `coverage-delta`;
- `language-tools/migration-exception-ledger@1` records non-mechanical migration exceptions with source digest, evidence references, owner, creation time, expiry, review cadence, and lowercase-kebab reason class.

The reference probe is:

```text
scripts/probe-shadow-migration.mjs
pnpm probe:shadow-migration -- ...
```

It validates typed input/evidence contracts, refuses cross-artifact reconciliation when the input digest does not match the evidence, validates corpus projection preservation, reproduces every evidence fingerprint with the exported helper, re-keys only deterministic legacy baseline entries, emits a typed evaluation-input-artifact create request ready for upload, and fails closed for operator-review classes.

## Identity and re-key design

The reference identity strategy is:

```text
documentId = Werkstatt route
segmentId  = legacy structural element path
```

For the representative corpus this identity needs no invented ordinal or hash identity:

```text
documents:              113
segments:               28,340
characters:             846,789
identity issues:        0
maximum documentId:     41 chars
maximum segment path:   142 chars
```

The probe removes only non-semantic `locator` metadata after using its label as the adapted `segmentId`; document language, segment language, text, and kind are preserved exactly.

Legacy baseline semantics are set-valued, not occurrence-valued. A legacy key contains route, language, path, rule id, and matched text but no offset. Werkstatt's baseline lookup is a set membership test, so one key suppresses every repeated identical occurrence in the same segment. Consequently, when a deterministic key matches multiple offsets in the shadow evidence, re-keying all matching fingerprints is the exact mechanical preservation of legacy behavior rather than an ambiguous rewrite.

Positional fallback remains deliberately narrower than legacy runtime behavior. Positional ambiguity is checked before semantic-diff classification: even when a finding belongs to a documented LanguageTool 6.8 rule class, an ambiguous positional baseline candidate keeps it fail-closed as unresolved identity rather than silently treating it as a new semantic difference:

- exact keys are preferred;
- positional keys strip `:N` position suffixes exactly like Werkstatt;
- positional re-key is accepted only when the positional baseline key does not collapse multiple distinct legacy baseline identities and the shadow findings for that positional key collapse to one distinct exact finding identity;
- otherwise the entry enters the exception ledger instead of being silently rewritten.

Legacy `ignoreWords` are converted to exact-match editorial-policy `allowTerms`. Baseline entries already covered by those terms are not copied into the new baseline as duplicate permanent debt; they enter the migration exception ledger as `legacy-ignoreword-covered` redundant entries. The adapted policy has 110 allow terms, zero disabled rules, and four explicit coverage rules. `de` and `uk` use `allow-spell-only`, which admits the current `supported` capability floor; `en` and `zxx` use time-limited `allow-uncovered` allowances expiring `2027-03-26T00:00:00.000Z` for measurement only.

Reference fingerprints are scoped to the measurement Access consumer and tenant namespace. The report and ledger therefore carry `accessConsumerDigest` `sha256:cacb61be5538aecdf35cbef5cd0ccd6c62522674b2420a8d223b62cab5fcdf07` rather than the raw consumer identifier. The fingerprints are valid for this proof, but a real consumer migration must re-key from fingerprints returned by that consumer's own shadow evaluation. The adapted artifact request is reference migration evidence, not production migration or consumer-cutover authorization.

## Private inputs

| Input                         | Source                                                                                       | SHA-256                                                            |
| ----------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Representative create request | prior measurement archive `language-tools-werkstatt-warpgogol-r000083-full-warm-create.json` | `c90fe66c5eeb166b3ef34cbce98027db95845c88ca18cb865a3b7fec9e553a8c` |
| Warm evaluation evidence      | isolated-dev evidence for `eval_2b6db37d-37b9-4fa6-8863-1b42fe012dd3`                        | `0d5199b37642a46cc1c081a5c845394b82db143e982779bcefb55ac7670d948d` |
| Legacy grammar baseline       | `systems-cache/warpgogol/.author/grammar-baseline.yaml`                                      | `25c2c7696438156b56a0753da2bd3e2c3c3dbcee45d83bbb38f1cbac59a77f01` |
| Legacy grammar config         | `systems-cache/warpgogol/.author/grammar.yaml`                                               | `d1006eb383af922076cf2849495b3d39a542be8e29611d4d96eda4a38713fa0c` |

The source evidence shape is:

```text
evaluationId:        eval_2b6db37d-37b9-4fa6-8863-1b42fe012dd3
tenant:              warpgogol-measurement
detail level:        minimal
findings:            3,163
coverage facts:      28,340
coverage violations: 0
capabilityRevision:  languagetool-6.8+e807fcde.secoverlay-1.segment-atomic-1.cache-2
```

## Reference reconciliation result

Canonical adapted input digests:

```text
bundle:   sha256:42800cbb688ca7586be0bc10ae30d0201169698b081698061ca2179a17f6d804
corpus:   sha256:3af2edf80849c1f40b6c1929ddd1d0b10cd39966708de076e62fa22aa8de16c4
policy:   sha256:93d8f50c57f9669293a56bfeab6f7328c705b7d08504acef93a24c97bb3e272e
baseline: sha256:5923af5eef370f882e835f62627f7f0809743df0f5e394bae81d4aba9a8c4bed
```

Baseline migration arithmetic:

```text
legacy input entries:          2,258
unique exact legacy keys:      2,064
duplicate exact entries:         194
re-keyed unique legacy keys:   1,444
re-keyed baseline fingerprints: 1,448
migration exceptions:            620
```

The difference between unique legacy keys and re-keyed fingerprints is expected: repeated identical matches have distinct offsets and therefore distinct generic fingerprints, while exact duplicate legacy entries collapse to one legacy key.

Shadow-difference classes:

| Class                    | Count |
| ------------------------ | ----: |
| `identical`              | 2,858 |
| `expected-semantic-diff` |   268 |
| `coverage-delta`         |   259 |
| `unexplained-diff`       |    37 |

Detailed classifications:

| Classification                          | Count |
| --------------------------------------- | ----: |
| `legacy-ignoreword-policy-preserved`    | 1,410 |
| `baseline-reproduced-exact`             | 1,419 |
| `baseline-reproduced-positional`        |    29 |
| `foreign-island-now-uncovered`          |   259 |
| `segment-atomic-sentence-context`       |   173 |
| `segment-atomic-punctuation-context`    |    88 |
| `uk-spelling-standard-diff`             |     7 |
| `legacy-positional-identity-unresolved` |    37 |

The total reconciliation entries are 3,422: 3,163 finding entries plus 259 uncovered foreign-island coverage facts.

Migration exception reason classes:

| Reason class                    | Count |
| ------------------------------- | ----: |
| `backend-no-longer-reports`     |   299 |
| `legacy-ignoreword-covered`     |   147 |
| `matched-text-absent`           |    94 |
| `positional-baseline-collision` |    55 |
| `segment-not-found`             |    25 |

Every one of the 620 exceptions has status `proposed`, owner `operator`, expiry `2027-03-26T00:00:00.000Z`, review cadence `before-cutover`, and four evidence references covering the evaluation evidence, legacy baseline, legacy config, and representative create request.

The probe verdict is intentionally fail-closed:

```text
status: fail
reasons:
  37 unexplained shadow diff(s) fail closed
  268 expected semantic diff(s) require operator acceptance
  259 coverage delta(s) require operator acceptance
  620 migration exception(s) require review before cutover
```

This is not a product defect signal. It is the correct migration posture: the probe produces operator-review inputs and refuses to treat migration as green while semantic diffs, coverage deltas, positional ambiguity, or exceptions are unresolved.

## Mechanical verification

The final probe output passed these checks:

- shadow report parses as `language-tools/shadow-reconciliation-report@1`;
- exception ledger parses as `language-tools/migration-exception-ledger@1`;
- adapted input bundle parses as `language-tools/input-bundle@1`;
- adapted artifact request parses as `language-tools/evaluation-input-artifact-create@1`;
- source create-request canonical bundle digest exactly matches the evidence input digest;
- adapted corpus projection preserves document count, segment count, text, language, kind, and ordering exactly;
- all 3,163 evidence fingerprints reproduce exactly through exported `computeFindingFingerprint`; validation failures: zero;
- the regenerated adapted artifact request is byte-identical across independent probe runs when the immutable bundle creation timestamp is fixed;
- report and ledger recursive key scans contain no `match`, `matchedText`, `message`, `text`, `replacements`, or `locator` keys;
- all 620 exception ids are unique and every exception carries four evidence references.

Canonical evidence artifacts:

| Artifact                                                                                             | SHA-256                                                            |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `artifacts/measurements/shadow-migration-warpgogol-r000083-20261226T024137Z-report.json`             | `348bb4c8203c04d31e8b63fd2d40368637ad010caadd5c66f506029efef4cb72` |
| `artifacts/measurements/shadow-migration-warpgogol-r000083-20261226T024137Z-exceptions.json`         | `3cc4e0ee833fb8532f0aa0bbdb56381b866dace37d4204eee330f1d8274c09f7` |
| `artifacts/measurements/shadow-migration-warpgogol-r000083-20261226T024137Z-artifact-request.json`   | `641a2d79f99d05b5bb1e7295247a8c524296f8761cde9c065ce6cf3434389f8d` |
| `artifacts/measurements/shadow-migration-warpgogol-r000083-20261226T020048Z-evaluation-create.json`  | `7c99af41ff62f595c0c91082d298b605933b3e1e05989d0a5736fe4379da21db` |
| `artifacts/measurements/shadow-migration-warpgogol-r000083-20261226T020048Z-evaluation-summary.json` | `0d02afd4846617c429f4b6ccf7c2ebd55b69fe36fbfb9517ab5a024991c5d6ef` |
| `artifacts/measurements/shadow-migration-warpgogol-r000083-20261226T020048Z-final-status.json`       | `621ef438cb8771fd764f3dcbeeb81ff8ee8912213e298b979f8fcddf0a8bc4da` |
| `artifacts/measurements/shadow-migration-warpgogol-r000083-20261226T020048Z-validation.json`         | `204fde4cf06f606370a17994939018cd4f82fb79babaffa9135f5b6723473462` |
| `artifacts/measurements/shadow-migration-warpgogol-r000083-20261226T020048Z-workflow-analysis.json`  | `d2eb4ddcb4195d8efed861f2f975b250525173bc6ece8e9c51c6129635940546` |
| `artifacts/measurements/shadow-migration-warpgogol-r000083-20261226T0252Z-provision-apply.log`       | `4d95ec8a39012cc004bd541193da30b2940018265f749e55b5a4eae39e56f800` |
| `artifacts/measurements/shadow-migration-warpgogol-r000083-refactor-smoke-create.json`               | `d0962bf54d0f55daf586b2f083d9afb6d288317303529b7509253b39e9bf39dc` |
| `artifacts/measurements/shadow-migration-warpgogol-r000083-refactor-smoke-summary.json`              | `30fb39479b8c6854a41cc7f476e267ed2b69b0a92e2110a37f5fb54964ef7544` |

## End-to-end isolated-development evaluation

The adapted artifact request was uploaded through `POST /v1/evaluation-input-artifacts`, and the evaluation was created by compact artifact reference rather than inline plaintext:

```text
artifactId:       inb_20060497-45fc-453f-b3a0-e770af51f6c7
evaluationId:     eval_42ea7724-e330-4871-8ace-6414b2882db7
uploaded bundle:  sha256:42800cbb688ca7586be0bc10ae30d0201169698b081698061ca2179a17f6d804
create artifact:  sha256:7c99af41ff62f595c0c91082d298b605933b3e1e05989d0a5736fe4379da21db
artifact expiry:  2026-12-27T02:00:57.913Z
createdAt:        2026-12-26T02:00:59.239Z
```

The upload response returned the same canonical bundle digest computed by the probe and the expected counts: 113 documents, 28,340 segments, and 846,789 characters.

### Cache-generation correction

The original plan expected this run to reuse the representative warm cache. That assumption was wrong. The representative full-corpus warm cache was populated before the artifact-input-bundle lane; that later lane regenerated isolated-dev worker encryption/cache secrets because a fresh session worktree lacked the canonical ignored secret artifact. Cache-key rotation deliberately makes old cache objects unreachable rather than rewriting them. The full-corpus cache generation used by `eval_2b6db37d` is therefore not addressable under the current isolated-dev cache namespace.

This is not a correctness defect in the cache or migration adapter; it is direct evidence that the documented cache-key rotation/orphan doctrine is real. It also means this evaluation is a cold/mixed migration-scale measurement rather than a warm-cache proof. Early workflow inspection showed mostly cache misses and newly written cache objects under the current tenant cache prefix. The correctness assertions below therefore do not depend on cache reuse.

### Final evaluation result

The evaluation completed successfully:

```text
status:             succeeded
createdAt:          2026-12-26T02:00:59.239Z
completedAt:        2026-12-26T02:48:27.474Z
server elapsed:     2,848.235s (47m 28.235s)
runner elapsed:     2,860.633s
evidenceRef:        sha256:afec163b164d61d46ef295258f3e1ae7b43a9c9d74718f0922a62447479c4af4
productRevision:    e0b2c979-f821-44de-81ee-7566f0cdd369
capabilityRevision: languagetool-6.8+e807fcde.secoverlay-1.segment-atomic-1.cache-2
```

Semantic validation passed exactly:

```text
input bundle digest matches:       true
findings:                          1,753
unique finding fingerprints:       1,753
expected active fingerprints:      1,753
finding fingerprint set equality:  true
missing fingerprints:              0
unexpected fingerprints:           0
baseline matched entries:          1,448
baseline new findings:               305
baseline stale entries:                0
suppressed findings:               1,410
coverage facts:                   28,340
coverage violations:                   0
```

The service verdict is `fail-closed` only because the 305 post-baseline findings remain migration-review findings. That is the intended mechanical migration posture, not an execution failure. The 305 decomposes offline into 268 documented semantic diffs requiring operator acceptance plus 37 fail-closed positional-identity-unresolved findings.

Execution and cache evidence:

```text
chunks:                         222 / 222 succeeded
attempts:                       222
chunk span:                     2,802.019s
chunk duration p50/p95/max:     17.214s / 75.173s / 106.329s
maximum observed parallelism:   2
slot utilization:               0.995847
fully busy share:               0.991741
cache hits:                     20,399
cache misses:                   7,682
cache write failures:           0
invalid cache artifacts:        0
cache lookup failures:          0
```

Final scheduling metadata is present and valid for `greedy-char-lpt-v1`: two lanes of 111 chunks each, estimated characters `423,457` versus `423,332`, zero lane overlaps, and zero lane-order violations. The interim `schedulingValid: false` observations during the run were an incomplete-workflow artifact: the running Workflow had not yet written its final scheduling metadata. They were not a scheduling violation.

The cache audit under the measurement tenant prefix found exactly:

```text
segment-analysis objects: 7,671 / 7,880,029 bytes
chunk-pack objects:         222 /   929,184 bytes
other objects:                0
```

Because the previous full-corpus cache generation was unreachable after secret rotation, these objects were written in the current cache generation. The 7,682 misses are the 7,671 unique analyzed segment keys plus 11 duplicate first-use timing overlaps. The 20,399 hits are duplicate segment reuse inside this run, not evidence that the old warm full-corpus cache was reused. Correctness validation above does not depend on warm cache reuse.

Lifecycle validation passed:

- managed input artifact `inb_20060497-45fc-453f-b3a0-e770af51f6c7` is D1 status `consumed`, bound to this evaluation, and has `deleted_at` `2026-12-26T02:01:22.048Z`;
- the managed input artifact object, ephemeral input objects, and chunk-result objects are absent after completion;
- final evidence exists as one `language-tools/evaluation-evidence@1` object of 5,304,693 bytes;
- the object's SHA-256 exactly matches `evidenceRef` `sha256:afec163b164d61d46ef295258f3e1ae7b43a9c9d74718f0922a62447479c4af4`.

The end-to-end artifact-transport path is therefore proven for the adapted reference bundle: typed artifact upload, compact reference creation, asynchronous execution, exact post-policy fingerprint reproduction, baseline suppression/diff arithmetic, coverage preservation, cache object creation, evidence persistence, and ephemeral-input cleanup.

### Refactored-worker isolated-development deployment smoke

The large evaluation above intentionally ran on the already deployed pre-refactor isolated-dev Worker so that migration correctness was measured against the same capability revision without conflating deployment variables. After it completed, the refactor itself was deployed only to isolated dev through the normal provisioning path:

```text
deployment version:       413d969e-d359-4799-a62f-27fe1f12d35c
worker secret handling:   reused input KEK/cache key artifacts; no rotation
failure injection:        empty
cron:                     17 3 * * *
D1 preservation:          pass — 51 evaluations / 14 input-artifact rows before and after
authenticated health:     200 / ok
backend mode:             warm
```

A one-segment synthetic German smoke evaluation against that deployed refactored Worker succeeded:

```text
evaluationId:       eval_ea373c4d-7529-4f05-8a1f-e0ea4909a54a
elapsed:            8.190s
findings:           1 GERMAN_SPELLER_RULE
coverage facts:     1
coverage violations:0
cache:              0 hits / 1 miss / 0 write, invalid, or lookup failures
```

The smoke finding fingerprint was independently recomputed with the exported `computeFindingFingerprint` helper and matched exactly (`fingerprintReproduces: true`). This validates the behavior-preserving Worker refactor on the live isolated-development service without touching production.

## Validation

Validation in the session worktree after implementation:

```text
pnpm format:check   pass
pnpm build:check    pass
pnpm test           pass — 18 files / 126 tests
pnpm cf:build       pass
pnpm deploy:dry-run pass
pnpm provision:dev  pass in dry-run planning mode
```

## Operator-decision inputs

This lane deliberately does not accept the following classes automatically:

1. 37 `legacy-positional-identity-unresolved` findings are fail-closed unexplained diffs because strict positional identity was ambiguous;
2. 268 expected semantic diffs require operator acceptance of the documented LanguageTool 6.8/segment-atomic behavior change;
3. 259 coverage deltas require operator acceptance that foreign-language islands are now correctly uncovered rather than checked as surrounding-page grammar text;
4. 620 migration exceptions require review before cutover, including 147 redundant ignore-word-covered legacy entries and 55 positional baseline collisions;
5. production consumer migration must use fingerprints returned by that consumer's own shadow evaluation, not the measurement-consumer reference fingerprints;
6. Werkstatt must decide how its adapter derives stable opaque route/path identity and whether it preserves the reference human-readable path identity or deliberately hashes/encodes it before submission.

## Remaining limits

- This is one representative private corpus and one isolated-dev evaluation, not a production readiness or consumer-cutover approval.
- The reference probe is not the Werkstatt adapter. Werkstatt-side implementation remains blocked on publication of the typed package and explicit operator approval for that consumer work.
- The probe's semantic-diff mapping is implementation-derived evidence, not editorial acceptance.
- Positional strict re-keying is intentionally conservative; operator review may choose a different explicit exception resolution but must not silently rewrite ambiguous identities.
- Cache performance in the end-to-end run reflects a post-rotation cold/mixed cache generation, not the warm steady state.
- Production capacity/cost/abuse thresholds, observability posture, consumer tenant onboarding, and consumer cutover remain separate operator decisions.
