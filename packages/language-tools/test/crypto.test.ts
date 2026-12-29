import { describe, expect, it } from "vitest";
import { computeFindingFingerprint, sha256Hex } from "../src/crypto.js";

// Invariant binding: INV-finding-identity-01 — every contracted semantic axis
// changes identity; diagnostic and presentation metadata cannot change it.
const identity = {
  tenantScope: "consumer\u001fverifier", documentId: "catalog", unitId: "action.buy",
  effectiveLang: "de", analysisProfile: "fragment", matrixRevision: "analysis-profile-matrix-1",
  offsetStart: 2, offsetEnd: 7, ruleId: "SPELLING", matchedTextHash: "a".repeat(64),
};
describe("RFC-0002 finding@2 identity", () => {
  it("uses the production contract's versioned canonical field order", async () => {
    const canonical = ["language-tools/finding@2", "consumer\u001fverifier", "catalog", "action.buy", "de", "fragment", "analysis-profile-matrix-1", "2", "7", "SPELLING", "a".repeat(64)].join("\u001f");
    expect(await computeFindingFingerprint(identity)).toBe(`ltf2_${(await sha256Hex(canonical)).slice(0, 32)}`);
    expect(await computeFindingFingerprint({ ...identity })).toBe(await computeFindingFingerprint(identity));
  });
  it.each([
    ["tenantScope", "other-consumer\u001fverifier"], ["documentId", "catalog.other"],
    ["unitId", "action.cancel"], ["effectiveLang", "uk"], ["analysisProfile", "prose"],
    ["matrixRevision", "analysis-profile-matrix-2"], ["offsetStart", 3], ["offsetEnd", 8],
    ["ruleId", "GRAMMAR"], ["matchedTextHash", "b".repeat(64)],
  ])("changes when %s changes", async (field, value) => {
    expect(await computeFindingFingerprint({ ...identity, [field]: value })).not.toBe(await computeFindingFingerprint(identity));
  });
  it("ignores locator, producer kind, registry, ordering and editorial metadata", async () => {
    const extra = { ...identity, locator: { label: "main/card/8" }, unitKind: "title", unitRegistryRevision: "r2", position: 99, policyDigest: "new-policy", message: "Different wording", replacements: ["another"] };
    expect(await computeFindingFingerprint(extra)).toBe(await computeFindingFingerprint(identity));
  });
  it("distinguishes exact matched text including Unicode normalization and trailing space", async () => {
    const fingerprints = await Promise.all(["ä", "a\u0308", "ä "].map(async (text) => computeFindingFingerprint({ ...identity, matchedTextHash: await sha256Hex(text) })));
    expect(new Set(fingerprints).size).toBe(3);
  });
});
