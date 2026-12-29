import { describe, expect, it, vi } from "vitest";
vi.mock("@warpgogol/language-tools", () => import("../../language-tools/src/index.js"));
import { ANALYSIS_PROFILE_MATRIX_REVISION, analysisProfileDisabledRules } from "../../language-tools/src/analysis-profile-matrix.js";
import { CAPABILITY_REVISION, NORMALIZATION_SEMANTICS_REVISION } from "../../language-tools/src/constants.js";
import { analyzeUnitBatch, type UnitAnalysisInput } from "../src/lib/segment-analysis.js";
import { analyzeEvaluationBundle } from "../src/lib/evaluation-engine.js";
import { inputBundleSchema } from "../../language-tools/src/schemas.js";

// Invariant bindings: INV-analysis-cache-semantics-01 and INV-unit-identity-01.
// Real cache writes/reads and pack reuse must exclude producer/editorial identity;
// raw findings are rebound to units only after retrieval. The assertions below
// also test RFC-0001 locator invariance through fingerprint and policy outcomes.
function laboratory() {
  const objects = new Map<string, string>();
  const bodies: string[] = [];
  const env = {
    LANGUAGE_TOOLS_CACHE_KEY: `v1.${Buffer.alloc(32, 23).toString("base64")}`,
    EVALUATION_ARTIFACTS: {
      get: async (key: string) => objects.has(key) ? { json: async () => JSON.parse(objects.get(key)!) } : null,
      put: async (key: string, value: Uint8Array) => {
        if (objects.has(key)) return null;
        objects.set(key, new TextDecoder().decode(value));
        return { key };
      },
    },
  } as unknown as Env;
  const ctx = { exports: { LanguageToolBackend: { getByName: () => ({ proxyLanguageToolCheck: async (body: string) => {
    bodies.push(body);
    return { ok: true, status: 200, body: JSON.stringify({ software: { version: "6.8" }, matches: [{ message: "Check this word", offset: 0, length: 5, replacements: [{ value: "Fehler" }], rule: { id: "SPELLING", category: { id: "TYPOS" } } }] }) };
  } }) } } } as unknown as ExecutionContext;
  return { env, ctx, objects, bodies };
}
function item(unitId = "action.buy"): UnitAnalysisInput {
  return { documentId: "catalog", effectiveLang: "de", backendCode: "de-DE", unit: { unitId, text: "Feler hier", unitKind: "action", analysisProfile: "fragment", locator: { label: "main/card/1" } } };
}
function raw(findings: Awaited<ReturnType<typeof analyzeUnitBatch>>[number]["findings"]) {
  return findings.map(({ fingerprint, ...finding }) => finding);
}
function invoke(lab: ReturnType<typeof laboratory>, items: UnitAnalysisInput[], pack = false, tenantScope = "verifier") {
  return analyzeUnitBatch({ items, concurrency: 1, tenantScope, ctx: lab.ctx, env: lab.env, ...(pack ? { cachePack: { enabled: true as const } } : {}) });
}

describe("RFC-0001/0002 raw cache independence", () => {
  it("persists only backend-semantic descriptor fields and reuses across semantic identities", async () => {
    const lab = laboratory();
    const original = item();
    const first = (await invoke(lab, [original]))[0];
    expect(first.cache.status).toBe("miss");
    expect(first.cache.writeFailed).not.toBe(true);
    const artifact = JSON.parse([...lab.objects.values()][0]);
    expect(artifact.keyInputs).toEqual({ schema: expect.any(String), tenantDigest: expect.stringMatching(/^[a-f0-9]{64}$/), lang: "de", backendCode: "de-DE", capabilityRevision: CAPABILITY_REVISION, analysisProfile: "fragment", matrixRevision: ANALYSIS_PROFILE_MATRIX_REVISION, disabledRules: analysisProfileDisabledRules("fragment", "de").join(","), normalizedTextForm: NORMALIZATION_SEMANTICS_REVISION, normalizedTextDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
    for (const field of ["unitId", "documentId", "unitKind", "locator", "position", "policyDigest", "contractVersion", "unitRegistryRevision"]) expect(artifact.keyInputs).not.toHaveProperty(field);
    const moved = { ...original, unit: { ...original.unit, locator: { label: "footer/card/99" } } };
    const other = { ...item("action.cancel"), documentId: "other.catalog", unit: { ...item("action.cancel").unit, unitKind: "heading", locator: { label: "header/2" } } };
    const [same, different] = await invoke(lab, [moved, other]);
    expect(lab.bodies).toHaveLength(1);
    expect(same.cache.status).toBe("hit");
    expect(different.cache.status).toBe("hit");
    expect(same.cache.artifactId).toBe(first.cache.artifactId);
    expect(different.cache.artifactId).toBe(first.cache.artifactId);
    expect(same.findings).toEqual(first.findings);
    expect(raw(different.findings)).toEqual(raw(first.findings));
    expect(different.findings[0].fingerprint).not.toBe(first.findings[0].fingerprint);
  });
  it("deduplicates within a batch and makes pack identity independent of order and multiplicity", async () => {
    const lab = laboratory();
    const a = item("first");
    const b = { ...item("second"), unit: { ...item("second").unit, text: "Feler dort" } };
    const initial = await invoke(lab, [a, b, { ...a, unit: { ...a.unit, unitId: "third" } }], true);
    expect(lab.bodies).toHaveLength(2);
    const packKey = [...lab.objects.keys()].find((key) => key.includes("/chunks/"))!;
    expect(packKey).toBeDefined();
    expect(JSON.parse(lab.objects.get(packKey)!).keyInputs.matrixRevision).toBe(ANALYSIS_PROFILE_MATRIX_REVISION);
    for (const key of [...lab.objects.keys()]) if (key.includes("/units/")) lab.objects.delete(key);
    const reordered = await invoke(lab, [b, a], true);
    expect(reordered.every((output) => output.cache.status === "hit")).toBe(true);
    expect(lab.bodies).toHaveLength(2);
    expect(raw(reordered[0].findings)).toEqual(raw(initial[1].findings));
    expect(raw(reordered[1].findings)).toEqual(raw(initial[0].findings));
    expect([...lab.objects.keys()].filter((key) => key.includes("/chunks/"))).toEqual([packKey]);
  });
  it.each(["text", "language", "profile", "tenant"])("separates cache when %s changes", async (axis) => {
    const lab = laboratory();
    const base = item();
    const first = (await invoke(lab, [base]))[0];
    const next = structuredClone(base);
    if (axis === "text") next.unit.text += " ";
    if (axis === "language") { next.effectiveLang = "uk"; next.backendCode = "uk-UA"; }
    if (axis === "profile") next.unit.analysisProfile = "prose";
    const second = (await invoke(lab, [next], false, axis === "tenant" ? "another-tenant" : "verifier"))[0];
    expect(second.cache.status).toBe("miss");
    expect(second.cache.artifactId).not.toBe(first.cache.artifactId);
    expect(lab.bodies).toHaveLength(2);
  });
  it("invalidates an artifact whose stored matrix or backend pin differs", async () => {
    for (const field of ["matrixRevision", "capabilityRevision"]) {
      const lab = laboratory();
      await invoke(lab, [item()]);
      const key = [...lab.objects.keys()][0];
      const artifact = JSON.parse(lab.objects.get(key)!);
      artifact.keyInputs[field] = "retired-generation";
      lab.objects.set(key, JSON.stringify(artifact));
      const result = (await invoke(lab, [item()]))[0];
      expect(result.cache.invalidArtifact).toBe(true);
      expect(result.cache.status).toBe("miss");
      expect(lab.bodies).toHaveLength(2);
    }
  });
  it("fails closed if a bypassed caller supplies an unknown profile", async () => {
    const lab = laboratory();
    const invalid = item();
    invalid.unit.analysisProfile = "label" as any;
    const outcome = await invoke(lab, [invalid]).then(
      () => ({ rejected: false }),
      () => ({ rejected: true }),
    );
    expect({ ...outcome, backendCalls: lab.bodies.length, cacheWrites: lab.objects.size })
      .toEqual({ rejected: true, backendCalls: 0, cacheWrites: 0 });
  });
  it("keeps exact-unit policy outside shared raw caches across registry, locator and editorial changes", async () => {
    const lab = laboratory();
    const make = (registry: string, label: string, suppress: boolean) => inputBundleSchema.parse({ schema: "language-tools/input-bundle@2", bundleRevision: registry, tenantNamespace: "verifier", createdAt: "2026-12-29T10:00:00Z", corpus: { schema: "inventory@1", documents: [{ documentId: "catalog", unitRegistryRevision: registry, lang: "de", units: ["action.buy", "action.cancel"].map((id) => ({ ...item(id).unit, locator: { label } })) }] }, policy: { schema: "language-tools/editorial-policy@2", allowTerms: [], disabledRules: suppress ? [{ ruleId: "SPELLING", reason: "accepted for one slot", scope: { documentId: "catalog", unitId: "action.buy" } }] : [], coverage: [{ lang: "de", rule: "allow-spell-only" }] }, baseline: { schema: "language-tools/evaluation-baseline@2", entries: [] }, editorial: { revision: registry } });
    const run = (bundle: ReturnType<typeof make>) => analyzeEvaluationBundle({ evaluationId: "probe", tenantNamespace: "verifier", accessConsumerId: "acceptance", detailLevel: "standard", inputDigest: `sha256:${"a".repeat(64)}`, bundle, productRevision: "verifier", ctx: lab.ctx, env: lab.env });
    const scoped = await run(make("registry-1", "main/1", true));
    expect(scoped.findings.map((f) => f.unitId)).toEqual(["action.cancel"]);
    expect(scoped.baselineDiff.counts.suppressedFindings).toBe(1);
    const moved = await run(make("registry-2", "aside/98", true));
    expect(moved.findings).toEqual(scoped.findings);
    const unscoped = await run(make("registry-3", "footer/7", false));
    expect(unscoped.findings.map((f) => f.unitId)).toEqual(["action.buy", "action.cancel"]);
    expect(unscoped.baselineDiff.counts.suppressedFindings).toBe(0);
    expect(lab.bodies).toHaveLength(1);
    expect(unscoped.cache.hits).toBe(2);
  });
});
