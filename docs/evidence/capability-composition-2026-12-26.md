# Capability composition evidence — 2026-12-26

Status: **implemented exact composition contract with isolated-dev evidence; no capability semantic rotation and no production cutover.**

This document records the versioned `capabilityRevision` composition contract, its deterministic digest, mechanical backend-inventory validation, isolated-development API/evidence smoke, and confirmation that the existing public golden conformance corpus still passes without rotating the current capability revision.

## Boundary

- Environment mutated remotely: isolated development only at `dev.language.warpgogol.com`.
- Production was not deployed or mutated in this lane.
- Werkstatt, client sites, npm publication, git push, and the legacy local LanguageTool container were not mutated.
- Isolated-dev deployment reused the existing worker encryption secrets and Access service token artifact. No secret was rotated or printed.
- Evidence artifacts under `artifacts/measurements/` are ignored local evidence with mode `0600`; they contain schema facts, digests, deployment ids, evaluation ids, counters, and inventory metadata, but no Access secret, encryption-key value, checked plaintext, or client corpus.

## Why `cache-2` did not rotate

The scalar capability revision remains:

```text
languagetool-6.8+e807fcde.secoverlay-1.segment-atomic-1.cache-2
```

No backend/server version, upstream commit, security overlay, rule-selection behavior, dictionary/model content, normalization semantics, segmentation semantics, or capability matrix semantics changed in this lane. Rotating the scalar revision merely to add the composition manifest would invalidate every byte-compatible segment-cache entry without any semantic reason. The chunk-pack cache evidence already measured that mistake class as expensive.

Instead, the existing scalar revision is now an immutable compatibility label registered to an exact versioned composition manifest. Any future change that can alter findings must rotate the scalar capability revision. Pack-format-only changes remain format-scoped and must not invalidate segment cache entries.

## Implemented contract surface

The typed package now exposes:

```text
language-tools/capability-composition@1
CAPABILITY_COMPOSITION
CAPABILITY_COMPOSITIONS
capabilityCompositionForRevision(revision)
computeCapabilityCompositionDigest(composition?)
computeCapabilityRevisionForComposition(composition?)
capabilityMatrixEntry(lang)
```

The registered composition digest is:

```text
sha256:9f2b9d8eab38897d4eb33d40442ad75ef045407eb38d3b558d8d486db1387d39
```

The digest is canonical-JSON SHA-256 and is independent of object key order. The future digest-bound revision form for this composition would be:

```text
ltcap1-9f2b9d8eab38897d4eb33d40442ad75ef045407eb38d3b558d8d486db1387d39
```

That future form is not retroactively assigned to the current `cache-2` generation. It is a helper for future semantic generations so their scalar revision can be mechanically derived from exact composition content.

## Composition contents

The composition manifest covers:

- backend kind, LanguageTool server version `6.8`, and upstream commit `e807fcde6a6506191e1470744d2345da28c26be6`;
- product-owned build revision `backend-build-1` and security overlay `secoverlay-1`;
- digest-pinned Maven build and JRE runtime base images;
- security dependency override versions for grpc, lettuce, OpenNLP tools, Guava, and Jackson;
- source-patch inventory, currently empty because `container/patches` has no `.patch` files;
- default upstream rule inventory at the pinned upstream commit, with empty enabled/disabled rule request overrides;
- per-language dictionary/model/resource inventory;
- capability matrix revision and entries;
- normalization semantics `unicode-identity-1`;
- segmentation semantics `segment-atomic-1`;
- cache partition `cache-2`, segment artifact schema `language-tools/segment-analysis-cache@2`, and explicit pack-format rotation doctrine.

Backend requests still send only `language` and `text`; no enabled or disabled rule parameters are passed. Rule selection is therefore the pinned upstream default inventory at the pinned commit.

## Dictionary/model inventory model

Inventory entries are deterministically ordered and scoped to inputs that can affect the modeled supported languages `de`, `uk`, and `ru`. English-only OpenNLP model jars shipped in the general LanguageTool distribution are deliberately not inventory entries for this product composition: the product always passes an explicit supported backend language code, and those English model artifacts cannot alter `de`, `uk`, or `ru` findings. Their presence in the general backend distribution remains covered by the pinned upstream commit and backend build inputs, but they are not represented as language-affecting dictionary/model inputs.

The final inventory has 14 entries:

- 8 embedded-classpath entries for upstream language resource roots, exact spelling dictionaries, the German spelling-correction model, and Russian morphology dictionaries;
- 6 Maven-coordinate entries covering 3 unique integrity-pinned jars: `jwordsplitter`, `german-pos-dict`, and `morfologik-ukrainian-lt`.

Coarse `language-resources` entries intentionally overlap more specific spelling/morphology entries. The coarse entries pin the upstream embedded resource trees that carry rule-supporting data and custom additions; the specific entries expose high-value semantic facets in machine-readable form. Maven artifact entries carry the full jar SHA-256 plus optional `resourcePaths` that identify the semantic resources used from that artifact. The jar digest pins the complete artifact even when a repeated artifact coordinates entry exposes a different facet.

Ukrainian is represented accurately as Maven-artifact-backed morphology, synthesizer, and spelling resources. In particular, `uk_UA.dict` is inside `morfologik-ukrainian-lt.jar`, not in the extracted top-level `org/languagetool/resource/uk/hunspell` directory.

## Public and evidence disclosure

`GET /v1/capabilities` now includes additive typed composition truth:

```text
capabilityComposition.digest
capabilityComposition.inputs
```

The typed `language-tools/capabilities@1` schema requires that block for current responses. The scalar `capabilityRevision` remains unchanged and still participates in cache keys and conformance pinning exactly as before.

New evaluation evidence provenance includes optional additive:

```text
capabilityCompositionDigest
```

The field is optional in the schema so historical evidence artifacts remain valid; newly constructed evidence writes it.

## Mechanical inventory probe

New command:

```text
pnpm probe:capability-composition -- \
  --image cloudflare-dev/languagetoolbackend-base-229c0bcdc1ee:3c84621c \
  --output artifacts/measurements/capability-composition-probe.json
```

Final probe result:

```text
status: pass
checks: 10/10
image:  cloudflare-dev/languagetoolbackend-base-229c0bcdc1ee:3c84621c
digest: sha256:9f2b9d8eab38897d4eb33d40442ad75ef045407eb38d3b558d8d486db1387d39
```

The probe mechanically proved:

- the registered composition validates against `language-tools/capability-composition@1`;
- the digest has the expected deterministic form;
- the future `ltcap1-*` revision derives from the same digest;
- the current scalar revision remains the immutable `cache-2` compatibility label;
- composition base images, upstream version/commit, and security override versions match `container/Dockerfile` ARGs;
- the product-owned backend image labels report version `6.8` and commit `e807fcde6a6506191e1470744d2345da28c26be6`;
- the default upstream rule classpath root exists in the product-owned image;
- all 8 embedded-classpath inventory paths exist in the product-owned image;
- all 6 Maven inventory entries resolve inside the product-owned image with the expected artifact version, exact jar SHA-256, and every declared semantic resource path;
- 9 representative security-override jars inside the product-owned image report exactly the composed grpc, Guava, Jackson, lettuce, and OpenNLP tools versions.

## Isolated-dev deployment

The updated Worker was deployed only to isolated dev:

```text
deployment version: a08704f2-115e-41a3-bc11-3d44fbf8c5e9
service token:      unchanged
Access policy/app:  unchanged
worker secrets:     reused existing local artifact; no rotation
D1 migrations:      already-current
failure injection:  empty
cron:               17 3 * * *
```

D1 preservation verification passed:

```text
evaluations:                 53 before / 53 after migration application
evaluation_input_artifacts:  14 before / 14 after migration application
```

Post-deploy verification passed:

```text
public landing:       reachable
unauthenticated /v1:  401
authenticated health: 200 / language-tools/health@1
backend mode:         standby
```

## Live composition and provenance smoke

Authenticated `GET /v1/capabilities` on the deployed isolated-dev Worker returned:

```text
capabilityRevision:           languagetool-6.8+e807fcde.secoverlay-1.segment-atomic-1.cache-2
capabilityCompositionDigest:  sha256:9f2b9d8eab38897d4eb33d40442ad75ef045407eb38d3b558d8d486db1387d39
exactCompositionMatch:        true
uk/de/ru:                     supported
uz:                           unsupported
```

A one-segment synthetic unsupported-language evaluation then succeeded without backend analysis:

```text
evaluationId:  eval_68a82cad-0a97-4509-8447-d1505d564340
createdAt:     2026-12-26T03:51:06.131Z
completedAt:   2026-12-26T03:51:11.941Z
status:        succeeded
evidenceRef:   sha256:8edcfca6e96db9fb6b45cd8529ba6eb765ee32e1a7b160cfbf8f22be45d2fcef
coverage:      uncovered, 1 fact, 0 violations by explicit temporary allow-uncovered policy
```

Its evidence provenance exactly contained:

```text
backend:                         languagetool
capabilityRevision:              languagetool-6.8+e807fcde.secoverlay-1.segment-atomic-1.cache-2
capabilityCompositionDigest:     sha256:9f2b9d8eab38897d4eb33d40442ad75ef045407eb38d3b558d8d486db1387d39
productRevision:                 a08704f2-115e-41a3-bc11-3d44fbf8c5e9
```

## Public golden compatibility

The existing public synthetic conformance corpus was rerun against the deployed isolated-dev Worker after the composition disclosure change:

```text
cases:    15
passed:   15
failed:   0
```

Per language:

```text
de: 5/5
uk: 5/5
ru: 5/5
```

Every dimension passed: spelling, grammar, punctuation, style/redundancy, and clean controls. The corpus capability revision exactly matched the deployed scalar revision. This confirms that adding composition disclosure did not rotate capability identity or alter analysis behavior.

## Evidence artifacts

| Artifact                                                                             | SHA-256                                                            |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `artifacts/measurements/capability-composition-probe-20261226T035534Z.json`          | `876ae1ff591190f4c48c0ba66e662fa4067ce09f7d208fa0e9ed6c859373f9c0` |
| `artifacts/measurements/capability-composition-20261226T034959Z-provision-apply.log` | `e17c2aae01e80fc08a9f47618ada2892c0bc8ec1031781c972954dfa6842768e` |
| `artifacts/measurements/capability-composition-20261226T035105Z-live-smoke.json`     | `0aa45a07a51cce91ed96a8c8651dfcadb748b2252c016b37aed736355768cc09` |
| `artifacts/measurements/capability-composition-20261226T035116Z-public-goldens.json` | `330c1255cee2ac166666eb24c3fb565ccf330c67e7bc29c624862aff8afd1713` |

## Validation

Validation in the session worktree after the final inventory/design revision:

```text
pnpm format:check   pass
pnpm build:check    pass
pnpm test           pass — 20 files / 141 tests
pnpm cf:build       pass
pnpm deploy:dry-run pass
pnpm provision:dev  pass in dry-run planning mode
```

## Remaining limits

- The current scalar revision remains a compatibility label rather than a digest-derived string. Future semantic generations may use the digest-bound helper; existing cache generations must not be rewritten retroactively.
- Rule inventory is represented as the pinned upstream default rule classpath at the pinned commit rather than as an enumerated list of individual rule ids. That is deterministic because the upstream commit is immutable, but human-readable per-rule inventory remains future work if needed.
- Inventory is scoped to resources that can affect the product's modeled supported languages. It is not a complete Software Bill of Materials for every unused artifact in the general LanguageTool distribution.
- The composition registry must be treated as immutable once published. Corrections or semantic-affecting input changes require a new composition/generation decision; pack-format-only changes still do not rotate segment cache identity.
- npm publication, Werkstatt adapter implementation, production deployment, and consumer cutover remain outside this lane and require their own approvals.
