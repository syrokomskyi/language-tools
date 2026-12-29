import { describe, expect, it, vi } from "vitest";
vi.mock("@warpgogol/language-tools", () => import("../../language-tools/src/index.js"));
import { inputBundleSchema, evaluationEvidenceSchema, type EditorialPolicyScope } from "../../language-tools/src/schemas.js";
import { computeExcludedUnitsAccounting, aggregateExcludedUnitsAccounting } from "../../language-tools/src/excluded-units.js";
import { ANALYSIS_PROFILE_MATRIX_REVISION } from "../../language-tools/src/analysis-profile-matrix.js";
import { summarizeEvaluationInputBundle } from "../../language-tools/src/input-bundle.js";
import { analyzeEvaluationBundle, parseEvaluationCreateRequest } from "../src/lib/evaluation-engine.js";
import { parseCheckRequest } from "../src/lib/check.js";

// Invariant binding: INV-unit-evidence-01 (schemas.ts and evaluation-engine.ts).
// Run real bundle/chunk/evidence composition, including exclusion-only inventory,
// and require stable unit coverage, registry attribution and active matrix counts.
function backend() {
  const calls: URLSearchParams[] = [];
  const ctx = { exports: { LanguageToolBackend: { getByName: () => ({ proxyLanguageToolCheck: async (body: string) => {
    calls.push(new URLSearchParams(body));
    return { ok: true, status: 200, body: JSON.stringify({ software: { version: "6.8" }, matches: [{ message: "Check word", offset: 0, length: 5, rule: { id: "SPELLING" }, replacements: [] }] }) };
  } }) } } } as unknown as ExecutionContext;
  return { calls, ctx };
}
const unit = () => ({ unitId: "action[*]?", text: "Feler Text", unitKind: "action", analysisProfile: "fragment" });
const base = () => inputBundleSchema.parse({ schema: "language-tools/input-bundle@2", bundleRevision: "acceptance-December", tenantNamespace: "verifier", createdAt: "2026-12-29T10:00:00Z", corpus: { schema: "inventory@1", documents: [{ documentId: "catalog[*]?", unitRegistryRevision: "registry:December", lang: "de", units: [unit()] }] }, policy: { schema: "language-tools/editorial-policy@2", allowTerms: [], disabledRules: [], coverage: [{ lang: "de", rule: "allow-spell-only" }] }, baseline: { schema: "language-tools/evaluation-baseline@2", entries: [] }, editorial: { revision: "acceptance" } });
async function evaluate(bundle: ReturnType<typeof base>, lab = backend()) {
  const summary = await summarizeEvaluationInputBundle(bundle);
  return analyzeEvaluationBundle({ evaluationId: "independent-probe", tenantNamespace: "verifier", accessConsumerId: "acceptance", detailLevel: "diagnostic", inputDigest: summary.digests.bundle, bundle, productRevision: "candidate", ctx: lab.ctx });
}

describe("RFC-0001 evidence inventories and provenance", () => {
  it("reconciles multiple registry documents, evaluated units and excluded-only documents", async () => {
    const bundle = base();
    const a = await computeExcludedUnitsAccounting([{ documentId: "catalog[*]?", unitId: "machine.serial", unitKind: "token", exclusionClass: "machine", lang: "de", text: "DO-NOT-TRANSMIT-ALPHA" }]);
    const b = await computeExcludedUnitsAccounting([{ documentId: "archive", unitId: "quote.original", unitKind: "quote", exclusionClass: "verbatim", lang: "uk", text: "DO-NOT-TRANSMIT-BETA" }]);
    bundle.corpus.documents[0].excludedUnits = a;
    bundle.corpus.documents.push({ documentId: "archive", unitRegistryRevision: "archive:9", units: [], excludedUnits: b });
    const lab = backend();
    const evidence = await evaluate(bundle, lab);
    expect(evaluationEvidenceSchema.safeParse(evidence).success).toBe(true);
    expect(evidence.schema).toBe("language-tools/evaluation-evidence@2");
    expect(evidence.counts).toEqual({ documents: 2, evaluatedUnits: 1, excludedUnits: 2, chars: 10 });
    expect(evidence.excludedUnits).toEqual(await aggregateExcludedUnitsAccounting(bundle.corpus.documents));
    expect(evidence.excludedUnits.classes).toEqual([{ exclusionClass: "machine", count: 1 }, { exclusionClass: "verbatim", count: 1 }]);
    expect(evidence.coverage.facts).toEqual([{ documentId: "catalog[*]?", unitId: "action[*]?", lang: "de", unitKind: "action", analysisProfile: "fragment", status: "supported", checked: true }]);
    expect(evidence.coverage.facts).toHaveLength(evidence.counts.evaluatedUnits);
    expect(evidence.findings[0]).toMatchObject({ documentId: "catalog[*]?", unitId: "action[*]?", lang: "de" });
    expect(evidence.unitRegistryRevisions).toEqual([{ documentId: "catalog[*]?", unitRegistryRevision: "registry:December" }, { documentId: "archive", unitRegistryRevision: "archive:9" }]);
    expect(evidence.provenance.analysisProfileMatrix.revision).toBe(ANALYSIS_PROFILE_MATRIX_REVISION);
    expect(evidence.provenance.capabilityCompositionDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(lab.calls).toHaveLength(1);
    expect(lab.calls[0].get("text")).toBe("Feler Text");
    const serialized = JSON.stringify(evidence);
    expect(serialized).not.toContain("DO-NOT-TRANSMIT");
    expect(serialized).not.toMatch(/segmentId|main\/|nth-child/);
    expect(evaluationEvidenceSchema.safeParse({ ...evidence, unitRegistryRevisions: undefined }).success).toBe(false);
    expect(evaluationEvidenceSchema.safeParse({ ...evidence, coverage: { ...evidence.coverage, facts: [{ ...evidence.coverage.facts[0], unitId: undefined, segmentId: "main/1" }] } }).success).toBe(false);
  });
  it("accepts exact zero evaluated units with accounted inventory and empty policy/baseline", async () => {
    const bundle = base();
    bundle.corpus.documents[0].units = [];
    bundle.corpus.documents[0].excludedUnits = await computeExcludedUnitsAccounting([{ documentId: "catalog[*]?", unitId: "token", unitKind: "token", exclusionClass: "machine", lang: "de", text: "PRIVATE-TOKEN" }]);
    bundle.policy = { schema: "language-tools/editorial-policy@2", allowTerms: [], disabledRules: [], coverage: [] };
    const lab = backend();
    const evidence = await evaluate(inputBundleSchema.parse(bundle), lab);
    expect(evidence.counts).toEqual({ documents: 1, evaluatedUnits: 0, excludedUnits: 1, chars: 0 });
    expect(evidence.coverage.facts).toEqual([]);
    expect(evidence.findings).toEqual([]);
    expect(evidence.baselineDiff.new).toEqual([]);
    expect(evidence.verdict.status).toBe("pass");
    expect(evaluationEvidenceSchema.safeParse(evidence).success).toBe(true);
    expect(lab.calls).toHaveLength(0);
  });
});

describe("RFC-0002 exact conjunctive editorial treatment", () => {
  const all: EditorialPolicyScope = { documentId: "catalog[*]?", unitId: "action[*]?", lang: "de", ruleId: "SPELLING", unitKind: "action", analysisProfile: "fragment" };
  it.each(["allowTerms", "disabledRules"] as const)("%s suppresses only when every field matches", async (collection) => {
    const variants: Array<[string, EditorialPolicyScope, number]> = [
      ["all match", all, 0], ["document differs", { ...all, documentId: "catalogXYZ" }, 1],
      ["unit differs", { ...all, unitId: "actionXYZ" }, 1], ["language differs", { ...all, lang: "uk" }, 1],
      ["kind differs", { ...all, unitKind: "heading" }, 1], ["profile differs", { ...all, analysisProfile: "prose" }, 1],
    ];
    if (collection === "allowTerms") variants.push(["rule differs", { ...all, ruleId: "GRAMMAR" }, 1]);
    for (const [label, scope, count] of variants) {
      const bundle = base();
      if (collection === "allowTerms") bundle.policy.allowTerms = [{ term: "Feler", reason: "local usage", scope }];
      else bundle.policy.disabledRules = [{ ruleId: "SPELLING", reason: "local usage", scope }];
      const evidence = await evaluate(inputBundleSchema.parse(bundle));
      expect(evidence.findings.length, label).toBe(count);
      expect(evidence.baselineDiff.counts.suppressedFindings, label).toBe(1 - count);
    }
  });
  it.each(["catalog*", "catalog?", "catalog[abc]"])("treats document scope %s literally", async (documentId) => {
    const bundle = base();
    bundle.corpus.documents[0].documentId = "catalogabc";
    bundle.policy.disabledRules = [{ ruleId: "SPELLING", reason: "literal id only", scope: { documentId } }];
    expect((await evaluate(bundle)).findings).toHaveLength(1);
    bundle.corpus.documents[0].documentId = documentId;
    expect((await evaluate(bundle)).findings).toHaveLength(0);
  });
  it("matches baseline only for the same semantic identity and effective language", async () => {
    const bundle = base();
    const first = await evaluate(bundle);
    bundle.baseline.entries = [{ fingerprint: first.findings[0].finding.fingerprint }];
    const matched = await evaluate(bundle);
    expect(matched.baselineDiff.counts.matchedBaselineEntries).toBe(1);
    expect(matched.verdict.status).toBe("pass");
    bundle.corpus.documents[0].lang = "uk";
    bundle.policy.coverage = [{ lang: "uk", rule: "allow-spell-only" }];
    const translated = await evaluate(bundle);
    expect(translated.baselineDiff.counts.newFindings).toBe(1);
    expect(translated.baselineDiff.counts.staleBaselineEntries).toBe(1);
  });
});

describe("RFC-0001 service admission is atomic", () => {
  it.each(["unknown-profile", "duplicate", "missing-language", "retired"])("rejects %s interactive input as a structured 400", (fault) => {
    const bundle = base();
    const doc = bundle.corpus.documents[0];
    const input: any = { schema: "language-tools/check-request@2", tenantNamespace: "verifier", ...doc };
    if (fault === "unknown-profile") input.units[0].analysisProfile = "label";
    if (fault === "duplicate") input.units.push({ ...input.units[0] });
    if (fault === "missing-language") delete input.lang;
    if (fault === "retired") input.schema = "language-tools/check-request@1";
    expect(() => parseCheckRequest(JSON.stringify(input))).toThrow(expect.objectContaining({ status: 400, code: "invalid_request", retryable: false }));
  });
  it("rejects an old baseline fingerprint at asynchronous admission", () => {
    const bundle = base();
    bundle.baseline.entries = [{ fingerprint: `ltf1_${"a".repeat(32)}` }];
    expect(() => parseEvaluationCreateRequest(JSON.stringify({ schema: "language-tools/evaluation-create@2", tenantNamespace: "verifier", inputBundle: bundle }))).toThrow(expect.objectContaining({ status: 400, code: "invalid_request" }));
  });
});
