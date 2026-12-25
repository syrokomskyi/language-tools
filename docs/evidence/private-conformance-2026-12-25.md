# Private Warpgogol-domain conformance evidence — 2026-12-25

Status: **private conformance protocol/reconciliation evidence; languages remain `supported`, not `verified`.**

This document records the first private Warpgogol-domain conformance harness run against the representative `warpgogol-r000083` corpus and the legacy Werkstatt grammar baseline.

It does not claim byte parity with LanguageTool 6.7, does not mutate Werkstatt, and does not upgrade any language to `verified`.

## Boundary

- Environment read/mutated: isolated development only at `dev.language.warpgogol.com`.
- Production was not deployed or mutated in this lane.
- Werkstatt and client sites were not mutated. The legacy grammar baseline/config were read from the read-only `systems-cache/warpgogol` mirror.
- No real client corpus, finding text, matched text, route, or segment path is committed. The private create-request and evidence artifacts are ignored local evidence with mode `0600`.
- The private conformance report contains only counts, language/rule names, schema facts, hashes, and equality/classification booleans.

## Private inputs

| Input                         | Source                                                                                       | SHA-256                                                            |
| ----------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Representative create request | prior measurement archive `language-tools-werkstatt-warpgogol-r000083-full-warm-create.json` | `c90fe66c5eeb166b3ef34cbce98027db95845c88ca18cb865a3b7fec9e553a8c` |
| Warm evaluation evidence      | isolated-dev R2 object for `eval_2b6db37d-37b9-4fa6-8863-1b42fe012dd3`                       | `0d5199b37642a46cc1c081a5c845394b82db143e982779bcefb55ac7670d948d` |
| Legacy grammar baseline       | `systems-cache/warpgogol/.author/grammar-baseline.yaml`                                      | `25c2c7696438156b56a0753da2bd3e2c3c3dbcee45d83bbb38f1cbac59a77f01` |
| Legacy grammar config         | `systems-cache/warpgogol/.author/grammar.yaml`                                               | `d1006eb383af922076cf2849495b3d39a542be8e29611d4d96eda4a38713fa0c` |

Corpus shape:

```text
schema:       werkstatt/text-corpus@1
tenant:       warpgogol-measurement
documents:    113
segments:     28,340
characters:   846,789
languages:    de, en, uk, zxx
detail level: minimal
```

Evidence shape:

```text
evaluationId:        eval_2b6db37d-37b9-4fa6-8863-1b42fe012dd3
status:              succeeded
findings:            3,163
findings by language: de 2,542; uk 621
coverage facts:      28,340
coverage violations: 0
cache:               28,081 hits / 0 misses / 0 write/invalid/lookup failures
productRevision:     0f3e4bd7-08f4-4c0a-8d34-93a9d0109229
capabilityRevision:  languagetool-6.8+e807fcde.secoverlay-1.segment-atomic-1.cache-2
```

The harness also queried the current isolated-dev target and confirmed the same capability revision:

```text
target productRevision:    793da3aa-fb94-4e64-a5da-22f6b8d0064a
target capabilityRevision: languagetool-6.8+e807fcde.secoverlay-1.segment-atomic-1.cache-2
publicGoldens:             uk/de/ru pass; uz not-run
```

## Harness

The private harness is:

```text
scripts/probe-private-conformance.mjs
pnpm probe:private-conformance -- ...
```

It validates:

- typed `language-tools/evaluation-create@1` and `language-tools/evaluation-evidence@1`;
- tenant namespace and detail-level equality between create request and evidence;
- every corpus segment has exactly one coverage fact;
- every finding maps back to a private corpus segment;
- finding offset/length/matched text agree with the segment text;
- no findings occur for languages outside the current supported/verified capability set;
- current target capability revision equals evidence capability revision when `--base-url` is supplied;
- current capabilities report passing public goldens for modeled languages.

It then reconciles findings against the legacy shrink-only Werkstatt baseline:

- legacy exact key: `route + lang + path + ruleId + match`;
- legacy positional key: same, but `:N` position suffixes are stripped from the structural path;
- legacy `ignoreWords` are applied before baseline matching;
- unmatched, non-ignored findings are classified by rule;
- baseline entries not seen are reported as stale.

The report intentionally omits plaintext, matched text, routes, and segment paths.

## Result

```text
verdict: pass
```

Structural checks:

```text
corpus segments:            28,340
coverage fact ids:          28,340
missing coverage facts:     0
coverage issues:            0
findings mapped:            3,163
findings unmapped:          0
structural issues:          0
unsupported language finds: 0
```

Legacy baseline reconciliation:

```text
legacy baseline entries:      2,258
legacy server version:        6.7
legacy languages:             de, uk
legacy ignore words:          110
matched findings:             1,485
  de:                         1,237
  uk:                           248
legacy-ignored findings:      1,410
  de:                         1,198
  uk:                           212
new findings:                   268
  de:                           107
  uk:                           161
unexplained new findings:         0
stale baseline entries:          750
```

All 268 new findings fall into explicitly approved semantic-diff classes:

| Class                                | Count |
| ------------------------------------ | ----: |
| `segment-atomic-sentence-context`    |   173 |
| `segment-atomic-punctuation-context` |    88 |
| `uk-spelling-standard-diff`          |     7 |

Rule mapping:

```text
UPPERCASE_SENTENCE_START       -> segment-atomic-sentence-context
COMMA_PARENTHESIS_WHITESPACE   -> segment-atomic-punctuation-context
ALT_SPELLING                   -> uk-spelling-standard-diff
```

The stale baseline entries are informational, not a failure: the legacy baseline was produced by LanguageTool 6.7 over page-level joined segments, while this evidence is LanguageTool 6.8 over segment-atomic analysis. The largest stale-rule groups are `DE_CASE` (407), `MORFOLOGIK_RULE_UK_UA` (83), `GERMAN_SPELLER_RULE` (68), and `COMMA_PARENTHESIS_WHITESPACE` (46).

## Capability interpretation

This run proves that the private representative corpus executes through the typed evaluation contract with complete coverage, structurally valid findings, no unsupported-language findings, and a finite classified reconciliation against the legacy Warpgogol baseline.

It does **not** by itself upgrade `de`, `uk`, or `ru` to `verified`. Private conformance evidence now exists, but the capability matrix remains conservative until the operator accepts the classified segment-atomic/backend-version semantic diffs and any desired editorial policy for the new finding classes.

## Evidence artifacts

| Artifact                                                                                         | SHA-256                                                            |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `artifacts/measurements/private-conformance-warpgogol-r000083-20261226t0005z.json`               | `44bc49dcc052e683ae8f1872476805dfbcd8a671331b5c6af2d46e9806ea60c8` |
| `artifacts/measurements/private-conformance-warpgogol-r000083-warm-evidence-20261226t0005z.json` | `0d5199b37642a46cc1c081a5c845394b82db143e982779bcefb55ac7670d948d` |

The second artifact contains plaintext-derived findings and is intentionally ignored, mode `0600`, and not committed.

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

- This is one representative private corpus and one warm evaluation, not a full editorial acceptance decision.
- The legacy baseline is not byte-parity truth: it encodes LanguageTool 6.7/page-level context and a manually curated ignore list.
- The approved new-finding classes are implementation-derived classifications, not yet operator-approved editorial policy.
- `verified` status remains open until private conformance is accepted and any required editorial policy/baseline migration is decided.
- Production rate/metering/circuit-breaker policy, cache-orphan lifecycle doctrine, observability privacy policy, shadow migration, and consumer cutover remain open.
