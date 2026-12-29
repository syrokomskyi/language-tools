import { describe, expect, it, vi } from "vitest";
vi.mock("@warpgogol/language-tools", () => import("../../language-tools/src/index.js"));
import { capabilitiesDocument } from "../src/lib/capabilities.js";
import { capabilitiesResponseSchema } from "../../language-tools/src/schemas.js";
import { capabilityCompositionSchema, computeCapabilityCompositionDigest, computeCapabilityRevisionForComposition, capabilityCompositionForRevision } from "../../language-tools/src/capability.js";
import { ANALYSIS_PROFILE_MATRIX_REVISION } from "../../language-tools/src/analysis-profile-matrix.js";
import { computeFindingFingerprint } from "../../language-tools/src/crypto.js";

// Invariant binding: INV-capability-attribution-01 — public composition and its
// registered revision name the active matrix; rotating that input changes the
// composition digest, derived capability revision and finding identity. Cache
// invalidation and evidence attribution are exercised in their dedicated probes.
describe("RFC-0002 capability attribution", () => {
  it("emits capabilities@2 with composition@2 and active matrix provenance", async () => {
    const document = await capabilitiesDocument();
    expect(document.schema).toBe("language-tools/capabilities@2");
    expect(capabilitiesResponseSchema.safeParse(document).success).toBe(true);
    const { inputs, digest } = document.capabilityComposition;
    expect(inputs.schema).toBe("language-tools/capability-composition@2");
    expect(inputs.analysis.analysisProfileMatrix.revision).toBe(ANALYSIS_PROFILE_MATRIX_REVISION);
    expect(digest).toBe(await computeCapabilityCompositionDigest(inputs));
    expect(document.capabilityRevision.length).toBeGreaterThan(0);
    expect(capabilityCompositionForRevision(document.capabilityRevision)).toEqual(inputs);
    expect(capabilitiesResponseSchema.safeParse({ ...document, schema: "language-tools/capabilities@1" }).success).toBe(false);
    const missing = structuredClone(inputs) as any;
    delete missing.analysis.analysisProfileMatrix;
    expect(capabilityCompositionSchema.safeParse(missing).success).toBe(false);
    expect(capabilitiesResponseSchema.safeParse({ ...document, capabilityComposition: undefined }).success).toBe(false);
  });
  it("makes a matrix-only rotation observable in composition and finding identity", async () => {
    const { capabilityComposition: { inputs, digest } } = await capabilitiesDocument();
    const changed = structuredClone(inputs);
    changed.analysis.analysisProfileMatrix.revision = "analysis-profile-matrix-2";
    expect(await computeCapabilityCompositionDigest(changed)).not.toBe(digest);
    expect(await computeCapabilityRevisionForComposition(changed)).not.toBe(await computeCapabilityRevisionForComposition(inputs));
    const identity = { tenantScope: "acceptance", documentId: "catalog", unitId: "title", effectiveLang: "de", analysisProfile: "fragment", matrixRevision: ANALYSIS_PROFILE_MATRIX_REVISION, offsetStart: 0, offsetEnd: 5, ruleId: "SPELLING", matchedTextHash: "a".repeat(64) };
    expect(await computeFindingFingerprint({ ...identity, matrixRevision: changed.analysis.analysisProfileMatrix.revision })).not.toBe(await computeFindingFingerprint(identity));
  });
});
