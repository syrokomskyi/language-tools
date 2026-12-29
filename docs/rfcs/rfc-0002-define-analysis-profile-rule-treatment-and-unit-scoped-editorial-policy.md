---
id: RFC-0002
title: "Define analysis-profile rule treatment and unit-scoped editorial policy"
status: implemented
kind: contract
scope: workspace
owners:
  - architecture
reviewers:
  - human:andrii-syrokomskyi
createdAt: 2026-12-28
updatedAt: 2026-12-29
enhancedAt: 2026-12-28
implementedAt: 2026-12-29
closedAt:
supersedes: []
supersededBy:
amends: []
amendedBy: []
related:
  - RFC-0001
satisfies:
  - DNA-1
  - DNA-2
  - DNA-3
versionBump: minor
promotes: [AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, AC-9]
commands:
  proposed: []
  added: []
  changed: []
  removed: []
appsImpacted: []
packagesImpacted:
  - packages/language-tools
  - packages/worker
  - packages/measure
successSignals:
  - "A fragment unit can be evaluated without producer-supplied ad hoc rule toggles and without guessing sentence-completion semantics."
  - "Every cache entry, finding fingerprint, evidence artifact, and policy decision is attributable to an explicit analysisProfile and rule-matrix revision."
  - "An operator can scope an allowTerm or disabled rule to one exact stable unitId without widening the exception to a whole document or kind."
  - "A matrix revision change invalidates affected semantic cache and finding identity instead of silently reusing findings produced under older evaluator semantics."
nonGoals:
  - "Defining the complete initial per-language LanguageTool rule inventory in this draft; implementation must audit exact backend rule ids before seeding matrix entries."
  - "Defining producer-side unitKind names or rendered HTML encoding."
  - "Automatic migration of @1 baselines, scoped policies, cache entries, or editorial decisions."
  - "Changing backend language support or the LanguageTool version."
verificationTier: standard
acceptance:
  - probe: test
    criterion: AC-1
    file: "packages/language-tools/test/analysis-profile-matrix.test.ts"
    expect:
      exitCode: 0
    expectationSource: independent
  - probe: file-contains
    criterion: AC-1
    path: "packages/language-tools/src/analysis-profile-matrix.ts"
    pattern: "language-tools/analysis-profile-matrix@1"
    expectationSource: requirement
  - probe: file-contains
    criterion: AC-1
    path: "packages/language-tools/src/analysis-profile-matrix.ts"
    pattern: "analysis-profile-matrix-1"
    expectationSource: requirement
  - probe: test
    criterion: AC-2
    file: "packages/worker/test/languagetool.test.ts"
    expect:
      exitCode: 0
    expectationSource: independent
  - probe: file-contains
    criterion: AC-2
    path: "packages/worker/src/lib/languagetool.ts"
    pattern: "disabledRules"
    expectationSource: requirement
  - probe: test
    criterion: AC-3
    file: "packages/language-tools/test/crypto.test.ts"
    expect:
      exitCode: 0
    expectationSource: independent
  - probe: file-contains
    criterion: AC-3
    path: "packages/language-tools/src/crypto.ts"
    pattern: "language-tools/finding@2"
    expectationSource: requirement
  - probe: test
    criterion: AC-4
    file: "packages/language-tools/test/schemas.test.ts"
    expect:
      exitCode: 0
    expectationSource: independent
  - probe: file-contains
    criterion: AC-4
    path: "packages/language-tools/src/schemas.ts"
    pattern: "unitId"
    expectationSource: requirement
  - probe: test
    criterion: AC-5
    file: "packages/worker/test/segment-analysis.test.ts"
    expect:
      exitCode: 0
    expectationSource: independent
  - probe: file-contains
    criterion: AC-5
    path: "packages/worker/src/lib/segment-analysis.ts"
    pattern: "matrixRevision"
    expectationSource: requirement
  - probe: test
    criterion: AC-6
    file: "packages/worker/test/segment-analysis.test.ts"
    expect:
      exitCode: 0
    expectationSource: independent
  - probe: test
    criterion: AC-7
    file: "packages/worker/test/evaluation-engine.test.ts"
    expect:
      exitCode: 0
    expectationSource: independent
  - probe: test
    criterion: AC-8
    file: "packages/language-tools/test/schemas.test.ts"
    expect:
      exitCode: 0
    expectationSource: independent
  - probe: test
    criterion: AC-9
    file: "packages/worker/test/capabilities.test.ts"
    expect:
      exitCode: 0
    expectationSource: independent
  - probe: file-contains
    criterion: AC-9
    path: "packages/worker/src/lib/capabilities.ts"
    pattern: "language-tools/capabilities@2"
    expectationSource: requirement
---

# RFC-0002: Define analysis-profile rule treatment and unit-scoped editorial policy

## Context

Business decision D-0010 split semantic text classification into two axes: producers own `unitKind` and stable semantic identity, while Language Tools owns `analysisProfile` and evaluator semantics. RFC-0001 defines the input fields. This RFC defines what those fields mean during analysis, caching, fingerprinting, and editorial-policy matching.

The operator explicitly rejected producer-supplied arbitrary rule toggles. Language Tools must translate a closed profile into deterministic backend behavior through a versioned rule-treatment matrix. The operator also required exact stable-unit targeting in editorial policy, confirmed in guided review decision D-0014 that document scoping uses exact `documentId` rather than glob semantics, and chose correctness over backend cost optimization.

## Problem

Today `kind` is opaque metadata. It can influence cache partitioning and policy matching, but it does not change what the backend is asked to evaluate. As a result, even a perfectly extracted button label or status badge can be analyzed as though it were a complete prose sentence.

The backend request is currently only text plus language. There is no versioned service-owned artifact that says which sentence-boundary or passage-dependent rules are suppressed for an intentional fragment. If producers were allowed to pass rule toggles directly, evaluator semantics would fragment by consumer and evidence would stop being comparable.

Editorial policy also lacks exact unit targeting. A valid term in one generated credit card can be allowed only by broad language/rule/kind/document scopes, forcing operators either to repair correct source text or to weaken policy more widely than intended.

Finally, findings and caches do not carry an explicit evaluator-semantics revision. A future change in profile behavior could silently reuse results produced under older semantics.

## Decision

Language Tools owns a versioned analysis-profile rule-treatment matrix with schema `language-tools/analysis-profile-matrix@1`. The matrix maps `(analysisProfile, language)` to exact backend rule treatments. Producers cannot pass arbitrary rule ids, rule toggles, or matrix overrides.

The initial closed profile vocabulary remains `prose` and `fragment` from RFC-0001:

- `prose` means the unit is a complete sentence or complete sentence sequence; default proofreading rules apply unless editorial policy disables them.
- `fragment` means the unit is an intentional standalone label, title, heading, control string, or other non-passage unit; matrix-audited rules that depend on sentence completion or cross-sentence passage context are suppressed, while spelling and local grammar rules remain active.

`analysis-profile-matrix-1` is a draft first-revision literal derived by enhancement inference from existing typed-revision doctrine; it is subject to explicit acceptance review and does not introduce an additional operator-decided policy axis. The canonical matrix is an immutable typed artifact exported by `@warpgogol/language-tools`; the worker consumes that package artifact and never maintains a local mirror. Entries are deterministically sorted by `(profile, lang, ruleId)` and contain no duplicates. The first scalar revision is `analysis-profile-matrix-1`; revision strings use lowercase typed revision syntax and are never mutated in place. Any entry, treatment, reason, ordering rule, or interpretation change requires a new scalar revision. The matrix revision becomes an explicit input to capability composition, so a semantic matrix change also rotates the composed capability revision according to the existing capability-composition doctrine.

The matrix is seeded only after implementation audits exact LanguageTool 6.8 rule identifiers per supported language. Startup or deployment validation mechanically compares every matrix rule id with the pinned backend rule inventory for that language and recomputes `backendAudit.ruleInventoryDigest`; unknown, renamed, removed, or digest-mismatched rule inventories fail closed instead of silently becoming no-op suppressions. Matrix entries use exact rule ids and exact language codes, not wildcards, producer kinds, regexes, or freeform categories; language-independent suppressions are duplicated deliberately for each supported language in v1. Absence of an entry means the backend default treatment. An entry with treatment `suppress` is translated into the backend request's `disabledRules` parameter for that unit evaluation as a comma-joined sorted unique exact-rule list. The serialized list is bounded at 1024 rule ids. This is a new per-request serialization bound introduced by this contract, aligned with the existing capability contract's `requestOverrides.disabledRuleIds` inventory bound; it is not an already-enforced backend request behavior. Exceeding the bound is a matrix validation failure rather than a truncated request. The matrix does not concatenate units, add punctuation, infer missing context, or alter the submitted text.

`matrixRevision` is evaluator semantics. It participates in machine-readable capability composition/reporting, cache-key inputs, finding fingerprint canonicalization, evaluation evidence, and policy-review provenance. Consumers must be able to validate the active matrix revision and capability composition digest before relying on evaluation evidence; missing or incompatible capability evidence is fail-closed. A matrix change is a semantic evaluator change, not a transparent operational deploy. Semantic evaluation capability reporting uses clean-break schema `language-tools/capabilities@2` with nested `language-tools/capability-composition@2`; composition inputs carry `analysis.analysisProfileMatrix.revision` exactly equal to the active `matrixRevision`. A `@1` capability document is insufficient evidence for semantic `@2` evaluation.

The `coverage` entries remain language-level operational coverage policy; exact-unit targeting applies to `allowTerms` and `disabledRules` scopes, not as a hidden coverage override. `allow-uncovered` retains its expiry-and-reason discipline from `@1`. An empty pilot policy is exactly `allowTerms: []`, `disabledRules: []`, and `coverage: []` under the `@2` schema.

Raw backend-result cache identity separates tenant isolation from backend-output semantics. Tenant scope is included only to isolate cached artifacts between tenants; it is not claimed to change backend output. Backend-output identity is limited to exact text digest, effective language and its pinned backend-language mapping, `analysisProfile`, `matrixRevision`, pinned backend capability, normalization revision, and the exact sorted `disabledRules` serialization produced by the matrix for that unit. Those are the only backend request parameters in v1. Any future policy-independent backend request parameter must be explicitly enumerated in a contract revision and included in cache identity. `unitId`, `documentId`, `unitKind`, locators, `contractVersion`, and `policyDigest` are excluded from raw-result cache identity because they do not change backend output for identical text under the same evaluator semantics. Editorial policy is applied after raw findings are resolved and never mutates the shared raw cache entry; exact-unit scoping therefore cannot contaminate another unit that happens to have the same text.

Editorial policy becomes `language-tools/editorial-policy@2`. A policy scope may contain `lang`, `ruleId`, `unitKind`, `analysisProfile`, exact `documentId`, and exact `unitId`. For `disabledRules`, a scope-level `ruleId`, when present, must equal the entry-level `ruleId`; contradictory entries are malformed. All present scope fields are conjunctive. `documentId` and `unitId` are exact opaque identities, not globs, and matching is exact string equality only; the schema must reject `documentGlob` as an unknown field, and even glob-like characters inside `documentId` remain literal opaque characters rather than matching syntax. The retired `segmentKind` field is replaced by `unitKind` with no compatibility alias. `unitKind` scope values use the same lowercase typed-metadata syntax and 64-character maximum as input `unitKind` values. Producer-owned unit identifiers are required to be non-secret because they can persist in policy, evidence, logs, and operational diagnostics. Language Tools cannot prove whether an opaque producer id is positional; stable non-positional assignment is enforced by the producer contract, while the service enforceably rejects retired scope fields and never interprets `unitId` as a locator.

Inventory-only non-linguistic and verbatim units never reach rule-matrix evaluation. Evaluation evidence reconciles their aggregate exclusion accounting from RFC-0001 so that omission is distinguishable from coverage loss.

## Architectural fit

This RFC protects DNA-1 because producer-owned `unitKind` remains opaque while service-owned profile semantics stay inside the tenant-isolated evaluator. It protects DNA-2 because rule treatment is a pure function of unit text, language, profile, backend capability, and matrix revision — never batch position or cache state. It protects DNA-3 because policy and evidence can target exact units without persisting corpus plaintext.

## Design

### CLI surface

This RFC does not add an operator-facing CLI command. Implementation validation is package-level and service-conformance-level. The service capability document must use `language-tools/capabilities@2` and expose machine-readable capability composition evidence sufficient to attribute the active `matrixRevision` at `analysis.analysisProfileMatrix.revision`; exposing full matrix entries or a matrix-inspection endpoint may be useful later but is not required by this RFC.

### TypeScript contracts

The minimum contract shape is:

```ts
type AnalysisProfile = "prose" | "fragment";
type RuleTreatment = "suppress";

interface AnalysisProfileMatrixEntry {
  profile: AnalysisProfile;
  lang: string;
  ruleId: string;
  treatment: RuleTreatment;
  reason: string;
}

interface AnalysisProfileMatrixV1 {
  schema: "language-tools/analysis-profile-matrix@1";
  matrixRevision: string;
  backendAudit: {
    languageToolVersion: "6.8";
    ruleInventoryDigest: string; // sha256:<hex> over canonical exact-rule inventory
    auditedAt: string; // RFC 3339 timestamp
  };
  entries: AnalysisProfileMatrixEntry[];
}

interface EditorialPolicyScopeV2 {
  lang?: string;
  ruleId?: string;
  unitKind?: string;
  analysisProfile?: AnalysisProfile;
  documentId?: string;
  unitId?: string;
}

interface EditorialPolicyV2 {
  schema: "language-tools/editorial-policy@2";
  allowTerms: Array<{
    term: string;
    reason: string;
    scope?: EditorialPolicyScopeV2;
  }>;
  disabledRules: Array<{
    ruleId: string;
    reason: string;
    scope?: EditorialPolicyScopeV2;
  }>;
  coverage: Array<{
    lang: string;
    rule: "require-verified" | "allow-spell-only" | "allow-uncovered";
    expiresAt?: string;
    reason?: string;
  }>;
}
```

Finding fingerprint canonicalization becomes `language-tools/finding@2` and includes tenant scope, document id, `unitId`, effective language, offsets, rule id, matched-text digest, `analysisProfile`, and `matrixRevision`. Effective language is mandatory because enhancement Q4 makes `unitId` a locale-independent logical slot identity; the service must not rely on producer document naming to distinguish the same slot evaluated in different languages.

### File system responsibilities

| Path | Role |
|---|---|
| `packages/language-tools/src/analysis-profile-matrix.ts` | Owns the typed versioned matrix contract and deterministic treatment lookup |
| `packages/language-tools/src/schemas.ts` | Owns `editorial-policy@2` and scope validation |
| `packages/language-tools/src/crypto.ts` | Owns `language-tools/finding@2` canonical fingerprint inputs |
| `packages/worker/src/lib/languagetool.ts` | Translates resolved matrix treatment into backend `disabledRules` |
| `packages/worker/src/lib/segment-analysis.ts` | Carries profile and matrix revision through cache and per-unit result composition |
| `packages/worker/src/lib/evaluation-engine.ts` | Applies exact unit-scoped editorial policy after cache-safe raw findings are available |

### Output format

Capabilities and evaluation evidence expose the active matrix revision as typed metadata. Evidence does not need to duplicate every matrix entry; it references the immutable revision. Contract errors for unknown profiles remain structured 4xx responses.

### Failure modes

The implementation fails closed when:

- a matrix entry names an unknown profile, malformed language, empty rule id, or duplicate `(profile, lang, ruleId)` key;
- the matrix revision is absent from cache/evidence canonicalization;
- a unit has no matrix-resolvable profile because input validation was bypassed;
- editorial policy uses retired `segmentKind` or a malformed `unitId` scope;
- editorial policy combines exact `unitId` with contradictory malformed scope fields, or a policy scope would need any interpretation beyond exact opaque-string equality.

A matrix audit failure blocks startup or deployment validation rather than falling back to unversioned behavior.

## Rollout

The first matrix revision is introduced together with the `@2` input contract and dp7 pilot. Initial `prose` treatment is the audited backend default. Initial `fragment` suppressions are limited to exact rules proven during implementation to depend on sentence completion or passage context; no broad category suppression is allowed merely to reduce findings.

No `@1` policy, cache, baseline, or editorial decision is migrated automatically. The dp7 editorial queue is rebuilt from fresh evaluation evidence. Matrix changes after the first accepted revision require a new matrix revision and evidence invalidation analysis.

Matrix/profile invalidation covers raw segment-analysis cache entries, chunk-pack entries that depend on them, finding fingerprints, evaluation baselines, editorial-policy scopes that mention retired fields, evaluation results/evidence, migration exception ledgers, triage ledgers, operator review worksheets and drafts, and measurement summaries produced under the prior evaluator semantics. Physical cleanup remains a separately approved lifecycle action; logical invalidation is immediate. Reverting a matrix before adoption is cheap because no dependent evidence exists. Reverting it after baselines or operator decisions accumulate means creating another forward matrix revision and invalidating the affected `@2` evidence; there is no silent rollback to the prior semantic generation.

## Alternatives considered

1. **Producer-supplied disabled-rules arrays.** Rejected: this makes evaluator semantics consumer-specific and un-auditable.
2. **Infer fragment behavior from `unitKind`.** Rejected: `unitKind` is producer-owned provenance, while evaluator behavior is Language Tools-owned semantics.
3. **Disable broad rule categories for fragments.** Rejected: broad suppression can hide real spelling and grammar defects; the matrix must name exact audited rules.
4. **Keep positional segment policy scopes.** Rejected: layout reorder would silently retarget or orphan editorial decisions.
5. **Exclude matrix revision from fingerprints for baseline stability.** Rejected: stability under changed evaluator semantics would be false continuity.

## Risks

- Auditing exact LanguageTool rules is implementation work and may delay the pilot.
- Matrix changes intentionally invalidate parts of the editorial evidence base; operators must treat matrix revisions as semantic releases.
- A two-profile vocabulary may be too coarse for future specialized units. Extension requires a new service-owned contract revision rather than informal metadata.
- Exact-unit policies can become meaningless if producers assign unstable ids. That is a producer conformance failure detected through the Werkstatt contract, not something Language Tools should repair.

## Document readiness

- [x] DR-1: Every considered alternative has a stated reason for rejection (evidence: file:docs/rfcs/rfc-0002-define-analysis-profile-rule-treatment-and-unit-scoped-editorial-policy.md)
- [x] DR-2: The RFC enumerates every existing artifact class it invalidates or touches (evidence: file:docs/rfcs/rfc-0002-define-analysis-profile-rule-treatment-and-unit-scoped-editorial-policy.md)
- [x] DR-3: The RFC states whether the decision is reversible and at what cost (evidence: file:docs/rfcs/rfc-0002-define-analysis-profile-rule-treatment-and-unit-scoped-editorial-policy.md)

## Fixed inputs

| ID  | Value | Source | Checked by |
| --- | ----- | ------ | ---------- |
| FI-1 | `language-tools/analysis-profile-matrix@1` is the first versioned matrix schema | D-0010 service-owned matrix decision | AC-1 |
| FI-2 | `disabledRules` is the backend translation mechanism for suppressed exact rules | LanguageTool backend API parameter plus the existing service capability override inventory | AC-2 |
| FI-3 | `language-tools/finding@2` is the clean-break fingerprint canonicalization id | D-0010 stable-identity and clean-slate decisions | AC-3 |
| FI-4 | `unitId` is the exact stable-unit editorial-policy scope key | D-0010 exact-unit targeting decision | AC-4 |
| FI-5 | `matrixRevision` is mandatory evaluator-semantics provenance | D-0010 versioned rule-treatment matrix decision | AC-5 |
| FI-6 | `analysis-profile-matrix-1` is the first immutable matrix revision literal | enhancement inference from existing typed-revision doctrine | AC-1 |

## Acceptance criteria

- [x] AC-1: WHEN evaluator semantics are represented, THEN THE implementation SHALL provide a typed `language-tools/analysis-profile-matrix@1` artifact with exact rule-id entries (evidence: test:packages/language-tools/test/analysis-profile-matrix.test.ts)
- [x] AC-2: WHEN a fragment unit is sent to the backend, THEN THE implementation SHALL translate matrix suppressions into that request's `disabledRules` without altering the unit text (evidence: test:packages/worker/test/languagetool.test.ts)
- [x] AC-3: WHEN a finding fingerprint is computed, THEN THE implementation SHALL use `language-tools/finding@2` inputs including unit identity, effective language, analysis profile, matrix revision (evidence: test:packages/language-tools/test/crypto.test.ts)
- [x] AC-4: WHEN editorial policy scopes a decision, THEN THE schema SHALL accept exact `unitId` and exact `documentId` targeting while never treating document-id characters as wildcard matching syntax (evidence: test:packages/language-tools/test/schemas.test.ts)
- [x] AC-5: WHEN cached analysis is read or written, THEN THE cache descriptor SHALL include the active `matrixRevision` together with analysis profile among evaluator-semantic inputs (evidence: test:packages/worker/test/segment-analysis.test.ts)
- [x] AC-6: WHEN two units differ only by `unitId`, locator, or DOM position, THEN THE implementation SHALL produce the same raw backend findings for identical text, language, profile, backend capability, matrix revision (evidence: test:packages/worker/test/segment-analysis.test.ts)
- [x] AC-7: WHEN evaluation evidence is emitted, THEN THE evidence SHALL expose the active matrix revision while reconciling evaluated-unit counts with plaintext-free exclusion accounting (evidence: test:packages/worker/test/evaluation-engine.test.ts)
- [x] AC-8: WHEN editorial policy uses retired `segmentKind` scope semantics, THEN THE schema SHALL reject the policy (evidence: test:packages/language-tools/test/schemas.test.ts)
- [x] AC-9: WHEN service capabilities are emitted for semantic evaluation, THEN THE document SHALL use `language-tools/capabilities@2` and expose `analysis.analysisProfileMatrix.revision` in capability composition inputs (evidence: test:packages/worker/test/capabilities.test.ts)

## Implementation notes for agents

Implementation order after acceptance:

1. implement the typed matrix artifact and validation against the audited backend rule inventory;
2. thread `analysisProfile` and `matrixRevision` through backend request construction, cache descriptors, fingerprints, workflow state, and evidence;
3. migrate editorial-policy schemas to `@2` without aliases;
4. rebuild dp7 input and editorial queues from fresh producer extraction;
5. invalidate pre-matrix cache, baseline, editorial-decision, and measurement artifacts as acceptance evidence;
6. update capability documentation, package documentation, runbooks, and agent-facing examples with the matrix revision, exact-unit scope, and locale-independent unitId semantics.

## Open questions

None at draft time. Exact initial per-language rule suppressions are implementation evidence, not draft-time guesses.
