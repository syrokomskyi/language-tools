---
rfcId: RFC-0001
planId: PLAN-RFC-0001-01
status: draft
owner: architecture
createdAt: 2026-12-29
updatedAt:
scope:
  apps: []
  packages:
    - packages/language-tools
    - packages/worker
    - packages/measure
  services: []
  docs:
    - README.md
    - RELEASING.md
    - NEXT_STEPS.md
    - packages/language-tools/README.md
    - docs/correctness.yaml
    - docs/rfcs/rfc-0001-define-the-semantic-text-unit-evaluation-input-contract.md
---

# Implementation Plan: RFC-0001 — Define the semantic text-unit evaluation input contract

> Wave-closure amendment (queue decision Q-3): implement the RFC-0001 semantic-unit foundation first and RFC-0002 matrix semantics second, but close/stamp the coupled wave only after both implementations are coherent. RFC-0001's `evaluation-baseline@2` contract already requires `finding@2`, while RFC-0002 owns the matrix revision inside that fingerprint generation; stamping a transitional pre-matrix evaluator would certify a generation the accepted contracts do not define. Steps below remain the implementation order; the verifier/review/evidence/stamp ceremony is joint unless a step explicitly says otherwise.

## 1. Objectives

- [ ] Objective 1 — replace every public unit-bearing schema with strict `language-tools/*@2` semantic-unit shapes while keeping unit-free `health@1` and `error@1` envelopes unchanged — AC-1, AC-5, AC-7, AC-8, AC-9, AC-11.
- [ ] Objective 2 — implement opaque stable `documentId`/`unitId`, mandatory effective language, `unitKind`, `analysisProfile`, and `unitRegistryRevision` validation with no positional fallback — AC-2, AC-3, AC-5, AC-9.
- [ ] Objective 3 — implement plaintext-free excluded-unit accounting and export the deterministic canonicalization/digest helpers from `@warpgogol/language-tools` — AC-4, AC-5.
- [ ] Objective 4 — migrate interactive check, cache binding, asynchronous artifact/evaluation workflow, evidence, store metadata, measurement input, and conformance fixtures atomically from segments to units — AC-6, AC-7, AC-10.
- [ ] Objective 5 — retire positional migration/tooling rather than adapting it; migrate or intentionally rewrite every remaining probe/script/example to typed `@2` artifacts — AC-8, AC-11.
- [ ] Objective 6 — use independent verifier authorship for every probe-named test file, add the temporary correctness-manifest pins required by the stamp gate, review/fix, emit evidence, and stamp honestly — all ACs.

## 2. Affected artifacts

### 2.1 Code and commands

No operating-system, Forge, or CLI command is added, changed, or removed. The HTTP route surface stays `/v1/*`; schema literals move to `@2` inside those routes.

- `packages/language-tools/src/schemas.ts` — primary public contract rewrite:
  - `check-request@2`, `check-response@2`;
  - `evaluation-create@2`, `evaluation-created@2`;
  - `evaluation-input-artifact-create@2`, `evaluation-input-artifact-created@2`;
  - `evaluation-result@2`, `evaluation-evidence@2`;
  - `input-bundle@2`, `evaluation-baseline@2`, `editorial-policy@2` schema shell;
  - unit-bearing internal response/detail shapes use `unitId`/`unitKind`/`analysisProfile`/`unitRegistryRevision` rather than `segmentId`/`kind`/`profile`.
  - Unit-free `language-tools/health@1` and `language-tools/error@1` remain byte-compatible in schema literal and purpose.
- `packages/language-tools/src/excluded-units.ts` — new exported helper module owning canonical excluded-unit entries, per-document accounting, deterministic cross-document aggregation, and digest semantics.
- `packages/language-tools/src/input-bundle.ts` — counts, canonical component digests, exact bundle digest, and deterministic exclusion aggregation.
- `packages/language-tools/src/crypto.ts` — finding fingerprint input vocabulary moves from `segmentId` to `unitId`; the `@1` positional input shape is removed rather than aliased.
- `packages/language-tools/src/capability.ts` and `constants.ts` — semantic-unit/cache capability revision surface; `CLIENT_VERSION` and package version move to `0.2.0`; no `segment-atomic` capability semantic survives.
- `packages/language-tools/src/conformance.ts` plus `fixtures/conformance/public-goldens-v1.json` — conformance corpus becomes a unit corpus (new measurement revision, `unitId`, `unitKind`, `analysisProfile`, current capability revision).
- `packages/language-tools/src/client.ts` — typed client compiles against `@2`; `/v1` paths remain unchanged.
- `packages/language-tools/src/migration.ts` — positional shadow-reconciliation machinery is removed. If any unit-free migration-exception envelope is retained, it must be justified as historical operational evidence only and must not expose positional unit identity; do not silently preserve dead shadow-migration exports.
- `packages/language-tools/src/index.ts` — export the exclusion helpers and the rewritten contract surface.
- `packages/worker/src/lib/check.ts` — interactive request parsing, validation, coverage/result composition, byte/count limits, and metering metadata use units.
- `packages/worker/src/lib/segment-analysis.ts` — despite the historical filename, analysis input/output types and cache binding consume semantic units. Raw cache artifacts become a new unit-analysis family, not reinterpreted segment artifacts. Locator is never a cache or fingerprint input.
- `packages/worker/src/lib/languagetool.ts` — bind fingerprints with `unitId` and effective language; response normalizers keep exact UTF-16 offset semantics.
- `packages/worker/src/lib/evaluation-chunks.ts` — internal control/chunk/result schemas become `@2` unit-bearing implementation artifacts; chunking/counting uses `units`; documents with zero evaluated units are not emitted as analyzable chunks but their exclusion accounting remains in control/evidence.
- `packages/worker/src/lib/evaluation-engine.ts` — strict bundle validation, effective-language resolution, coverage, analysis, baseline diff, verdict, exclusion reconciliation, and evidence assembly.
- `packages/worker/src/workflow.ts` — encrypted input artifact consumption, encrypted control/chunks, scheduling, result assembly, retention/error paths all use the `@2` control/chunk contracts.
- `packages/worker/src/index.ts` — public response literals, artifact counts, idempotency request digests, and capability-aware evaluation request identity. Artifact-upload idempotency remains bundle-only; evaluation creation request digest additionally binds the validated capability composition digest because identical input under changed evaluator semantics is a different semantic evaluation.
- `packages/worker/src/lib/evaluation-store.ts` — evaluated/excluded unit count metadata and renamed D1 mappings.
- `packages/worker/migrations/0003_semantic_unit_counts.sql` — forward operational metadata migration. Do not rewrite already-applied `0001`/`0002`; add a new migration that renames segment-count columns to explicit unit-count names and adds excluded-unit count columns where needed. This is operational metadata migration only, not migration of `@1` evidence/baselines/editorial decisions.
- `packages/worker/src/lib/interactive-metering.ts` — metering metadata vocabulary becomes unit-based and still stores no text or identifiers beyond the allowed tenant/count metadata.
- `packages/worker/src/lib/capabilities.ts` — capabilities document literal becomes `language-tools/capabilities@2` when the composition surface is updated in the dependent RFC-0002 step; the `@2` schema shell may be introduced here only as needed for compilation.
- Every implementation-owned non-probe test currently encoding `@1` (`contract.test.ts`, `conformance.test.ts`, `capability.test.ts`, `migration.test.ts`, `check.test.ts`, `evaluation-chunks.test.ts`, `evaluation-crypto.test.ts`, `evaluation-retention.test.ts`, `interactive-metering.test.ts`, `languagetool.test.ts` only if not treated as RFC-0002 probe surface, cache lifecycle/admission/schedule/workflow tests as applicable). Do not touch probe-owned files listed below.
- `packages/measure/src/index.ts` — sample interactive measurement request emits `check-request@2` with prose units and reports unit counts.
- `scripts/probe-conformance.mjs`, `probe-private-conformance.mjs`, `probe-cache-orphan-lifecycle.mjs`, `probe-capability-composition.mjs`, `probe-interactive-metering.mjs`, `probe-observability-privacy.mjs`, `probe-production-controls.mjs`, `probe-retention-efficacy.mjs`, `probe-evaluation-admission.mjs`, `run-evaluation-measurement.mjs`, `compare-evaluation-evidence.mjs`, `analyze-evaluation-workflow.mjs`, `calculate-evaluation-usage-cost.mjs` — migrate input construction and evidence vocabulary to `@2` or explicitly narrow/retire obsolete positional modes.
- Delete `scripts/probe-shadow-migration.mjs` and `scripts/build-werkstatt-evaluation-input.mjs`, and remove their package-script entry where present. Do not “modernize” positional migration into a semantic adapter; Werkstatt owns producer projection.
- `package.json` / `pnpm-lock.yaml` only for package version/workspace metadata if changed; no new runtime dependency is expected.

#### Probe-owned files — implementer must not edit

The implementer must not create, edit, delete, or rename these files after RFC acceptance. They are independent-verifier surfaces:

- `packages/language-tools/test/schemas.test.ts` (new verifier-authored file);
- `packages/worker/test/segment-analysis.test.ts` (complete verifier rewrite in-place);
- `packages/worker/test/evaluation-engine.test.ts` (complete verifier rewrite in-place).

Any implementer edit to one of these paths poisons the `expectationSource: independent` origin derivation. Implementation may leave them red temporarily; the verifier phase rewrites them before the heavy gate. Because package `tsconfig.json` files include `test/`, stale probe files also make full `build:check` red during implementation: use scratch/source-only TypeScript checks and targeted implementation-owned vitest runs while migrating, never weaken the tracked tsconfig and never edit the probe files merely to make compilation green.

### 2.2 Configuration and data

- `packages/worker/migrations/0003_semantic_unit_counts.sql` — operational metadata migration described above.
- `docs/correctness.yaml` — add promoted-AC entries required by RFC-IMP-16 before stamping, anchored to new `@ai-invariant` markers. Because these entries reference an RFC first introduced on this branch, they are temporary in this session: after the successful stamp they must be removed again in the sanctioned deferral commit before integration, captured as deferred remediation, and restored in a follow-up micro-session once the implemented RFC is on develop.
- `docs/queues/session-20261229-0904.decisions.yaml` — append only if an emergent implementation decision survives the self-resolution ladder or a hard stop parks the item.
- No secrets, deployment credentials, npm tokens, remote publication configuration, or producer corpus plaintext are added.

### 2.3 Documentation and specs

Rule/documentation edits are one late pass immediately before evidence emission:

- `README.md`, `packages/language-tools/README.md`, `RELEASING.md`, `NEXT_STEPS.md` — replace segment/input examples with unit examples; remove shadow-migration and positional Werkstatt-builder instructions; document the exact-empty baseline/policy shape and logical invalidation boundary.
- `docs/correctness.yaml` — temporary promoted-AC pins described above.
- New non-trivial source files in `packages/` carry Compass `MODULE_CONTRACT` and `CHANGE_SUMMARY` blocks as required by the implementation skill, even though most pre-existing product files predate that convention; do not mass-edit untouched legacy files solely to add headers.
- New invariant anchors:
  - `INV-semantic-input-01` in `packages/language-tools/src/schemas.ts` — strict semantic-unit input and exclusion accounting validation, checked by `test:packages/language-tools/test/schemas.test.ts`.
  - `INV-unit-identity-01` in `packages/worker/src/lib/segment-analysis.ts` — semantic unit identity and locator exclusion in analysis/cache binding, checked by `test:packages/worker/test/segment-analysis.test.ts`.
  - `INV-unit-evidence-01` in `packages/worker/src/lib/evaluation-engine.ts` — unit evidence provenance and plaintext-free accounting reconciliation, checked by `test:packages/worker/test/evaluation-engine.test.ts`.
- `docs/rfcs/rfc-0001-...md` is otherwise implementation-frozen except for evidence annotations/stamping performed by the governed stamp flow.

### 2.4 Validation and pipelines

- `docs/rfcs/verification/rfc-0001.generated.yaml` — emitted acceptance evidence.
- `docs/reviews/acceptance/rfc-0001-verifier-2026-12-29.md` — verifier authorship/provenance report referenced by verifier commit trailers.
- `docs/reviews/code/<moduleFolder>/review-YYYY-MM-DD-HH-MM-<moduleFolder>.md` — implementation review closure evidence.
- `docs/correctness/reviews/` — the joint oracle-review record for the temporary promoted-AC contour. The review is required because this wave adds manifest oracles, even though the entries are later deferred/removed for branch-first integration topology.

## 3. Step sequence

### Step 1. Public `@2` schema and canonical helper foundation

**Goal:** establish the complete typed contract before worker migration.

**Agent actions:**

- Rewrite `schemas.ts` around a shared `semanticTextUnitSchema` with fields exactly `unitId`, `text`, optional `lang`, `unitKind`, `analysisProfile`, optional `locator.label`.
- Define opaque identifiers as non-empty strings of at most 256 characters with no ASCII control characters or whitespace. Do not enforce lowercase semantic-key style; that is producer guidance, not service interpretation.
- Define typed metadata (`unitKind`, exclusion classes) with lowercase `[a-z0-9][a-z0-9._-]*`, maximum 64 characters.
- Make `analysisProfile` a required closed enum `prose|fragment` on every evaluated unit. Remove `profile: "proofread"` entirely.
- Implement strict `check-request@2`: top-level `documentId`, `unitRegistryRevision`, optional document `lang`, optional `detailLevel`, and non-empty `units`; reject unknown fields, duplicate `unitId`, missing effective language, empty text, and retired `@1` shape/fields.
- Implement strict `evaluation-document` shape: `documentId`, `unitRegistryRevision`, optional `lang`, `units`, optional `excludedUnits`. `units` may be empty only when exclusion accounting is present and positive; a document with neither evaluated nor excluded units is invalid.
- Implement `excludedUnits` accounting shape: positive `count`; `classes` sorted or validated deterministically with at most one entry per `exclusionClass`; class counts positive and summing exactly to total; digests use `sha256:<64 lowercase hex>`; strict objects reject plaintext or per-unit entries.
- Implement `input-bundle@2`, exact `evaluation-baseline@2`, and the `editorial-policy@2` shell. Baseline entries remain unique fingerprint/note objects. Policy entry details are completed under RFC-0002 but the strict shell must already reject retired `segmentKind`/`documentGlob` fields.
- Move every unit-bearing public response/evidence literal to `@2`. Coverage facts and evaluation finding wrappers carry `documentId`, `unitId`, effective `lang`, `unitKind`, and `analysisProfile`; no positional segment identity remains.
- Add evidence provenance for per-document `unitRegistryRevision` values. Recommended shape: a top-level strict `unitRegistryRevisions: [{ documentId, unitRegistryRevision }]` array on evaluation evidence and top-level `unitRegistryRevision` on interactive check responses.
- Implement `excluded-units.ts`:
  - input entries contain `documentId`, `unitId`, `unitKind`, `exclusionClass`, resolved effective `lang`, and exact plaintext `text` only at the producer/helper boundary;
  - per-unit text digest is SHA-256 over exact UTF-8 text;
  - canonical plaintext-free entries contain exactly `documentId`, `unitId`, `unitKind`, `exclusionClass`, `lang`, `textDigest`;
  - entries are sorted deterministically by canonical JSON or by the document-unique `unitId` with the ordering documented in code;
  - per-class and total digests are SHA-256 over canonical JSON of the relevant sorted plaintext-free entries;
  - cross-document aggregation is derived from document accounting, never independently claimed;
  - export types and helpers through `index.ts`.
- Update `input-bundle.ts` so `inputBundleCounts` returns documents, evaluated units, excluded units, and chars; `summarizeEvaluationInputBundle` computes canonical bundle/corpus/policy/baseline digests and derived exclusion totals.
- Add `@ai-invariant[INV-semantic-input-01]` in `schemas.ts` naming the verifier test path. Do not create that test file.
- Update implementation-owned package tests except `schemas.test.ts`; delete/adjust migration tests according to the retirement decision.

**Validation:**

- `pnpm --filter @warpgogol/language-tools build:check`
- `pnpm --filter @warpgogol/language-tools exec vitest run test/contract.test.ts test/conformance.test.ts test/capability.test.ts test/migration.test.ts` after those implementation-owned files are migrated; `schemas.test.ts` is deliberately absent/red until verifier authorship.

**Completion criterion:** the package typechecks and exposes only `@2` semantic-unit input/bundle/baseline/policy-adjacent shapes plus retained unit-free envelopes; no source export accepts `segments`, `segmentId`, `kind`, `documentGlob`, or `profile: "proofread"` as public evaluation input.

**Human review:** no.

---

### Step 2. Interactive check and unit-analysis cache boundary

**Goal:** interactive evaluation consumes units end-to-end and locator/positional data cannot affect identity.

**Agent actions:**

- Rewrite interactive parsing/validation in `check.ts` for `check-request@2`; enforce existing byte/count caps using renamed unit-count semantics without weakening caps.
- Effective language resolution is unit `lang` then document `lang`; unsupported languages produce coverage facts but no backend call.
- Rewrite `SegmentAnalysisInput`/output semantics in `segment-analysis.ts` to unit semantics while keeping the filename. Use names such as `UnitAnalysisInput` internally if helpful, but preserve exported compatibility only where implementation-owned callers require it; no public `@1` alias.
- Move cache artifact family to unit semantics, for example `language-tools/unit-analysis-cache@1` with matching new key/payload/AAD literals. Never reinterpret `segment-analysis-cache@2` objects.
- At this RFC-0001 stage include tenant isolation digest, effective language/backend mapping, exact text digest under the identity normalization revision, analysis profile, backend capability pin, and cache format revisions in cache identity. Do not include locator. Editorial policy is not part of raw cache identity; the final exact backend-output key contour is completed in RFC-0002 with matrix revision and disabled-rule serialization.
- Update cache object paths from positional `/segments/` vocabulary to unit vocabulary. Existing objects are logically orphaned; lifecycle cleanup may delete them through ordinary retention/orphan logic but must not read them as valid `@2` artifacts.
- Update fingerprint binding in `languagetool.ts`/`crypto.ts` to `unitId` and effective language. Do not include locator. Keep exact matched-text hashing and UTF-16 offset bounds behavior.
- Update interactive response composition: results/coverage identify `unitId`; response literal `check-response@2`; detail-level shaping remains unchanged in principle.
- Update interactive metering to count units/chars and rename metadata fields through the new migration; never persist plaintext, `unitId`, document id, or locator labels in metering.
- Add `@ai-invariant[INV-unit-identity-01]` in `segment-analysis.ts` naming the verifier test path. Do not edit `packages/worker/test/segment-analysis.test.ts`.
- Migrate implementation-owned `check.test.ts`, cache lifecycle, interactive metering, conformance, and related non-probe tests. Leave probe-owned `segment-analysis.test.ts` red until verifier rewrite.

**Validation:**

- `pnpm --filter @warpgogol/language-tools-worker build:check` (use the actual package name from `packages/worker/package.json`)
- targeted implementation-owned worker tests excluding `test/segment-analysis.test.ts` and `test/evaluation-engine.test.ts`.

**Completion criterion:** an interactive `@2` request typechecks and flows through validation, backend binding, cache lookup/write, response shaping, and metering with no public segment vocabulary; retired `@1` input fails closed at the boundary.

**Human review:** no.

---

### Step 3. Asynchronous input artifacts, chunk workflow, store metadata, and evidence

**Goal:** the asynchronous evaluation lane accepts only `@2` bundles and emits unit-attributed evidence with honest exclusion accounting.

**Agent actions:**

- Rewrite `evaluation-chunks.ts` internal schemas to `@2` implementation artifacts (`evaluation-input-control@2`, `evaluation-input-chunk@2`, `evaluation-chunk-result@2` or new unit-named families). Preserve encryption/AAD binding, one-shot input artifact consumption, input expiry, chunk byte/count caps, and fail-closed artifact validation.
- Flatten/chunk evaluated units only. Preserve consecutive same-document regrouping. Carry `unitRegistryRevision` and per-document `excludedUnits` in control metadata so evidence can reconcile documents whose evaluated `units` array is empty.
- Rename chunk descriptor/count fields to `unitCount` or explicit `evaluatedUnitCount`; update DTOs, workflow scheduling, and result assembly atomically.
- Implement `0003_semantic_unit_counts.sql` and update `evaluation-store.ts` mappings. Use explicit names such as `evaluated_unit_count` and `excluded_unit_count` for evaluation/artifact records; interactive metering uses `unit_count`/`checked_unit_count`. Do not delete historical rows.
- Update artifact-created response counts to `documents`, `evaluatedUnits`, `excludedUnits`, `chars`; update D1 record construction and idempotent replay body.
- Add the validated capability composition digest to evaluation creation request digest computation. Do not add it to artifact upload request digest.
- Rewrite `evaluation-engine.ts` limit enforcement and coverage analysis for units. Replace `maxSegments`/`maxSegmentChars` constant names or usages with explicit unit names while preserving numeric caps.
- Apply editorial policy after raw cached findings are bound to the current unit. Even before RFC-0002 completes the scope redesign, matching must never read `locator`.
- Build `evaluation-evidence@2` with:
  - `unitId`-based coverage/findings;
  - per-document `unitRegistryRevision` provenance;
  - deterministic aggregate exclusion accounting derived from control/input documents;
  - evaluated/excluded unit counts sufficient to distinguish omission from coverage loss;
  - baseline diff using only `@2` fingerprints.
- Add `@ai-invariant[INV-unit-evidence-01]` in `evaluation-engine.ts` naming the verifier test path. Do not edit `packages/worker/test/evaluation-engine.test.ts`.
- Migrate implementation-owned evaluation chunk/store/admission/retention/schedule/workflow tests. Leave probe-owned `evaluation-engine.test.ts` red until verifier rewrite.

**Validation:**

- worker scoped `build:check`;
- targeted implementation-owned evaluation chunk/admission/retention/store tests, excluding probe-owned files.

**Completion criterion:** inline and artifact-backed asynchronous evaluation both validate, schedule, execute, persist, replay idempotently, expire/consume input artifacts, and emit byte-limited `evaluation-evidence@2` with no plaintext representation of excluded units.

**Human review:** no.

---

### Step 4. Measurement, conformance, scripts, and retired positional tooling

**Goal:** every repo-owned producer/consumer of the contract speaks `@2`; positional migration machinery is gone rather than disguised.

**Agent actions:**

- Migrate `packages/measure` sample input to prose units and update measurement field names/output interpretation.
- Migrate conformance fixture/schema/evaluator to `unitId`, `unitKind`, and `analysisProfile`; use a new measurement revision and the new capability revision. Preserve exact synthetic provenance and expected backend findings, adjusting only if the pinned backend behavior genuinely changed.
- Migrate all live probe scripts that construct check/evaluation input or parse evidence. Use strict `@2` literals and unit terminology in report fields.
- Delete `probe-shadow-migration.mjs` and `build-werkstatt-evaluation-input.mjs`; remove their package scripts and README references. Positional shadow-reconciliation schemas/tests either disappear or are reduced strictly to unit-free historical exception envelopes with no active probe path.
- Update cost/usage scripts for renamed unit-count telemetry while preserving conservative input-only cost language.
- Scan `rg -n 'segmentId|segments\\b|check-request@1|input-bundle@1|evaluation-baseline@1|editorial-policy@1|evaluation-evidence@1|documentGlob|segmentKind|proofread' packages scripts fixtures README.md RELEASING.md NEXT_STEPS.md` and migrate every live hit. Historical RFC/audit text may remain only where it intentionally describes invalidated `@1` artifacts.
- Verify no script emits or accepts Werkstatt positional corpus shapes; semantic projection belongs to Werkstatt RFC-1704/1706.

**Validation:**

- `node scripts/probe-capability-composition.mjs --help` or the script's no-network self-check path, where available;
- implementation-owned measure/package checks;
- vocabulary scan contains no unclassified live `@1` use.

**Completion criterion:** repo-owned measurement and examples can construct valid `@2` input through the typed package; positional migration tooling is absent from the executable surface.

**Human review:** no.

---

### Step 5. Correctness pins and documentation synchronization (implementer-owned)

**Goal:** prepare the durable-rule surface without touching probe-owned tests.

**Agent actions:**

- Add the three invariant anchors listed in §2.3 at the exact semantic seams. Each anchor's `checked-by` list names only the relevant verifier probe file(s); do not create or edit those files.
- Add entries `CM-semantic-input-01` through `CM-semantic-input-11` to `docs/correctness.yaml`, one per promoted RFC-0001 AC. Use `source: rfc-ac`, `ref: RFC-0001/AC-N`, `seam: other`, the anchors above, and `substrate: L1` or the honest substrate of the verifier oracle. Add `vitest.config.ts` to `support` if absent.
- Validate the manifest and fix static chain errors now, even though the entries will later be temporarily deferred for integration topology.
- Update README/package docs/runbooks in one pass. Include the exact-empty policy/baseline shapes used by the dp7 pilot and the rule that excluded-unit plaintext is never submitted.
- Update `NEXT_STEPS.md` so completion language does not claim dp7 producer extraction happened in this product wave; it remains Werkstatt follow-up after publication.
- Run the vocabulary scan again including docs. Historical mentions must be clearly marked as invalidated or historical.

**Validation:**

- `pnpm exec forge correctness.manifest.validate --json` through the root-owned Forge runtime invocation pattern used by this product session;
- `pnpm exec forge rfc.validate --id RFC-0001 --json` through the root-owned runtime.

**Completion criterion:** the correctness chain is statically coherent and public docs contain no live segment-era instructions.

**Human review:** no.

---

### Step 6. Independent verifier authorship of RFC-0001 acceptance probes (joint verification phase)

**Goal:** every `expectationSource: independent` test probe is genuinely re-authored and provenanced by a clean-context verifier.

**Agent actions:**

- Execute this step in the joint verification phase after RFC-0002's matrix-aware fingerprint/cache surface exists; an earlier partial verifier pass is allowed only when needed for compile topology, but it must not be treated as final evidence. Confirm the exact probe paths and that they have no post-acceptance implementer touches: `packages/language-tools/test/schemas.test.ts`, `packages/worker/test/segment-analysis.test.ts`, `packages/worker/test/evaluation-engine.test.ts`.
- Dispatch a fresh platform-native subagent in artifact-only clean context. Provide only the RFC, relevant source files/contracts, and the requirement to derive tests from the RFC; do not provide implementer narrative, preferred assertions, or a patch.
- The verifier writes/rewrites the three suites in its own structure and voices the invariant-binding comments required by the anchors. Coverage must include at minimum: strict `@2` acceptance, duplicate/missing identities, effective language, profiles, exclusion accounting consistency/plaintext absence, retired `@1` rejection, locator exclusion from cache/fingerprint/policy matching, evidence `unitId`/`unitRegistryRevision`, and exact-empty bundle/baseline acceptance.
- The verifier writes `docs/reviews/acceptance/rfc-0001-verifier-2026-12-29.md` describing the artifact set reviewed, authorship, divergences, commands run, verdict, and any limitations.
- Land the verifier suites and report in one commit whose final paragraph is exactly a pure trailer block shaped like:

  ```text
  Test-Reason: requirement RFC-0001 AC-1..AC-11
  X-Expectation-Origin: independent-verifier
  X-Verifier-Report: docs/reviews/acceptance/rfc-0001-verifier-2026-12-29.md
  ```

- If more than one verifier commit is unavoidable, every commit touching a probe file carries the same trailer pair and the report is committed no later than the first such commit. Do not amend history.
- Mechanically verify provenance: in the acceptance-to-HEAD range, no non-verifier commit touches the three probe files; `git log --follow` evidence is recorded in the verifier report or session notes.
- Implementer must not “help” by editing these files afterward. If implementation defects are exposed, fix source code or non-probe tests, never the probe files; if an expectation itself is wrong, dispatch the verifier again.

**Validation:**

- `pnpm --filter @warpgogol/language-tools exec vitest run test/schemas.test.ts`
- worker vitest runs for `test/segment-analysis.test.ts` and `test/evaluation-engine.test.ts`
- trailer/provenance scan passes.

**Completion criterion:** all three probe suites pass against the implementation and their post-acceptance touch history is exclusively verifier-trailered.

**Human review:** no.

---

### Step 7. Joint heavy checks, review/fix loop, acceptance evidence, and stamp preparation

**Goal:** prove the coupled implementation, not merely its types. This step executes after RFC-0002 implementation, even though it is numbered inside the RFC-0001 plan for dependency order.

**Agent actions:**

- Probe machine load and foreign suites before heavy runs; do not start the full suite under heavy foreign load.
- Run scoped package checks and then the product test/build gates from the product worktree: `pnpm build:check` and `pnpm test` (or the exact impacted-package sequence if the plan's validation section narrows it honestly).
- Run RFC validation and sanity-run acceptance probes through the root-owned pinned Forge runtime with cwd in this worktree. Do not emit or commit the evidence envelope manually: the stamp command refreshes it in-process before mutation and re-emits it after mutation. Use the exact command spelling from the current Forge help/schema; never use a product-local Forge binary.
- If probe execution exposes the known vitest contour defect, use the sanctioned adjacent-slice/batched contour workaround rather than weakening probes.
- Dispatch implementation review according to `fo-review` requirements: commit the dispatch receipt in its own commit before fallback/platform-native review if external OpenCode dispatch is unavailable; use a clean-context platform-native subagent with artifact-only input; record truthful provenance.
- Fix every critical/warning and evidence-backed observation. Maximum three review/fix iterations unless convergence evidence supports closure. Do not edit verifier probe files during fixes; verifier-owned expectation changes require a verifier commit.
- Run `remediation.capture --review <report>` for every persisted round carrying deferred observations, not only the closing round.
- Validate review report shape, candidateSha, diffRange, freshness, canonical filename, and remediation completeness with `rfc.review.lint` and predictive integration dry-run evidence before stamp.
- Annotate each acceptance criterion inline with `probe:AC-N` or exact test evidence but leave checkboxes unchecked; `rfc.implement.stamp --check-criteria` performs the atomic flip.
- Dry-run the stamp and correct every violation. Confirm the summary really says “would be stamped”; empty violations caused by flag errors are not evidence.

**Validation:**

- product gates green;
- `rfc.validate` green for RFC-0001 and no introduced debt elsewhere;
- review closure report pass;
- verification envelope probes pass;
- stamp dry-run green.

**Completion criterion:** implementation is committed, independently probed, reviewed, and ready for the atomic stamp; tree is clean.

**Human review:** no.

---

### Final Step. Hand the coherent foundation to the dependent matrix implementation

**Goal:** finish RFC-0001's implementation-order scope without stamping a transitional evaluator generation.

**Agent actions:**

- Confirm every RFC-0001 implementation-order item that does not depend on RFC-0002 is complete: strict `@2` input/bundle schemas, exclusion helpers, unit identity through interactive/asynchronous lanes, unit evidence provenance, measurement/tooling migration, and positional-tool retirement.
- Keep the working tree committed and proceed directly to RFC-0002 matrix implementation. Do not run the implement stamp here.
- Defer verifier finalization, joint heavy gates, implementation review, oracle review, evidence annotation, stamps, manifest deferral, freshness bridge, and integration to the joint closure sequence in the RFC-0002 plan.

**Validation:**

- `git status` clean or contains only the next atomic implementation edit being prepared;
- no implementer touch exists in any probe-owned test path;
- the RFC-0002 plan is the next executable artifact.

**Completion criterion:** the semantic-unit foundation is coherent enough for matrix semantics to be layered without reopening the input contract, and no premature transitional stamp exists.

**Human review:** no.

## 4. Validation suite

### 4.1 Required checks

Run from the product worktree, with Forge commands executed through the root-owned pinned runtime:

- `pnpm build:check`
- `pnpm test`
- `pnpm exec vitest run packages/language-tools/test/schemas.test.ts` (or package-scoped equivalent)
- worker probe files `packages/worker/test/segment-analysis.test.ts` and `packages/worker/test/evaluation-engine.test.ts`
- `forge rfc.validate --id RFC-0001 --json`
- `forge correctness.manifest.validate --json` while entries are present
- `forge rfc.validate --acceptance.run --id RFC-0001` or the exact current probe sanity-run spelling; the stamp itself owns envelope emission
- `forge rfc.implement.stamp --id RFC-0001 --implementation-commit <sha>` after dry-run success

### 4.2 Evidence artifacts

- `docs/rfcs/verification/rfc-0001.generated.yaml`
- `docs/reviews/acceptance/rfc-0001-verifier-2026-12-29.md`
- implementation review closure report(s) under `docs/reviews/code/`
- remediation capture events for every deferred observation
- stamp/evidence commits and the final freshness bridge report

## 5. Risks and mitigation

| Risk (from RFC) | Mitigation (plan step) |
| --- | --- |
| Producer implementation cost increases because semantic identity must be explicit | Strict exported helpers and exact examples in Steps 1/4; producer projection remains Werkstatt-owned and is not improvised here |
| Evaluated unit count/backend work may increase | Preserve existing byte/count caps and backend admission controls in Steps 2/3; correctness-first means bounded, not unbounded |
| Unstable producer identifiers churn editorial decisions | Service treats ids as opaque exact identities and never repairs/guesses them; contract/docs make stability a producer conformance obligation |
| Two-profile vocabulary may later prove insufficient | Closed schema enum and versioned contract literals make future expansion an explicit contract revision |
| Positional artifacts accidentally reused | `@2` literal enforcement, new cache family/object paths, request digest schema binding, script retirement, and logical invalidation scan |
| Independent-verification provenance poisoned by implementer test edits | Hard prohibition in §2.1 plus Step 6 provenance scan |
| Correctness entries reference branch-only RFC at integration | Entries exist for stamp, then sanctioned deferral/removal before integration and follow-up restoration after develop contains the implemented RFC |

## 6. Escalation triggers

- If exact schema versioning cannot be satisfied without retaining a positional compatibility alias, stop and park the item in the decision ledger; do not silently violate the clean break.
- If D1/SQLite cannot express the planned operational metadata migration without destructive table rebuilds, stop and choose a non-destructive additive migration design; never drop evaluation/admission history without operator approval.
- If the verifier cannot derive a probe expectation because the RFC is ambiguous, record the ambiguity as a review/ledger finding rather than guessing.
- If implementation reveals conflict with DNA-1, DNA-2, or DNA-3, run the governed supersession/escalation path instead of working around the invariant.

## Falsified routes

| Route | Root cause | Falsified at | Forbidden retry |
| ----- | ---------- | ------------ | --------------- |
