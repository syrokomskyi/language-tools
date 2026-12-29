---
id: RFC-0001
title: "Define the semantic text-unit evaluation input contract"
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
  - RFC-0002
satisfies:
  - DNA-1
  - DNA-2
  - DNA-3
versionBump: minor
promotes: [AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, AC-9, AC-10, AC-11]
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
  - "A consumer cannot submit a rendered-text evaluation unit without a stable unitId, semantic unitKind, explicit analysisProfile, and effective language."
  - "Asynchronous evaluation input bundles distinguish evaluated natural-language units from intentionally excluded non-linguistic inventory without carrying excluded plaintext."
  - "Finding, cache, coverage, and evidence identities are derived from semantic unit identity rather than DOM position."
  - "Unknown profiles, duplicate unit identifiers, missing effective languages, and undocumented object fields fail closed at schema validation."
nonGoals:
  - "Defining the producer-side rendered HTML annotation encoding; that belongs to the Werkstatt semantic text-unit contract RFC."
  - "Defining the versioned rule-treatment matrix or editorial-policy matching semantics; RFC-0002 owns those semantics."
  - "Implementing the schema migration in this draft."
  - "Preserving compatibility with language-tools/*@1 input, cache, baseline, or evidence shapes."
verificationTier: standard
acceptance:
  - probe: test
    criterion: AC-1
    file: "packages/language-tools/test/schemas.test.ts"
    expect:
      exitCode: 0
    expectationSource: independent
  - probe: file-contains
    criterion: AC-1
    path: "packages/language-tools/src/schemas.ts"
    pattern: "language-tools/check-request@2"
    expectationSource: requirement
  - probe: file-contains
    criterion: AC-11
    path: "packages/language-tools/src/schemas.ts"
    pattern: "language-tools/input-bundle@2"
    expectationSource: requirement
  - probe: file-contains
    criterion: AC-11
    path: "packages/language-tools/src/schemas.ts"
    pattern: "language-tools/evaluation-baseline@2"
    expectationSource: requirement
  - probe: test
    criterion: AC-2
    file: "packages/language-tools/test/schemas.test.ts"
    expect:
      exitCode: 0
    expectationSource: independent
  - probe: file-contains
    criterion: AC-2
    path: "packages/language-tools/src/schemas.ts"
    pattern: "unitId"
    expectationSource: requirement
  - probe: file-contains
    criterion: AC-2
    path: "packages/language-tools/src/schemas.ts"
    pattern: "documentId"
    expectationSource: requirement
  - probe: file-contains
    criterion: AC-9
    path: "packages/language-tools/src/schemas.ts"
    pattern: "unitRegistryRevision"
    expectationSource: requirement
  - probe: test
    criterion: AC-3
    file: "packages/language-tools/test/schemas.test.ts"
    expect:
      exitCode: 0
    expectationSource: independent
  - probe: file-contains
    criterion: AC-3
    path: "packages/language-tools/src/schemas.ts"
    pattern: "analysisProfile"
    expectationSource: requirement
  - probe: file-contains
    criterion: AC-3
    path: "packages/language-tools/src/schemas.ts"
    pattern: "prose"
    expectationSource: requirement
  - probe: file-contains
    criterion: AC-3
    path: "packages/language-tools/src/schemas.ts"
    pattern: "fragment"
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
    pattern: "excludedUnits"
    expectationSource: requirement
  - probe: test
    criterion: AC-5
    file: "packages/language-tools/test/schemas.test.ts"
    expect:
      exitCode: 0
    expectationSource: independent
  - probe: file-contains
    criterion: AC-5
    path: "packages/language-tools/src/schemas.ts"
    pattern: "strictObject"
    expectationSource: requirement
  - probe: test
    criterion: AC-6
    file: "packages/worker/test/segment-analysis.test.ts"
    expect:
      exitCode: 0
    expectationSource: independent
  - probe: test
    criterion: AC-7
    file: "packages/language-tools/test/schemas.test.ts"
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
    file: "packages/language-tools/test/schemas.test.ts"
    expect:
      exitCode: 0
    expectationSource: independent
  - probe: test
    criterion: AC-10
    file: "packages/worker/test/evaluation-engine.test.ts"
    expect:
      exitCode: 0
    expectationSource: independent
  - probe: test
    criterion: AC-11
    file: "packages/language-tools/test/schemas.test.ts"
    expect:
      exitCode: 0
    expectationSource: independent
  - probe: file-contains
    criterion: AC-10
    path: "packages/worker/src/lib/evaluation-engine.ts"
    pattern: "unitRegistryRevision"
    expectationSource: requirement
---

# RFC-0001: Define the semantic text-unit evaluation input contract

## Context

The first dp7 greenfield editorial review showed a systemic input defect rather than 214 independent language defects: extraction flattened independent rendered blocks into one `list-item`, so LanguageTool received a false sentence-boundary sequence. The operator stopped that acceptance lane and decided in business decision D-0010 that linguistic text-unit boundaries and types must be redesigned as a shared semantic contract, with no backwards-compatibility constraint.

The binding operator decisions relevant here are:

1. rebuild the dp7 corpus, evaluation, triage, ledger, and operator review rather than reusing stale evidence;
2. use two explicit axes — semantic `unitKind` plus evaluator-owned `analysisProfile`;
3. use stable semantic unit identity, with DOM position demoted to diagnostic locator metadata;
4. keep Language Tools owner of evaluator semantics while producers own semantic unit kind and identity;
5. inventory non-linguistic and verbatim units but do not submit them as evaluation text;
6. prefer linguistic correctness over backend cost or request-count optimization;
7. make unresolved semantics fail closed rather than guessed.

RFC-0002 defines how profiles affect analysis and policy. This RFC defines only the input and identity contract that makes those semantics possible.

## Problem

The current `language-tools/*@1` schemas model text as `segments` whose `segmentId` is merely an opaque consumer identifier. In the real first consumer that identifier was a positional DOM path, which means harmless card reordering can invalidate fingerprints, baselines, cache entries, and editorial decisions even when the language did not change.

The current schema also has no evaluator-facing distinction between a complete prose passage and an intentional standalone fragment. The opaque `kind` field is useful metadata, but it does not tell the service whether sentence-boundary punctuation and capitalization expectations apply. Conversely, sending machine tokens or intentional verbatim text as if they were natural language makes the evaluator answer the wrong question.

Finally, `@1` asynchronous bundles have no machine-checkable accounting for units that were inventoried by the producer but intentionally omitted from evaluation. That makes coverage claims ambiguous: omission can mean either an intentional non-linguistic exclusion or silent coverage loss.

## Decision

Language Tools introduces a clean-break `language-tools/*@2` semantic text-unit input contract.

The public input vocabulary uses `units` and `unitId` rather than `segments` and `segmentId`. This naming is a deliberate clean-break design choice in this draft: the transport object represents a semantic linguistic unit, not a DOM slice. The retired `@1` `profile: "proofread"` field is not carried forward; `analysisProfile` is the only evaluator-behavior field. A `documentId` is stable logical document identity supplied by the producer. It is opaque to Language Tools and must be independent of route, output-file location, visual placement, or deployment URL shape; those values belong only in diagnostic locators. Language Tools cannot verify producer stability mechanically, but it treats `documentId` as semantic identity rather than a removable hint. A `unitId` is stable semantic identity supplied by the producer. It is opaque to Language Tools, unique within its document, and must not be derived from sibling position, visual order, or a DOM path. During enhancement the operator fixed translation identity: a `unitId` identifies the stable locale-independent logical content or message slot, while `lang` remains a separate evaluation and policy axis. The same logical source slot therefore reuses the same `unitId` across locale documents when reuse is intentional; uniqueness is required only within one document, and repeated instances inside one document require stable instance or slot keys.

Document-level input carries `unitRegistryRevision` as opaque producer provenance for the versioned `unitKind` registry. Every evaluated unit carries all of the following fields:

- `unitId` — stable producer-owned semantic identity;
- `text` — the exact natural-language unit text submitted for evaluation;
- `lang` or an effective document-level language;
- `unitKind` — producer-owned semantic kind, opaque to Language Tools;
- `analysisProfile` — closed evaluator-owned behavior profile;
- optional `locator` — diagnostic-only producer locator metadata.

The initial closed `analysisProfile` vocabulary is intentionally minimal:

- `prose` — a complete sentence or complete sequence of sentences forming a passage;
- `fragment` — an intentional standalone label, title, heading, control string, or other non-passage unit.

Non-linguistic and intentional verbatim units are not valid evaluation units. They are represented in asynchronous input bundles only as aggregate `excludedUnits` accounting: counts, typed exclusion classes, and canonical digests. Exclusion class values are producer-owned closed-registry typed metadata governed by the same producer registry revision as `unitKind`; they use the same lowercase typed-metadata syntax and 64-character maximum as `unitKind`. Language Tools validates syntax and accounting consistency but does not invent or reinterpret classes. Their plaintext is not submitted to Language Tools. The producer computes one SHA-256 text digest per excluded unit over its exact UTF-8 text, then computes class and total digests over canonical JSON entries containing `documentId`, `unitId`, `unitKind`, `exclusionClass`, language, and text digest. Digests use the `sha256:` prefixed hexadecimal contract already used by the typed package. `excludedUnits` accounting is stored per document; bundle-level and evidence-level totals are derived by deterministic aggregation rather than duplicated as independently mutable totals. The canonicalization and digest helper is owned and exported by the `@warpgogol/language-tools` package so producer and service recompute byte-identical accounting instead of maintaining parallel mirrors.

The contract is strict and fail-closed. Opaque identifiers are non-empty strings of at most 256 characters without ASCII control characters or whitespace; producers should use lowercase dot/kebab semantic keys, but Language Tools does not interpret their structure. Unknown fields, unknown profiles, missing effective language, missing `unitRegistryRevision`, duplicate `unitId` values within a document, empty text, and malformed exclusion accounting are validation errors. Language Tools does not infer a missing profile, repair a producer identity, or guess whether a unit is prose.

## Architectural fit

This RFC protects DNA-1 by keeping producer identity opaque and tenant-scoped while making the semantic distinction explicit rather than reverse-engineered. It protects DNA-2 because a unit's analysis input no longer depends on DOM position or batch accident. It protects DNA-3 because intentionally excluded inventory is represented by counts and digests rather than plaintext.

The split of ownership is explicit:

- Language Tools owns the closed `analysisProfile` vocabulary and rejects unknown values;
- producers own `unitKind`, stable identity assignment, and the mapping from their kinds to profiles;
- locators are diagnostic evidence, never identity and never cache or fingerprint inputs.

## Design

### CLI surface

This RFC does not add a user-facing kernel command. Implementation is validated through package tests and service/API conformance tests. A future operational command may inspect bundle statistics, but it is not required by this contract.

### TypeScript contracts

`language-tools/evaluation-baseline@2` is a draft contract literal derived by enhancement inference from service-owned fingerprint semantics; it is subject to explicit acceptance review and does not introduce an additional operator-decided policy axis.

The minimum shape is:

```ts
type AnalysisProfile = "prose" | "fragment";

interface SemanticTextUnitInput {
  unitId: string;
  text: string;
  lang?: string;
  unitKind: string;
  analysisProfile: AnalysisProfile;
  locator?: {
    label?: string;
  };
}

interface CheckRequestV2 {
  schema: "language-tools/check-request@2";
  tenantNamespace: string;
  documentId: string;
  unitRegistryRevision: string;
  lang?: string;
  detailLevel?: "minimal" | "standard" | "diagnostic";
  units: SemanticTextUnitInput[];
}

interface ExcludedUnitsAccounting {
  count: number;
  digest: string;
  classes: Array<{
    exclusionClass: string;
    count: number;
    digest: string;
  }>;
}

interface EvaluationDocumentV2 {
  documentId: string;
  unitRegistryRevision: string;
  lang?: string;
  units: SemanticTextUnitInput[];
  excludedUnits?: ExcludedUnitsAccounting;
}

interface EvaluationBaselineEntryV2 {
  fingerprint: string;
  note?: string;
}

interface EvaluationBaselineV2 {
  schema: "language-tools/evaluation-baseline@2";
  entries: EvaluationBaselineEntryV2[];
}

interface EditorialPolicyV2 {
  schema: "language-tools/editorial-policy@2";
  // Entry shape is owned by RFC-0002.
}

interface InputBundleV2 {
  schema: "language-tools/input-bundle@2";
  bundleRevision: string;
  tenantNamespace: string;
  createdAt: string; // RFC 3339 timestamp
  corpus: {
    schema: string; // opaque producer corpus schema provenance
    documents: EvaluationDocumentV2[];
  };
  policy: EditorialPolicyV2;
  baseline: EvaluationBaselineV2;
  editorial: {
    revision: string; // opaque producer editorial provenance
  };
}
```

Exact schema validation remains strict-object validation in `packages/language-tools/src/schemas.ts`. The TypeScript shape above is contractual, not an implementation prescription. `bundleRevision` and `editorial.revision` are bounded opaque provenance strings, not semver requirements. Baseline entries are unique `language-tools/finding@2` fingerprints; no positional or `@1` fingerprint is valid in a `@2` baseline. Canonical bundle digests are SHA-256 over the UTF-8 canonical JSON of the complete strict bundle. Corpus, policy, and baseline component digests are SHA-256 over their canonical JSON subobjects. The same typed package owns canonicalization and digest helpers; consumers must not mirror the algorithm locally.

Collection and scalar bounds are contractual, not implementation details. `CheckRequestV2.units` must contain at least one evaluated unit; an interactive request has no exclusion accounting, so an empty unit list is malformed. `InputBundleV2.corpus.documents` must contain at least one document, and `documentId` must be unique within one input bundle. `EvaluationDocumentV2.units` may be empty only when `excludedUnits` is present and accounts for at least one excluded unit; an evaluation document with neither evaluated nor excluded inventory is vacuous and invalid. `unitId` must be unique within its document. A present `locator.label` is non-empty and at most 256 characters. When `excludedUnits` is present, its count must be positive, equal the sum of its class counts, and carry at most one entry per `exclusionClass`; a document with no excluded units omits the field entirely.

### File system responsibilities

| Path | Role |
|---|---|
| `packages/language-tools/src/schemas.ts` | Owns the versioned public input, bundle, policy-adjacent, response, and evidence schemas |
| `packages/worker/src/lib/segment-analysis.ts` | Consumes semantic unit identity and profile in analysis/cache semantics |
| `packages/language-tools/src/crypto.ts` | Owns canonical fingerprint identity inputs |
| `packages/worker/src/**` | Enforces request validation at the service boundary |
| `packages/measure/src/**` | Produces measurement inputs only through the typed `@2` contract |

### Output format

Validation failures remain typed contract errors. A request containing an unknown profile or duplicate `unitId` returns a structured 4xx error; it is never partially evaluated. Evaluation evidence uses `unitId` in coverage, results, finding identity inputs, and artifact metadata. Artifact upload, one-shot consumption, retention cleanup, idempotent evaluation replay, and tenant/global inflight control remain service-owned lifecycle behavior; this input contract does not weaken or redefine those operational controls. Existing byte/count caps remain enforceable capability constraints unless a later capability revision explicitly changes them — correctness-first does not mean unbounded input.

Public schema versioning follows the same clean-break rule across the evaluation family: every public request, response, or evidence schema whose payload carries semantic unit identity, unit-derived findings, or references the `@2` unit-bearing evaluation flow moves to `@2`. This includes at least `language-tools/check-response@2`, `language-tools/evaluation-create@2`, `language-tools/evaluation-created@2`, `language-tools/evaluation-input-artifact-create@2`, `language-tools/evaluation-input-artifact-created@2`, `language-tools/evaluation-result@2`, and `language-tools/evaluation-evidence@2`, beside the input, baseline, policy, finding, capabilities, and capability-composition literals already named by this wave. Unit-free operational envelopes such as `language-tools/health@1` and `language-tools/error@1` retain their existing literals unless their own payloads change. Internal cache, encryption, probe, and measurement artifact schemas are versioned implementation artifacts rather than public compatibility surfaces; any of them whose semantics carry positional identity or pre-matrix evaluator semantics is logically invalidated rather than reinterpreted.

### Failure modes

The service fails closed when:

- `analysisProfile` is absent or outside the closed registry;
- `unitId` is absent, empty, duplicated within a document, or syntactically invalid;
- neither document nor unit supplies an effective language;
- `unitRegistryRevision` is absent or syntactically invalid;
- `unitKind` is absent, violates the lowercase typed-metadata syntax (`[a-z0-9][a-z0-9._-]*`), or exceeds 64 characters;
- `excludedUnits` accounting is malformed, internally inconsistent, or includes plaintext;
- unknown fields appear in strict input objects.

A locator may be absent. When present, it is diagnostic only and must not alter validation success, cache identity, finding identity, or policy matching.

## Rollout

There is no compatibility layer and no automatic migration from `@1`. The dp7 pilot is the first consumer of `@2`; other consumers adopt only after the shared Werkstatt rendered-unit contract and the dp7 pilot pass end to end.

The following pre-`@2` artifact classes are logically invalidated as acceptance evidence and must never be reused as target-state input, baselines, or editorial decisions: positional evaluation input bundles and uploaded input artifacts; evaluation results, evidence, coverage facts, and finding fingerprints; segment/chunk cache entries keyed under `@1` semantics; baseline candidates and accepted baseline entries; migration exception ledgers; dp7 triage ledgers, review boards, operator plaintext worksheets, decision drafts, and review wizard state; measurement summaries whose unit population or cost shape depends on positional segmentation. They may remain local historical artifacts only until separately approved cleanup. Platform evidence unrelated to segmentation semantics — deployment, provisioning, container/SBOM/vulnerability scanning, admission control, retention mechanics, and cache mechanics evidence — is not invalidated by this contract.

Cost and latency measurements from `@1` remain historical measurements of the old segmentation shape. They are not target-state evidence for `@2` because correctness takes priority and the unit population intentionally changes. The design is reversible cheaply before producer adoption. After rendered-unit generation, service evidence, and editorial decisions accumulate, reversal would mean invalidating the `@2` evidence base as well; there is no zero-cost rollback to positional identity.

## Alternatives considered

1. **Keep `segmentId` but document that it must be stable.** Rejected: it preserves the wrong mental model and invites producers to keep passing positional paths under a neutral name.
2. **Infer profiles from `unitKind` inside Language Tools.** Rejected: that reverses ownership and couples the service to producer taxonomies.
3. **Let producers pass arbitrary rule toggles.** Rejected: producer-controlled toggles dissolve evaluator semantics and make cross-producer evidence incomparable.
4. **Submit non-linguistic units with a `skip` flag.** Rejected: it still sends text that should not be evaluated and creates a plaintext-bearing path for no analytical benefit.
5. **Preserve `@1` as an alias during migration.** Rejected by the operator's no-backwards-compatibility constraint and because aliasing would preserve ambiguous semantics.

## Risks

- Producer implementation cost increases because semantic identity must be explicit and stable.
- The number of evaluated units may increase, raising backend work; this is accepted because correctness is the priority.
- If producers assign unstable identifiers, editorial decisions will churn. The contract makes that a producer conformance failure rather than a service guessing problem.
- The initial two-profile vocabulary may later prove insufficient. Extending it requires a versioned Language Tools contract change, not ad hoc producer metadata.

## Document readiness

- [x] DR-1: Every considered alternative has a stated reason for rejection (evidence: file:docs/rfcs/rfc-0001-define-the-semantic-text-unit-evaluation-input-contract.md)
- [x] DR-2: The RFC enumerates every existing artifact class it invalidates or touches (evidence: file:docs/rfcs/rfc-0001-define-the-semantic-text-unit-evaluation-input-contract.md)
- [x] DR-3: The RFC states whether the decision is reversible and at what cost (evidence: file:docs/rfcs/rfc-0001-define-the-semantic-text-unit-evaluation-input-contract.md)

## Fixed inputs

| ID  | Value | Source | Checked by |
| --- | ----- | ------ | ---------- |
| FI-1 | `language-tools/check-request@2` is the clean-break interactive request schema | D-0010 clean-slate decision | AC-1 |
| FI-2 | `unitId` is the stable locale-independent logical-slot identity field | D-0010 stable-identity decision plus enhancement Q4 | AC-2 |
| FI-3 | `analysisProfile` is the evaluator-owned behavior field | D-0010 two-axis decision | AC-3 |
| FI-4 | `prose` is the complete-passage analysis profile | this draft's proposed initial closed vocabulary | AC-3 |
| FI-5 | `fragment` is the standalone-fragment analysis profile | this draft's proposed initial closed vocabulary | AC-3 |
| FI-6 | `excludedUnits` is plaintext-free aggregate accounting for inventory-only units | D-0010 inventory-yes/eval-no decision | AC-4 |
| FI-7 | `unitRegistryRevision` is mandatory opaque producer provenance for versioned unit kinds | D-0010 versioned unit-kind decision | AC-9 |
| FI-8 | `language-tools/input-bundle@2` is the clean-break asynchronous bundle schema | D-0010 clean-slate decision plus the existing `@1` bundle shape | AC-11 |
| FI-9 | `language-tools/evaluation-baseline@2` is the clean-break baseline schema for versioned finding fingerprints | enhancement inference from service-owned fingerprint semantics | AC-11 |
| FI-10 | `documentId` is stable logical document identity independent of route or file location | enhancement Q6 operator decision | AC-2 |

## Acceptance criteria

- [x] AC-1: WHEN a consumer submits interactive check input, THEN THE schema SHALL require `language-tools/check-request@2` (evidence: test:packages/language-tools/test/schemas.test.ts)
- [x] AC-2: WHEN a document contains evaluated units, THEN THE schema SHALL require a unique non-empty `unitId` for every unit in that document (evidence: test:packages/language-tools/test/schemas.test.ts)
- [x] AC-3: WHEN a unit is evaluated, THEN THE schema SHALL require an explicit `analysisProfile` whose value is `prose` or `fragment` (evidence: test:packages/language-tools/test/schemas.test.ts)
- [x] AC-4: WHEN a producer omits inventory-only units from evaluation, THEN THE asynchronous input bundle SHALL represent them only through consistent `excludedUnits` counts, classes, and digests (evidence: test:packages/language-tools/test/schemas.test.ts)
- [x] AC-5: WHEN input contains unknown fields, malformed exclusion accounting, duplicate identities, or no effective language, THEN THE schema SHALL reject the complete input without partial evaluation (evidence: test:packages/language-tools/test/schemas.test.ts)
- [x] AC-6: WHEN locator metadata is present, THEN THE implementation SHALL exclude it from cache identity, finding identity, editorial-policy matching (evidence: test:packages/worker/test/segment-analysis.test.ts)
- [x] AC-7: WHEN evaluation evidence is emitted, THEN THE evidence SHALL identify evaluated text through `unitId` rather than DOM position or positional segment identity (evidence: test:packages/language-tools/test/schemas.test.ts)
- [x] AC-8: WHEN a consumer submits the retired `@1` shape, THEN THE schema SHALL reject the complete input (evidence: test:packages/language-tools/test/schemas.test.ts)
- [x] AC-9: WHEN a document is validated, THEN THE schema SHALL require a non-empty bounded `unitRegistryRevision` value (evidence: test:packages/language-tools/test/schemas.test.ts)
- [x] AC-10: WHEN evaluation evidence is emitted, THEN THE evidence SHALL carry `unitRegistryRevision` as opaque producer provenance (evidence: test:packages/worker/test/evaluation-engine.test.ts)
- [x] AC-11: WHEN asynchronous evaluation input is submitted, THEN THE schema SHALL require `language-tools/input-bundle@2` with a `language-tools/evaluation-baseline@2` baseline object (evidence: test:packages/language-tools/test/schemas.test.ts)

## Implementation notes for agents

Implementation order after acceptance:

1. replace public schemas and typed package exports with `@2` semantic-unit shapes;
2. update cache, fingerprint, coverage, workflow, and evidence canonicalization atomically;
3. update measurement tooling to emit and consume only typed `@2` artifacts;
4. run the dp7 pilot against fresh Werkstatt rendered-unit extraction;
5. invalidate pre-`@2` input, cache, baseline, editorial-decision, and measurement artifacts as acceptance evidence;
6. update package documentation, operator runbooks, measurement tooling language, and agent-facing examples so public vocabulary consistently uses units rather than segments.

## Open questions

None at draft time. Exact rule treatment by profile is intentionally answered in RFC-0002, not here.
