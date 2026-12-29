---
rfcId: RFC-0002
planId: PLAN-RFC-0002-01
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
    - packages/language-tools/README.md
    - docs/correctness.yaml
    - docs/rfcs/rfc-0002-define-analysis-profile-rule-treatment-and-unit-scoped-editorial-policy.md
---

# Implementation Plan: RFC-0002 — Define analysis-profile rule treatment and unit-scoped editorial policy

> Wave-closure amendment (queue decision Q-3): this plan carries the joint verifier/review/evidence/stamp closure for both RFC-0001 and RFC-0002. Implementation still layers matrix semantics after the RFC-0001 input foundation, but no transitional pre-matrix evaluator generation is stamped.

## 1. Objectives

- [ ] Objective 1 — audit the pinned LanguageTool 6.8 backend exactly and encode a typed immutable `language-tools/analysis-profile-matrix@1` artifact at revision `analysis-profile-matrix-1` — AC-1.
- [ ] Objective 2 — translate profile/matrix treatments into per-request backend `disabledRules` without mutating unit text — AC-2.
- [ ] Objective 3 — re-canonicalize finding identity as `language-tools/finding@2` with unit identity, effective language, profile, and matrix revision — AC-3.
- [ ] Objective 4 — implement exact conjunctive unit-scoped editorial policy and reject all retired positional scope semantics — AC-4, AC-8.
- [ ] Objective 5 — make raw and pack cache identity a pure function of backend-output semantics, including profile/matrix/disabled-rule serialization and excluding unit/document/kind/locator/policy identity — AC-5, AC-6.
- [ ] Objective 6 — expose matrix revision in evidence and capabilities, keep exclusion reconciliation intact, independently verify all probe suites, review/fix, and stamp honestly — AC-7, AC-9 and all ACs.

## 2. Affected artifacts

### 2.1 Code and commands

No operator-facing CLI command or HTTP route is added. The matrix is evaluator-internal; only its revision becomes public metadata.

- `packages/language-tools/src/analysis-profile-matrix.ts` — new authoritative matrix module:
  - schema literal `language-tools/analysis-profile-matrix@1`;
  - immutable revision literal `analysis-profile-matrix-1`;
  - flat strict entries `{ profile, lang, ruleId, treatment: "suppress", reason }`;
  - `backendAudit: { languageToolVersion: "6.8", ruleInventoryDigest, auditedAt }`;
  - deterministic treatment lookup returning sorted unique disabled rule ids for `(profile, lang)`.
- `packages/language-tools/src/languagetool-rule-inventory.ts` — new generated/static audit inventory module containing the canonical exact-rule inventory used for matrix validation.
- `packages/language-tools/src/crypto.ts` — `computeFindingFingerprint` becomes `language-tools/finding@2` over tenant scope, `documentId`, `unitId`, effective language, offsets, rule id, matched-text digest, `analysisProfile`, and `matrixRevision`.
- `packages/language-tools/src/capability.ts` and `constants.ts` — capability composition schema becomes `language-tools/capability-composition@2`; composition exposes `analysis.analysisProfileMatrix.revision`; segment-era semantics and cache artifact names are replaced by unit/matrix semantics; capability/cache revisions rotate.
- `packages/language-tools/src/schemas.ts` — final `editorial-policy@2` scope shape and capabilities/evidence schema details. Scope fields are exactly optional `lang`, `ruleId`, `unitKind`, `analysisProfile`, `documentId`, `unitId`; strict objects reject `segmentKind`, `documentGlob`, and every unknown field.
- `packages/language-tools/src/index.ts` — export matrix types/constants/lookup helpers.
- `packages/worker/src/lib/languagetool.ts` — request-body builder accepts exact sorted disabled rule ids and emits LanguageTool's `disabledRules` parameter; fingerprint binding passes unit/profile/matrix/effective-language inputs.
- `packages/worker/src/lib/segment-analysis.ts` — matrix lookup, raw unit cache identity, pack cache identity, cache artifact schemas/object paths, and result binding. Despite the filename, no positional segment semantics remain.
- `packages/worker/src/lib/evaluation-engine.ts` — exact editorial-policy matching after raw findings are resolved; matrix revision/evidence attribution; no glob matching function survives.
- `packages/worker/src/lib/capabilities.ts` — emit `language-tools/capabilities@2` with the composition digest over the `@2` composition.
- `packages/worker/src/index.ts` — evaluation idempotency request digest continues to bind capability composition digest; because matrix revision is now part of composition, matrix rotation naturally prevents false replay.
- `packages/measure/src/index.ts` and measurement/probe scripts only where capability literal/revision, unit count naming, or matrix evidence requires adjustment.
- Implementation-owned non-probe tests in both packages, excluding every probe-owned file below.

#### Probe-owned files — implementer must not edit

The implementer must not create, edit, delete, or rename these files after RFC acceptance:

- `packages/language-tools/test/analysis-profile-matrix.test.ts` (new verifier-authored file);
- `packages/language-tools/test/crypto.test.ts` (new verifier-authored file);
- `packages/language-tools/test/schemas.test.ts` (verifier-owned from RFC-0001; RFC-0002 additions only by verifier);
- `packages/worker/test/languagetool.test.ts` (complete verifier rewrite/update in-place);
- `packages/worker/test/segment-analysis.test.ts` (verifier-owned; RFC-0002 additions only by verifier);
- `packages/worker/test/evaluation-engine.test.ts` (verifier-owned; RFC-0002 additions only by verifier);
- `packages/worker/test/capabilities.test.ts` (complete verifier rewrite/update in-place).

Implementation may leave these red temporarily. The RFC-0002 verifier phase updates them before the heavy gate. Never fix implementation by editing these files.

### 2.2 Configuration and data

- No database migration is expected beyond the RFC-0001 unit-count migration. Matrix/caching changes are semantic cache generations, not D1 schema changes.
- `docs/correctness.yaml` — add promoted-AC entries required by RFC-IMP-16 before stamping. As with RFC-0001, these entries are temporary in this branch session because they reference a branch-first RFC; remove them in the sanctioned post-stamp deferral commit before integration, capture deferred remediation, and restore them after develop contains the implemented RFC.
- `docs/queues/session-20261229-0904.decisions.yaml` — append only if the backend audit contradicts the planned matrix seed or another genuine decision survives the self-resolution ladder.
- No production cache cleanup is performed. Old cache objects are logically invalid because the new cache family/key schema cannot parse them; physical lifecycle deletion remains separately approved retention work.

### 2.3 Documentation and specs

Late one-pass documentation edits:

- `README.md` and `packages/language-tools/README.md` — document evaluator-owned profiles, exact-unit policy scopes, matrix revision provenance, cache correctness semantics, and the prohibition on producer-supplied arbitrary rule toggles.
- `docs/correctness.yaml` — temporary promoted-AC pins.
- Invariant anchors:
  - `INV-analysis-matrix-01` in `analysis-profile-matrix.ts`, checked by `test:packages/language-tools/test/analysis-profile-matrix.test.ts`.
  - `INV-backend-rule-treatment-01` in `packages/worker/src/lib/languagetool.ts`, checked by `test:packages/worker/test/languagetool.test.ts`.
  - `INV-finding-identity-01` in `packages/language-tools/src/crypto.ts`, checked by `test:packages/language-tools/test/crypto.test.ts`.
  - `INV-unit-policy-schema-01` in `packages/language-tools/src/schemas.ts`, checked by `test:packages/language-tools/test/schemas.test.ts`.
  - `INV-analysis-cache-semantics-01` in `packages/worker/src/lib/segment-analysis.ts`, checked by `test:packages/worker/test/segment-analysis.test.ts`.
  - `INV-capability-attribution-01` in `packages/language-tools/src/capability.ts` or `packages/worker/src/lib/capabilities.ts`, checked by `test:packages/worker/test/capabilities.test.ts`.
  - Reuse RFC-0001 `INV-unit-evidence-01` for the RFC-0002 evidence-policy entries where appropriate.
- New non-trivial source files in `packages/` carry Compass `MODULE_CONTRACT` and `CHANGE_SUMMARY` blocks as required by the implementation skill, even though most pre-existing product files predate that convention; do not mass-edit untouched legacy files solely to add headers.
- `docs/rfcs/rfc-0002-...md` is otherwise implementation-frozen except governed evidence/stamp mutation.

### 2.4 Validation and pipelines

- `docs/rfcs/verification/rfc-0002.generated.yaml` — emitted acceptance evidence.
- `docs/reviews/acceptance/rfc-0002-verifier-2026-12-29.md` — independent verifier authorship/provenance report.
- implementation review closure evidence under `docs/reviews/code/`.
- remediation capture events for deferred observations.

## 3. Step sequence

### Step 1. Exact pinned-backend rule inventory audit

**Goal:** seed the matrix only from reproducible exact backend truth, never from memory or a partial XML grep.

**Agent actions:**

- Use the product-pinned image `warpgogol/language-tools-languagetool:6.8` (upstream commit `e807fcde6a6506191e1470744d2345da28c26be6`) on a local ephemeral port. Confirm `/v2/info` reports version `6.8` and commit prefix `e807fcd` before auditing.
- Query `/v2/configinfo?language=de-DE`, `/v2/configinfo?language=uk-UA`, and `/v2/configinfo?language=ru-RU`. Treat this endpoint as the exact runtime rule inventory because it instantiates the same Java/XML rule set as the backend.
- Canonicalize the inventory as a strict object with exactly:
  - `schema: "language-tools/languagetool-rule-inventory@1"`;
  - `languageToolVersion: "6.8"`;
  - `upstreamCommit: "e807fcde6a6506191e1470744d2345da28c26be6"`;
  - `languages` keyed by short language (`de`, `uk`, `ru`), each carrying `backendCode` and sorted unique `ruleIds`;
  - `sourceEndpoint: "/v2/configinfo"` as acquisition provenance.
- Expected unique rule-id counts from the session reconnaissance are de `2416`, uk `654`, ru `503`; if the live audit differs, stop and investigate rather than editing counts to fit.
- Expected canonical digest for the exact shape above is `sha256:2cd7607a6b6f67b6e76d96b5e3dda95466164fbd05d294637cea9f17e042ac7f` when canonical JSON uses sorted object keys, UTF-8, no whitespace, and arrays as ordered. Treat this as a cross-check, not as a substitute for rerunning the audit. The digest covers the acquisition endpoint provenance as part of the immutable inventory artifact.
- Generate `languagetool-rule-inventory.ts` with clear provenance comments. Do not commit scratch copies or container output under `/tmp`.
- Run behavioral probes for representative lowercase fragments in all three languages. Reconnaissance showed `UPPERCASE_SENTENCE_START` firing on multi-word lowercase fragments in de/uk/ru; confirm or refute that exact behavior on the pinned backend.
- Broad category suppression is forbidden. The expected initial fragment suppression set is exactly `UPPERCASE_SENTENCE_START` for `de`, `uk`, and `ru`, because it is proven sentence-completion-dependent. Add another rule only when a reproducible pinned-backend probe plus source/audit evidence shows dependence on sentence completion or passage context; record any such addition and evidence in the implementation commit. If the evidence is ambiguous, do not suppress.
- Stop and remove the ephemeral container after the audit.

**Validation:**

- local audit script/output shows exact version/commit, counts, digest, and behavioral probe ids;
- no container remains running.

**Completion criterion:** the exact inventory and behavior evidence needed for matrix validation are reproducible and transcribed into source constants without manual rule-id guesses.

**Human review:** no.

---

### Step 2. Typed matrix contract and deterministic lookup

**Goal:** create the immutable evaluator-owned matrix artifact.

**Agent actions:**

- Implement `analysis-profile-matrix.ts` using the RFC's flat entry shape. Do not invent nested profile objects or producer-supplied treatment types.
- Include `backendAudit.auditedAt` as the actual RFC 3339 timestamp of the implementation audit; once committed, it is immutable for revision `analysis-profile-matrix-1`.
- Validate at module initialization and through an exported validator:
  - schema/revision literals exact;
  - profile values limited to `prose|fragment`;
  - language values supported and well-formed;
  - non-empty rule ids;
  - no duplicate `(profile, lang, ruleId)`;
  - treatment limited to `suppress`;
  - every suppressed rule id exists in the canonical inventory for that language;
  - entries sorted deterministically or validated independent of input order;
  - inventory digest recomputes exactly from the embedded inventory.
- Export `ANALYSIS_PROFILE_MATRIX`, `ANALYSIS_PROFILE_MATRIX_REVISION`, types, validator, and `disabledRuleIdsForAnalysisProfile(profile, lang)` returning sorted unique ids. Prose lookup returns an empty array in the initial matrix.
- A validation failure must throw during module load/startup validation; no fallback to unversioned behavior exists.
- Add `@ai-invariant[INV-analysis-matrix-01]`; do not create `analysis-profile-matrix.test.ts`.

**Validation:**

- `pnpm --filter @warpgogol/language-tools build:check`
- implementation-owned package tests still passing except verifier-only probe absence.

**Completion criterion:** the active matrix is a typed immutable artifact whose revision and inventory digest can be reused by cache, fingerprints, evidence, and capabilities.

**Human review:** no.

---

### Step 3. Backend rule treatment and `finding@2` identity

**Goal:** profile semantics reach the backend and every finding identity is attributable to the semantics that produced it.

**Agent actions:**

- Extend `languageToolRequestBody` to accept a sorted unique disabled-rule array. When non-empty, emit one `disabledRules` URL-encoded parameter whose value is the comma-joined exact rule ids. Do not mutate text, offsets, language, or any other request parameter.
- Thread matrix lookup through unit analysis so prose sends no initial suppressions and fragment sends the audited exact suppressions. Unknown/unsupported languages still fail before backend analysis through coverage semantics.
- Rewrite `computeFindingFingerprint` as `language-tools/finding@2` with exactly the RFC inputs. Use a visibly generationed output prefix such as `ltf2_<first-32-lowercase-hex>` if the implementation chooses to make generation mixups visible; whatever prefix is chosen, it must be deterministic, bounded, documented in code, and verified by the independent crypto probe.
- Pass effective language, `unitId`, `analysisProfile`, and `ANALYSIS_PROFILE_MATRIX_REVISION` through every backend normalization/binding call. Do not include locator, `unitKind`, or registry revision in the fingerprint.
- Keep exact matched-text digest over untruncated matched text and exact UTF-16 offsets.
- Add anchors `INV-backend-rule-treatment-01` and `INV-finding-identity-01`; do not touch `languagetool.test.ts` or create `crypto.test.ts`.
- Update implementation-owned non-probe tests/mocks that construct fingerprint inputs. Leave probe-owned tests red.

**Validation:**

- package and worker scoped `build:check`;
- implementation-owned tests excluding probe-owned files.

**Completion criterion:** a fragment backend request carries exact `disabledRules` derived from the matrix, a prose request does not, and fingerprints change when unit id, effective language, profile, matrix revision, offsets, rule, tenant, or matched text changes while remaining stable across locator-only variation.

**Human review:** no.

---

### Step 4. Backend-output-pure unit and pack cache identity

**Goal:** cache reuse is correct across positional/editorial variation and invalidates when evaluator semantics change.

**Agent actions:**

- Replace the RFC-0001 transitional cache key contour with exact backend-output semantics. Per-unit key inputs are limited to:
  - cache key schema literal;
  - tenant isolation digest (explicitly isolation-only, not a semantic claim);
  - effective language and pinned backend language code;
  - `analysisProfile`;
  - `matrixRevision`;
  - pinned backend capability digest or structured backend pin (server version/upstream commit/build/security overlay/inventory) rather than the whole public contract version;
  - normalization semantics revision;
  - exact text digest under that normalization;
  - exact sorted `disabledRules` serialization produced by the matrix.
- Explicitly exclude `unitId`, `documentId`, `unitKind`, locator, `contractVersion`, editorial policy digest, and producer registry revision from raw cache key inputs.
- Remove `analysisCachePolicyDigest`/`syncCachePolicyDigest` and the `cachePolicyDigest` argument path entirely. Editorial policy is applied only after raw findings are resolved.
- Use a new unit cache artifact/key/payload/AAD family and object path vocabulary (for example `cache/v1/tenants/<tenant>/units/<digest>.json`); do not parse or rekey segment-era artifacts.
- Redesign chunk-pack cache content identity so it is derived from the ordered/sorted semantic per-unit cache inputs, not the encrypted chunk JSON containing document/unit ids. A chunk differing only in unit ids, document ids, kinds, locators, or editorial policy may reuse the same raw backend results; result binding still occurs against the current units.
- Include matrix/profile/disabled-rule serialization in pack cache identity as well. Pack format/schema rotation must not silently reinterpret entries produced under another matrix revision.
- Preserve encryption at rest, AAD binding, conditional writes, invalid-artifact fail-closed behavior, cache failure accounting, and tenant isolation.
- Add `INV-analysis-cache-semantics-01`; do not edit `segment-analysis.test.ts`.
- Migrate implementation-owned cache lifecycle/chunk tests. Probe-owned tests remain for verifier.

**Validation:**

- worker scoped `build:check`;
- implementation-owned cache/chunk tests excluding probe-owned files.

**Completion criterion:** two units with identical text/language/profile/matrix/backend semantics but different ids/locators/kinds/policy resolve the same raw backend findings through the same semantic cache identity, while any matrix/profile/text/language/backend-pin change produces a distinct identity.

**Human review:** no.

---

### Step 5. Exact unit-scoped editorial policy

**Goal:** operator decisions target exact semantic units without positional or wildcard ambiguity.

**Agent actions:**

- Finalize `editorial-policy@2` in `schemas.ts`: strict scope object with optional `lang`, `ruleId`, `unitKind`, `analysisProfile`, exact `documentId`, exact `unitId`; strict entries for `allowTerms`, `disabledRules`, and existing language-level `coverage` rules.
- Preserve the `@1` coverage semantics (`require-verified`, `allow-spell-only`, `allow-uncovered` with expiry/reason discipline) and one coverage rule per language enforcement.
- Validate `unitKind` with the same typed-metadata syntax/maximum as input. Validate identifiers as opaque non-empty bounded strings. `documentId`/`unitId` containing `*` or other glob-like characters are ordinary opaque characters, never pattern syntax.
- Validate disabled-rule scope consistency: when `scope.ruleId` is present it must equal entry-level `ruleId`. Reject contradictory entries as malformed.
- Rewrite evaluation matching as pure conjunction over present fields. Entry-level rule id/allow term must match first; every present scope field must equal the unit/finding context exactly. Absent scope fields impose no restriction. A `unitId`-only scope intentionally matches that logical slot across documents/locales; do not require `documentId`.
- Apply policy after cache-safe raw findings are bound to the current unit. Never use locator or any positional path in matching. Remove `globMatches` and every `documentGlob`/`segmentKind` runtime branch.
- Ensure suppressed findings are counted but not emitted, and baseline diff compares only unsuppressed `@2` fingerprints as before.
- Add `INV-unit-policy-schema-01`; do not edit `schemas.test.ts` or `evaluation-engine.test.ts`.

**Validation:**

- package/worker scoped `build:check`;
- implementation-owned non-probe policy-adjacent tests.

**Completion criterion:** exact unit/document/kind/profile/lang/rule conjunctions work; glob-like characters are literal; retired fields fail schema validation; locator cannot affect suppression.

**Human review:** no.

---

### Step 6. Evidence and capability attribution

**Goal:** every artifact that consumers use for evaluation decisions exposes the active evaluator semantic generation.

**Agent actions:**

- Include `analysisProfile` in each evaluation finding wrapper and enough unit context for consumers to understand which semantic slot produced it. Coverage facts carry the same unit attribution as RFC-0001.
- Add active matrix revision to evaluation evidence provenance, preferably as `provenance.analysisProfileMatrix: { revision: "analysis-profile-matrix-1" }` or an equally explicit strict shape. Keep capability revision and composition digest.
- Reconcile aggregate evaluated/excluded unit counts exactly as RFC-0001; matrix semantics must not cause excluded inventory to be analyzed or represented as coverage loss.
- Update capability composition to `language-tools/capability-composition@2`:
  - add `analysis.analysisProfileMatrix.revision` exactly at that path;
  - replace segmentation semantics with producer-unit atomic semantics;
  - update cache artifact naming/rotation literals to unit semantics;
  - rotate cache partition/capability revision because evaluator semantics changed.
- Emit `language-tools/capabilities@2` in `schemas.ts` and `capabilities.ts`. The composition digest must be computed over the exact `@2` inputs, and `capabilityCompositionForRevision` must resolve the active revision.
- Update capability-aware evaluation request idempotency if necessary so the digest input is the same validated composition digest exposed in capabilities/evidence.
- Update conformance fixture capability revision and measure/probe output expectations after the final capability revision is known.
- Add `INV-capability-attribution-01`; do not edit `capabilities.test.ts`.

**Validation:**

- package/worker scoped `build:check`;
- implementation-owned capability composition/conformance tests, excluding probe-owned files.

**Completion criterion:** capabilities, evidence, finding identity, cache identity, and evaluation idempotency all attribute the same matrix/capability generation with no stale `@1` literal.

**Human review:** no.

---

### Step 7. Correctness pins, documentation synchronization, and independent verifier authorship

**Goal:** complete durable-rule metadata and make every independent probe genuinely verifier-owned.

**Agent actions:**

- Add the anchors listed in §2.3 at exact semantic seams. Do not create or edit probe files.
- Add entries `CM-analysis-semantics-01` through `CM-analysis-semantics-09` to `docs/correctness.yaml`, one per promoted RFC-0002 AC, using the anchors above, `source: rfc-ac`, `ref: RFC-0002/AC-N`, `seam: other`, and honest oracle substrate.
- Validate the manifest statically.
- Update docs in one pass with matrix semantics, exact policy examples, cache identity rules, and invalidation doctrine.
- Dispatch a fresh platform-native verifier in clean artifact-only context. Provide the two RFCs and relevant source/contracts, not implementer narrative or preferred assertions.
- The verifier authors/updates all RFC-0002 probe files listed in §2.1. Required coverage includes matrix shape/duplicate/unknown-rule validation, exact backend `disabledRules` serialization and text immutability, fingerprint input sensitivity/stability, exact policy scope semantics and literal glob characters, retired scope rejection, cache key inclusion/exclusion and matrix invalidation, identical raw findings across id/locator variation, evidence matrix/exclusion reconciliation, and capabilities `@2` composition path.
- The verifier writes `docs/reviews/acceptance/rfc-0002-verifier-2026-12-29.md` with artifact set, authorship, commands, verdict, and limitations.
- Land verifier work in commit(s) whose final paragraph is a pure trailer block:

  ```text
  Test-Reason: requirement RFC-0002 AC-1..AC-9
  X-Expectation-Origin: independent-verifier
  X-Verifier-Report: docs/reviews/acceptance/rfc-0002-verifier-2026-12-29.md
  ```

- Every post-acceptance commit touching any probe file must carry a verifier trailer pair. This includes verifier edits to files initially authored during RFC-0001.
- Mechanically scan provenance across the RFC-0002 acceptance-to-HEAD range. If any implementer commit touched a probe path, do not patch over it; follow the governed recovery/escalation path honestly.
- Fix implementation defects in source only. Expectation defects go back to the verifier.

**Validation:**

- all seven probe suites pass;
- correctness manifest validates while entries are present;
- provenance scan passes.

**Completion criterion:** independent probe origin is mechanically clean and all matrix/policy/cache/capability behavior is covered by passing verifier-owned tests.

**Human review:** no.

---

### Step 8. Heavy checks, review/fix loop, acceptance evidence, and stamp preparation

**Goal:** prove the completed two-RFC semantic evaluator as one coherent implementation.

**Agent actions:**

- Probe machine load/foreign suites before heavy gates.
- Run scoped package checks and product `pnpm build:check`/`pnpm test` from the worktree. Investigate environment flakes in isolation; never merge load artifacts into semantic findings.
- Run RFC validation and sanity-run RFC-0002 acceptance probes through the root-owned pinned Forge runtime. Do not emit or commit the evidence envelope manually: the stamp command refreshes it in-process before mutation and re-emits it after mutation.
- Run a cross-RFC scan proving no live public/input/evidence path still carries positional identity or pre-matrix evaluator semantics. Include schema literals, `segmentId`, `segments`, `documentGlob`, `segmentKind`, `proofread`, cache object paths, and docs/examples. Historical invalidation text may remain only when explicitly historical.
- Dispatch implementation review under the same receipt-first/platform-native truthful-provenance rules as RFC-0001. Review both RFCs together if the same implementation surface is closing them, but ensure the report's `rfcIds` names both where required by integration.
- Fix findings without editing verifier probe files. Capture deferred observations through `remediation.capture` for every report round.
- Run the required joint oracle review before the temporary manifest contour is removed: commit the implementation, export with `rfc.verify.workspace --manifest --candidate <committed-sha>`, dispatch a fresh clean-context oracle reviewer on the export, and commit the returned `forge/oracle-review@1` record in its own commit carrying the verifier trailer pair. The record covers both RFCs' temporary entries; it is evidence of review quality, not a claim that the deferred contour remains active.
- Annotate RFC-0002 acceptance criteria inline with probe/test evidence but leave boxes unchecked for the stamp.
- Dry-run `rfc.implement.stamp` and trust only an actual “would be stamped” summary.

**Validation:**

- product gates green;
- RFC-0001 and RFC-0002 validation/evidence green;
- closing review pass and remediation capture complete;
- stamp dry-run green.

**Completion criterion:** the two-RFC implementation is committed, independently probed, reviewed, and ready for atomic stamping; tree is clean.

**Human review:** no.

---

### Final Step. Stamp both RFCs, defer temporary correctness entries, final freshness bridge, integrate batch

**Goal:** close the batch in an integration topology the correctness gate can honestly accept.

**Agent actions:**

- Ensure RFC-0002 correctness entries are present before stamping so RFC-IMP-16 passes.
- Stamp RFC-0002 with `rfc.implement.stamp`; if RFC-0001 has not yet been stamped, stamp RFC-0001 first in dependency order. Use separate implementation-commit values that are reachable and honest.
- Regenerate/refresh both verification envelopes after every stamp status flip.
- Remove both RFCs' temporary correctness-manifest entries in one sanctioned deferral commit before integration because the refs are branch-first and fail CORR-03 against develop. Capture the deferral through remediation evidence. Do not remove invariant anchors or verifier tests.
- Sequence all queue/session bookkeeping before the final bridge; no ledger commits after it.
- Run one final freshness bridge/review binding candidate = post-stamp/post-bookkeeping HEAD and `rfcIds` covering both RFCs.
- Run `flow.integrate --dry-run --json`, inspect predictive correctness/review/teardown verdicts, probe machine load/disk/foreign suites, then run real `flow.integrate` immediately after capture/evidence finalization if green.
- After integration, restore the correctness entries in a follow-up micro-session once the implemented RFCs are on develop. That restoration must first solve the contour-adoption topology honestly: `bindings.commands.checkRun` is currently `null`, and first-time binding/execution adoption is isolated correctness work rather than something to smuggle into this content wave. Record the restoration plus contour-adoption obligation explicitly, not as vague future cleanup.

**Validation:**

- `git status` clean;
- `flow.integrate --dry-run --json` green immediately before integration;
- integration output redirected outside the worktree as required by the control-plane canon;
- final report records exactly what integrated and what follow-up restoration remains.

**Completion criterion:** both RFCs are stamped implemented, evidence is fresh, the batch integrates without weakening oracle provenance, and the correctness-entry restoration obligation is explicit.

**Human review:** no.

## 4. Validation suite

### 4.1 Required checks

Run from the product worktree, with Forge commands executed through the root-owned pinned runtime:

- `pnpm build:check`
- `pnpm test`
- matrix/crypto/schemas verifier package probes
- languagetool/segment-analysis/evaluation-engine/capabilities verifier worker probes
- `forge rfc.validate --id RFC-0002 --json`
- `forge correctness.manifest.validate --json` while entries are present
- `forge rfc.validate --acceptance.run --id RFC-0002` or the exact current probe sanity-run spelling; the stamp itself owns envelope emission
- `forge rfc.implement.stamp --id RFC-0002 --implementation-commit <sha>` after dry-run success

### 4.2 Evidence artifacts

- `docs/rfcs/verification/rfc-0002.generated.yaml`
- `docs/reviews/acceptance/rfc-0002-verifier-2026-12-29.md`
- implementation review closure report(s) under `docs/reviews/code/`
- remediation capture events
- stamp/evidence commits and final freshness bridge report
- integration output/log location named in the final report

## 5. Risks and mitigation

| Risk (from RFC) | Mitigation (plan step) |
| --- | --- |
| Auditing exact LanguageTool rules is implementation work and may delay the pilot | Step 1 uses the live pinned backend `/v2/configinfo` inventory rather than static approximation; expected counts/digest are cross-checked |
| Matrix changes invalidate editorial evidence | Matrix revision is embedded in cache/fingerprint/evidence/capability/idempotency identity in Steps 3-6 |
| Two-profile vocabulary may later prove too coarse | Matrix schema/revision is versioned; expansion requires a new service-owned revision rather than metadata drift |
| Exact-unit policies can become meaningless under unstable producer ids | Service performs exact opaque matching only; docs place stable assignment responsibility on the producer and never repair ids |
| Cache reuse contaminates editorial decisions | Editorial policy is excluded from raw cache and applied after binding to the current unit in Steps 4-5 |
| Broad suppression hides real defects | Step 1 restricts initial suppressions to reproducibly sentence-dependent exact rule ids, expected only `UPPERCASE_SENTENCE_START` in de/uk/ru |
| Probe provenance poisoned by shared files across two RFCs | Every post-acceptance touch of shared probe files must be verifier-trailered; provenance scan spans both RFC acceptance ranges |
| Correctness entries reference branch-only RFC at integration | Entries exist for stamp, then sanctioned deferral/removal before integration and restoration after develop contains the implemented RFCs |

## 6. Escalation triggers

- If `/v2/configinfo` is unavailable or does not reflect the pinned image's runtime rule set, stop; do not seed the matrix from memory/XML grep alone.
- If a needed suppression cannot be proven to depend on sentence completion or passage context, do not suppress it; record the evidence and reassess scope.
- If exact-unit matching requires wildcard interpretation to satisfy a use case, stop and park the decision; the RFC forbids wildcard semantics.
- If implementing backend-output-pure cache identity requires weakening encryption, tenant isolation, or invalid-artifact fail-closed behavior, stop and redesign rather than weakening controls.
- If probe provenance is accidentally poisoned, stop and follow the governed recovery path; do not hide the touch or rewrite history.

## Falsified routes

| Route | Root cause | Falsified at | Forbidden retry |
| ----- | ---------- | ------------ | --------------- |
