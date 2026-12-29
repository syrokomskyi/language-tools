---
reviewId: REVIEW-CODE-2026-12-29-RFC-0001-0002-SEMANTIC-UNITS-CLOSING
date: "2026-12-29"
reviewer:
  skill: fo-review
  isolation: subagent
  model: swe-2.1-max
  backend: platform-native
  selection:
    source: mechanical-dispatch-failure-fallback
    note: mechanical dispatch to opencode-go/gpt-6-luna failed execution-failed — OpenCode Go monthly usage limit reached; the receipt rfc0001-0002-closing-r1.yaml is committed and this platform-native subagent round binds it per the fo-review selection order.
  dispatchReceipt: docs/reviews/dispatch/rfc0001-0002-closing-r1.yaml
  dispatchReceiptSha256: e179aef87b745aa351db14a9d349ef538a1ec99d5c5602d115f895399890c669
findingsSchema: forge/review-findings@2
blockLevel: pass
verdict: approved
escalation: none
contractSemantics: reviewed
contractImpactSurfaces:
  - typed-contract producers and consumers across the language-tools package and worker runtime
  - deterministic mocks and conformance goldens
  - owner-facing contract copy in README.md, packages/language-tools/README.md, and NEXT_STEPS.md
  - persistence migration 0003 and local dev state shape
  - evaluation input artifact and cache artifact wire formats
designDeviations: []
rfcIds:
  - RFC-0001
  - RFC-0002
candidateSha: 8f3f01aad47d454d1f1ea46c53f99e42890555a0
candidateSurfaceHash: 89c4badacd512d5166c5e5466e8949b3f3fdf262572c2c20ddf054fcb7e86130
diffRange: 5e86cde5...HEAD
observations:
  - id: R1-1
    findingId: dropped-client-contract-oracles
    kind: finding
    axis: A
    severity: warning
    status: resolved
    claim: the wave rewrote packages/language-tools/test/contract.test.ts and deleted the entire LanguageToolsClient and Cloudflare service-token oracle surface without relocating it, leaving transport behavior orthogonal to the unit-contract migration (exact CF-Access-Client-Id/CF-Access-Client-Secret header names, typed health decode, artifact-upload endpoint URL and request body shape, LanguageToolsApiError decode) with zero regression coverage while the production surface in packages/language-tools/src/client.ts remained live and public.
    fix: restore equivalent @2 client oracles — service-token header names, artifact-upload endpoint URL and evaluation-input-artifact-create@2 body assertion, typed error decode — in contract.test.ts or a new packages/language-tools/test/client.test.ts.
    location:
      path: packages/language-tools/test/client.test.ts
    resolution: resolved in 8f3f01a — the oracles are restored as @2 contract assertions in packages/language-tools/test/client.test.ts; the artifact-upload fixture is itself parsed through inputBundleSchema so the transport oracle cannot drift from the contract it exercises, and all expected values are hardcoded literals rather than implementation echoes.
  - id: R1-2
    findingId: raw-control-byte-separators-in-source
    kind: note
    axis: E
    severity: observation
    status: resolved
    claim: identity-bearing field separators were embedded as literal U+001F control bytes inside template literals at six sites rather than the visible \u001f escape used everywhere else in the codebase — corruption-prone under editor/formatter tooling and invisible in code review, though runtime-identical.
    location:
      path: packages/worker/src/lib/check.ts
      line: 70
    resolution: resolved in 8f3f01a — seven literal bytes replaced with the \u001f escape across analysis-profile-matrix.ts, check.ts, and evaluation-engine.ts; a repo-wide grep for the raw control-byte class returns zero matches and the escape produces byte-identical runtime strings.
filesReviewed:
  - packages/language-tools/src/schemas.ts
  - packages/language-tools/src/analysis-profile-matrix.ts
  - packages/language-tools/src/languagetool-rule-inventory.ts
  - packages/language-tools/src/capability.ts
  - packages/language-tools/src/crypto.ts
  - packages/language-tools/src/excluded-units.ts
  - packages/language-tools/src/input-bundle.ts
  - packages/language-tools/src/client.ts
  - packages/language-tools/src/errors.ts
  - packages/worker/src/index.ts
  - packages/worker/src/lib/check.ts
  - packages/worker/src/lib/languagetool.ts
  - packages/worker/src/lib/segment-analysis.ts
  - packages/worker/src/lib/evaluation-engine.ts
  - packages/worker/src/lib/evaluation-chunks.ts
  - packages/worker/src/lib/evaluation-store.ts
  - packages/worker/src/lib/evaluation-crypto.ts
  - packages/worker/src/lib/cache-lifecycle.ts
  - packages/worker/src/lib/interactive-metering.ts
  - packages/worker/migrations/0003_semantic_unit_counts.sql
  - packages/language-tools/test/client.test.ts
  - fixtures/conformance/public-goldens-v1.json
---

# RFC-0001/RFC-0002 semantic text-unit wave — closing review (round 2, convergence)

## Verdict

**pass** — the implementation surface at candidate `8f3f01aad47d454d1f1ea46c53f99e42890555a0` is approved as the closing state of the wave.

## What the review established

Round 1 reviewed the full branch landing surface (`develop...HEAD`, 84 files, +8210/-4816) against the normative text of both RFCs — the semantic text-unit input contract and the analysis-profile matrix with exact-match editorial policy. The review verified contract conformance of the strict @2 schemas, unit identity flow through coverage/fingerprints/cache/evidence/baseline without positional residue, cache key inputs carrying analysisProfile/matrixRevision/serialized matrix-disabled rules with editorial policy excluded from cache identity, the fail-closed startup matrix audit against the pinned LanguageTool 6.8 inventory, byte-exact conjunctive editorial scope matching with exact-term suppression against untruncated backend match text, plaintext-free exclusion accounting with deterministic evidence-level derivation, mandatory matrixRevision and uniform unitRegistryRevision evidence provenance, envelope-encryption AAD binding and tenant isolation, forward-only retirement of @1 shapes and positional tooling, and test integrity across the suite. The forward-only audit confirmed no live runtime residue of segmentId/documentGlob/@1 literals outside negative regression tests and historical evidence.

Two findings were returned, both resolved in the round-2 delta and verified closed with file:line evidence (see observations). Round 2 additionally scanned the fix delta itself: no schema-literal mistakes, no weakened or vacuous assertions, no collateral edits.

## Round ledger

- Round 1 — verdict findings: one warning (dropped-client-contract-oracles), one observation (raw-control-byte-separators-in-source). No criticals.
- Round 2 — verdict pass: both entries verified resolved against the committed fix delta; the delta itself clean.

## Contract-impact surfaces inspected

Producers and consumers of the changed contracts across the typed package, worker runtime, measure tooling, and scripts; deterministic mocks and conformance goldens; owner-facing copy in both READMEs and NEXT_STEPS.md; the migration surface including the retired probe-shadow-migration script; persistence migrations; governance bindings in docs/correctness.yaml and the oracle attestations.
