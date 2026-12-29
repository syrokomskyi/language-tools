import { describe, expect, it } from "vitest";
import { computeFindingFingerprint } from "../src/index.js";

const base = {
  tenantScope: "tenant",
  documentId: "document",
  unitId: "unit",
  effectiveLang: "de",
  analysisProfile: "prose",
  matrixRevision: "analysis-profile-matrix-1",
  offsetStart: 0,
  offsetEnd: 3,
  ruleId: "RULE",
  matchedTextHash: "sha256:abc",
};

describe("finding fingerprint implementation regression", () => {
  it("is deterministic and generation-bound", async () => {
    const first = await computeFindingFingerprint(base);
    expect(first).toMatch(/^ltf2_[a-f0-9]{32}$/);
    await expect(computeFindingFingerprint(base)).resolves.toBe(first);
  });

  it("changes for unit, profile, matrix, and span inputs", async () => {
    const first = await computeFindingFingerprint(base);
    for (const change of [
      { unitId: "other" },
      { analysisProfile: "fragment" },
      { matrixRevision: "analysis-profile-matrix-2" },
      { offsetStart: 1 },
    ]) {
      await expect(computeFindingFingerprint({ ...base, ...change })).resolves.not.toBe(first);
    }
  });
});
