import { describe, expect, it, vi } from "vitest";
// Resolve the real shared production source; no built dist snapshot or behavior mock.
vi.mock("@warpgogol/language-tools", () => import("../../language-tools/src/index.js"));
import { ANALYSIS_PROFILE_MATRIX, ANALYSIS_PROFILE_MATRIX_REVISION } from "../../language-tools/src/analysis-profile-matrix.js";
import { computeFindingFingerprint, sha256Hex } from "../../language-tools/src/crypto.js";
import { languageToolRequestBody, backendLanguageCode, normalizeLanguageToolResponse } from "../src/lib/languagetool.js";
import { analyzeUnitBatch } from "../src/lib/segment-analysis.js";

// Invariant binding: INV-backend-rule-treatment-01 — capture actual batch RPC
// bodies and require exact matrix suppression, unchanged text and language.
describe("RFC-0002 backend request semantics", () => {
  it.each(["de", "uk", "ru"])("sends only exact fragment rules for %s", async (lang) => {
    const text = "  kleiner & größer +\nЦе слово 😀\r\n";
    const bodies: string[] = [];
    const ctx = { exports: { LanguageToolBackend: { getByName: () => ({ proxyLanguageToolCheck: async (body: string) => {
      bodies.push(body);
      return { ok: true, status: 200, body: JSON.stringify({ software: { version: "6.8" }, matches: [] }) };
    } }) } } } as unknown as ExecutionContext;
    const backendCode = backendLanguageCode(lang)!;
    for (const analysisProfile of ["fragment", "prose"] as const) {
      await analyzeUnitBatch({ items: [{ documentId: "catalog", unit: { unitId: "title", text, unitKind: "title", analysisProfile }, effectiveLang: lang, backendCode }], tenantScope: "verifier", concurrency: 1, ctx });
    }
    const expected = [...new Set(ANALYSIS_PROFILE_MATRIX.entries.filter((e) => e.profile === "fragment" && e.lang === lang).map((e) => e.ruleId))].sort();
    expect(expected.length).toBeGreaterThan(0);
    const fragment = new URLSearchParams(bodies[0]);
    const prose = new URLSearchParams(bodies[1]);
    expect(Object.fromEntries(fragment)).toEqual({ text, language: backendCode, disabledRules: expected.join(",") });
    expect(Object.fromEntries(prose)).toEqual({ text, language: backendCode });
    expect([...fragment.keys()].sort()).toEqual(["disabledRules", "language", "text"]);
    expect(languageToolRequestBody(text, backendCode, expected)).toBe(bodies[0]);
  });
  it("preserves UTF-16 spans and binds findings using effective language and active matrix", async () => {
    const text = "😀 Feler";
    const finding = (await normalizeLanguageToolResponse({ text, tenantScope: "verifier", documentId: "catalog", unitId: "title", effectiveLang: "de", analysisProfile: "fragment", payload: { software: { version: "6.8" }, matches: [{ message: "Check spelling", offset: 3, length: 5, replacements: [{ value: "Fehler" }], rule: { id: "SPELLING", category: { id: "TYPOS" } } }] } }))[0];
    expect(finding).toMatchObject({ offset: 3, length: 5, matchedText: "Feler", replacements: ["Fehler"] });
    expect(finding.fingerprint).toBe(await computeFindingFingerprint({ tenantScope: "verifier", documentId: "catalog", unitId: "title", effectiveLang: "de", analysisProfile: "fragment", matrixRevision: ANALYSIS_PROFILE_MATRIX_REVISION, offsetStart: 3, offsetEnd: 8, ruleId: "SPELLING", matchedTextHash: await sha256Hex("Feler") }));
  });
});
