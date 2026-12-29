import { afterEach, describe, expect, it, vi } from "vitest";

// Invariant binding: INV-analysis-matrix-01 — independent artifact shape,
// exact-entry uniqueness/order and startup checks against injected inventory
// faults. Structure is checked during import, so faulted inventory must be
// installed before importing the matrix; post-import mutation is not startup.
afterEach(() => {
  vi.doUnmock("../src/languagetool-rule-inventory.js");
  vi.resetModules();
});
const load = () => import("../src/analysis-profile-matrix.js");
describe("RFC-0002 audited exact-rule matrix", () => {
  it("exports the typed first revision, sorted exact entries and audited inventory digest", async () => {
    const m = await load();
    const { LANGUAGETOOL_RULE_INVENTORY: inventory } = await import("../src/languagetool-rule-inventory.js");
    const { canonicalJson, sha256Hex } = await import("../src/crypto.js");
    expect(m.ANALYSIS_PROFILE_MATRIX.schema).toBe("language-tools/analysis-profile-matrix@1");
    expect(m.ANALYSIS_PROFILE_MATRIX.matrixRevision).toBe("analysis-profile-matrix-1");
    expect(m.analysisProfileMatrixSchema.safeParse(m.ANALYSIS_PROFILE_MATRIX).success).toBe(true);
    expect(m.ANALYSIS_PROFILE_MATRIX.backendAudit.languageToolVersion).toBe("6.8");
    expect(m.ANALYSIS_PROFILE_MATRIX.backendAudit.ruleInventoryDigest).toBe(`sha256:${await sha256Hex(canonicalJson(inventory))}`);
    await expect(m.validateAnalysisProfileMatrix()).resolves.toBeUndefined();
    const keys = m.ANALYSIS_PROFILE_MATRIX.entries.map((e) => [e.profile, e.lang, e.ruleId].join("\u001f"));
    expect(keys).toEqual([...keys].sort());
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.length).toBeGreaterThan(0);
    for (const e of m.ANALYSIS_PROFILE_MATRIX.entries) {
      expect(e.treatment).toBe("suppress");
      expect(e.ruleId).not.toMatch(/[*?\[\]{}()|\\]/);
      expect(e.reason.trim().length).toBeGreaterThan(0);
      expect(inventory.languages[e.lang].ruleIds).toContain(e.ruleId);
    }
    for (const lang of ["de", "uk", "ru"]) {
      const expected = m.ANALYSIS_PROFILE_MATRIX.entries.filter((e) => e.profile === "fragment" && e.lang === lang).map((e) => e.ruleId).sort();
      expect(m.analysisProfileDisabledRules("fragment", lang)).toEqual([...new Set(expected)]);
      expect(expected.length).toBeGreaterThan(0);
      expect(expected.length).toBeLessThanOrEqual(1024);
      expect(m.analysisProfileDisabledRules("prose", lang)).toEqual([]);
    }
  });
  it.each(["unknown-profile", "malformed-language", "empty-rule", "missing-revision", "treatment", "extra", "audit-version", "audit-time", "audit-digest"])("typed schema rejects %s", async (fault) => {
    const m = await load();
    const candidate = structuredClone(m.ANALYSIS_PROFILE_MATRIX) as any;
    switch (fault) {
      case "unknown-profile": candidate.entries[0].profile = "label"; break;
      case "malformed-language": candidate.entries[0].lang = "de-*"; break;
      case "empty-rule": candidate.entries[0].ruleId = ""; break;
      case "missing-revision": delete candidate.matrixRevision; break;
      case "treatment": candidate.entries[0].treatment = "disable-category"; break;
      case "extra": candidate.entries[0].unitKind = "heading"; break;
      case "audit-version": candidate.backendAudit.languageToolVersion = "6.7"; break;
      case "audit-time": candidate.backendAudit.auditedAt = "yesterday"; break;
      case "audit-digest": candidate.backendAudit.ruleInventoryDigest = `sha256:${"0".repeat(64)}`; break;
    }
    expect(m.analysisProfileMatrixSchema.safeParse(candidate).success).toBe(false);
  });
  it("startup rejects a suppressed rule removed from the backend inventory", async () => {
    const { LANGUAGETOOL_RULE_INVENTORY } = await import("../src/languagetool-rule-inventory.js");
    const inventory = structuredClone(LANGUAGETOOL_RULE_INVENTORY);
    inventory.languages.de.ruleIds = [];
    vi.resetModules();
    vi.doMock("../src/languagetool-rule-inventory.js", () => ({ LANGUAGETOOL_RULE_INVENTORY: inventory }));
    await expect(load()).rejects.toThrow(/absent from audited de inventory/);
  });
  it("startup rejects a backend pin mismatch", async () => {
    const { LANGUAGETOOL_RULE_INVENTORY } = await import("../src/languagetool-rule-inventory.js");
    const inventory = { ...structuredClone(LANGUAGETOOL_RULE_INVENTORY), languageToolVersion: "6.7" };
    vi.resetModules();
    vi.doMock("../src/languagetool-rule-inventory.js", () => ({ LANGUAGETOOL_RULE_INVENTORY: inventory }));
    await expect(load()).rejects.toThrow(/does not match the pinned inventory/);
  });
  it("startup digest validation rejects a structurally compatible altered inventory", async () => {
    const { LANGUAGETOOL_RULE_INVENTORY } = await import("../src/languagetool-rule-inventory.js");
    const inventory = structuredClone(LANGUAGETOOL_RULE_INVENTORY);
    inventory.languages.de.ruleIds.push("VERIFIER_ADDED_BACKEND_RULE");
    vi.resetModules();
    vi.doMock("../src/languagetool-rule-inventory.js", () => ({ LANGUAGETOOL_RULE_INVENTORY: inventory }));
    const m = await load();
    await expect(m.validateAnalysisProfileMatrix()).rejects.toThrow(/inventory digest mismatch/);
  });
});
