---
rfcId: RFC-0002
auditId: AUDIT-RFC-0002-01
date: 2026-12-28
auditor:
  skill: fo-idea-audit
  model: swe-2.1-max (devin)
verdict: needs-revision
---

# Audit: RFC-0002

## Verdict: Needs revision

The service-owned matrix, cache separation, and exact-unit policy direction are architecturally sound and avoid the producer-controlled-rule-toggle failure mode. Revision is required because the matrix revision/artifact lifecycle is not concrete enough to implement reproducibly, one failure mode is not an enforceable condition, and the invalidation/reversibility inventory again falls short of the RFC's own document-readiness obligations.

## Mechanical validation (rfc.validate)

Pass — zero violations targeting RFC-0002; probe coverage 8/8 in the final pointwise run.

## Axis A — Structural completeness

- **A-1 (major):** `language-tools/analysis-profile-matrix@1` is typed as an artifact (`rfc-0002...md:186-190`), but the RFC never defines the matrix artifact's storage form, immutable revision naming rule, revision syntax, publication boundary, or relationship to the typed package. “Matrix changes require a new matrix revision” (`rfc-0002...md:235`) is correct doctrine but not yet an implementable lifecycle.
- **A-2 (minor):** The failure mode “exact-unit policy matching would require locator or DOM-path interpretation” (`rfc-0002...md:227`) is not a detectable service condition. The service already treats `unitId` as opaque and therefore cannot know when a producer encoded locator semantics inside it. The enforceable failure is limited to retired fields, malformed syntax, unknown profiles, or schema violations; positional-identity enforcement belongs to the producer contract.
- **A-3 (minor):** DR-2 claims a complete invalidation/touch inventory (`rfc-0002...md:255`), but the rollout only names policy, cache, baseline, editorial decisions, measurement artifacts, and dp7 queues at a high level (`rfc-0002...md:235,283-287`). It does not enumerate evaluation input/result artifacts, migration exception ledgers, local plaintext review surfaces, or operator worksheet/draft classes.
- **A-4 (minor):** DR-3 asks for reversibility and cost (`rfc-0002...md:256`), but the RFC does not state what it would cost to revise or retract a matrix after editorial decisions and baselines have accumulated under `language-tools/finding@2` fingerprints.

## Axis B — DNA alignment

- **B-1 (minor):** The substantive alignment is strong, but the same wave's DNA registry still phrases DNA-2 as “segment-atomic” (`docs/architecture-dna.md:11-13`) while this RFC's semantics are semantic-unit-atomic. The equivalence should be explicit so future agents do not treat the old noun as a separate contract concept.

## Axis C — Ecosystem fit

- **C-1 (minor):** The RFC does not identify documentation or agent-guidance synchronization for the new matrix and editorial-policy vocabulary. Capabilities/evidence exposure is mentioned (`rfc-0002...md:215-217`), but operator-facing documentation ownership is not named.

## Axis D — Forward-only compliance

No issues. The RFC rejects compatibility aliases, positional policy scopes, broad category suppression, and false continuity across evaluator semantics (`rfc-0002...md:237-243`).

## Axis E — Agent-facing policy

- **E-1:** No self-authorizing language found. Implementation is explicitly “after acceptance” (`rfc-0002...md:279-287`).
- **E-2:** `promotes` is present and covers the lasting matrix/cache/policy/evidence behavior.
- **E-3:** No unresolved `NEEDS CLARIFICATION` markers.

## Axis F — Pragmatism

No issues. Restricting the initial treatment vocabulary to exact `suppress` entries is conservative and auditable. Duplicating language-independent suppressions per exact language is verbose, but deliberately avoids introducing wildcard precedence semantics before evidence justifies them.

## Axis G — Blind spots

- **G-1 (minor):** The RFC does not define backend request constraints for `disabledRules` — maximum list size, formatting rules, or behavior when the LanguageTool server version changes rule ids. It does require an implementation audit of exact LT 6.8 rules (`rfc-0002...md:150`), but the operational drift-detection mechanism is not stated.
- **G-2 (minor):** Exact-unit policy scopes can contain producer-owned identifiers whose privacy or sensitivity is not discussed here. Werkstatt may own non-secret identifier generation, but Language Tools persists policy and evidence scoped by those identifiers, so the service-side contract should at least state the non-secret assumption.

## Questions for the author

1. What exactly is a matrix revision: its syntax, immutable storage location, package publication boundary, and evidence format for the audited LT 6.8 rule inventory?
2. Which service-enforceable validation failures replace the non-detectable “would require locator or DOM-path interpretation” condition?
3. What is the complete invalidation map for policy, cache, fingerprints, baselines, evaluation artifacts, review surfaces, and operator decision artifacts when the first matrix revision or a later matrix revision changes?
