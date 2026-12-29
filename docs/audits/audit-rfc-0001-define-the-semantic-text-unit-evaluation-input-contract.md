---
rfcId: RFC-0001
auditId: AUDIT-RFC-0001-01
date: 2026-12-28
auditor:
  skill: fo-idea-audit
  model: swe-2.1-max (devin)
verdict: needs-revision
---

# Audit: RFC-0001

## Verdict: Needs revision

The clean-break semantic input direction is coherent, forward-only, and faithful to the operator-approved ownership split. Revision is required because the asynchronous `language-tools/input-bundle@2` shape — the artifact the dp7 pilot actually uploads and digests — is not contractually specified, `unitRegistryRevision` has no acceptance criterion that truly checks it, and the invalidation inventory is weaker than the document-readiness obligation the RFC sets for itself.

## Mechanical validation (rfc.validate)

Pass — zero violations targeting RFC-0001; probe coverage 8/8 in the final pointwise run.

## Axis A — Structural completeness

- **A-1 (major):** The RFC names `language-tools/input-bundle@2` in fixed inputs, acceptance criteria, rollout, and Werkstatt RFC-1704, but the TypeScript contract stops at `EvaluationDocumentV2` (`rfc-0001...md:242-248`). The top-level bundle shape is absent: tenant namespace, creation time, document array, editorial-policy payload or reference, baseline payload or reference, provenance digests, and canonicalization boundaries are all left implicit. That is the central wire artifact whose digest and validation must be byte-compatible across two products.
- **A-2 (major):** FI-7 says `unitRegistryRevision` is checked by AC-2 (`rfc-0001...md:317`), but AC-2 checks only unique non-empty `unitId` values (`rfc-0001...md:322`). No acceptance criterion requires the document-level registry revision, validates its presence, or proves that it is propagated into evaluation evidence. The file-contains probe makes the mechanical binding pass without semantic coverage.
- **A-3 (minor):** DR-2 claims the document enumerates every artifact class it invalidates or touches (`rfc-0001...md:304`), but the body only generally names measurement artifacts and later lists input/cache/baseline/editorial-decision/measurement artifacts (`rfc-0001...md:282,334-338`). It does not distinguish evaluation input bundles, evaluation results/evidence, triage ledgers, worksheets, review drafts, migration exception ledgers, or local segment caches, even though those classes have different retention and reuse consequences.
- **A-4 (minor):** DR-3 asks whether the decision is reversible and at what cost (`rfc-0001...md:305`), but the body does not answer that question. A clean-break schema can still be reversible at the design level; the cost of reversing after producer adoption and editorial evidence accumulation should be explicit.

## Axis B — DNA alignment

- **B-1 (minor):** The alignment itself is genuine, but the newly introduced DNA registry still names DNA-2 “Deterministic segment-atomic evaluation” and speaks about segments (`docs/architecture-dna.md:11-13`) while this RFC retires the public segment vocabulary in favor of semantic units (`rfc-0001...md:166-177`). The concepts are compatible, but the registry introduced in the same wave should not carry forward the old noun without an explicit equivalence note.

## Axis C — Ecosystem fit

- **C-1 (minor):** The RFC does not identify which product documentation or agent-facing guidance must be synchronized when the public vocabulary changes from `segments` to `units`. This is the first contract wave in the product, so the omission is understandable, but implementation will otherwise leave runbooks, examples, measurement tooling language, and package documentation teaching mixed vocabulary.

## Axis D — Forward-only compliance

No issues. The RFC explicitly rejects aliases, compatibility migration, producer rule toggles, and plaintext-bearing skip paths (`rfc-0001...md:286-292`).

## Axis E — Agent-facing policy

- **E-1:** No self-authorizing language found. Implementation is explicitly “after acceptance” (`rfc-0001...md:330-338`).
- **E-2:** `promotes` is present and covers the lasting schema/behavioral criteria.
- **E-3:** No unresolved `NEEDS CLARIFICATION` markers.

## Axis F — Pragmatism

No issues. The two-profile vocabulary is deliberately minimal, the producer/evaluator ownership split avoids speculative taxonomy coupling, and the digest-helper ownership in the typed package is the simplest cross-product consistency mechanism.

## Axis G — Blind spots

- **G-1 (minor):** The RFC acknowledges that unit count may increase (`rfc-0001...md:296-299`) but does not state any request-size, unit-count, or validation-cost envelope for `@2` input. Since correctness intentionally outranks cost, this does not need a performance target, but implementers still need to know whether existing synchronous/asynchronous limits are inherited, replaced, or consciously left for RFC-0002/deployment work.
- **G-2 (minor):** Concurrency and interrupted asynchronous upload/evaluation are not addressed here. That may be appropriate if the missing top-level bundle contract delegates those semantics elsewhere, but today no referenced Language Tools RFC says where they are owned.

## Questions for the author

1. What is the exact top-level `language-tools/input-bundle@2` object, including tenant, creation timestamp, documents, policy/baseline representation, provenance digests, and canonicalization boundaries?
2. Which acceptance criterion proves that `unitRegistryRevision` is required, validated, and propagated rather than merely present as a string in the schema file?
3. Exactly which pre-`@2` artifact classes are logically invalidated, which may be retained as local history, and which require separate operator-approved physical cleanup?
