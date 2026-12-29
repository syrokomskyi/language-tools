import { describe, expect, it } from "vitest";
import {
  ANALYSIS_PROFILE_MATRIX_REVISION,
  CAPABILITY_COMPOSITION,
  CAPABILITY_COMPOSITIONS,
  CAPABILITY_REVISION,
  UNIT_SEMANTICS_REVISION,
  capabilityCompositionForRevision,
  capabilityCompositionSchema,
  capabilityMatrixEntry,
  computeCapabilityCompositionDigest,
  computeCapabilityRevisionForComposition,
} from "../src/index.js";

describe("capability composition", () => {
  it("exposes semantic-unit and analysis-profile-matrix evaluator inputs", () => {
    expect(CAPABILITY_COMPOSITION.schema).toBe("language-tools/capability-composition@2");
    expect(CAPABILITY_COMPOSITION.analysis.textUnits).toEqual({
      revision: UNIT_SEMANTICS_REVISION,
      semantics: "producer-semantic-units-atomic-no-splitting-or-joining",
    });
    expect(CAPABILITY_COMPOSITION.analysis.analysisProfileMatrix).toEqual({
      revision: ANALYSIS_PROFILE_MATRIX_REVISION,
    });
    expect(CAPABILITY_COMPOSITION.cache.unitArtifactSchema).toBe(
      "language-tools/unit-analysis-cache@1",
    );
  });

  it("round-trips through the public schema and registry", () => {
    expect(() => capabilityCompositionSchema.parse(CAPABILITY_COMPOSITION)).not.toThrow();
    expect(capabilityCompositionForRevision(CAPABILITY_REVISION)).toBe(CAPABILITY_COMPOSITION);
    expect(capabilityCompositionForRevision("unknown-revision")).toBeUndefined();
    expect(CAPABILITY_COMPOSITIONS).toEqual([
      { capabilityRevision: CAPABILITY_REVISION, inputs: CAPABILITY_COMPOSITION },
    ]);
  });

  it("computes a deterministic digest distinct from the human revision", async () => {
    const digest = await computeCapabilityCompositionDigest();
    expect(digest).toMatch(/^sha256:[a-f0-9]{64}$/);
    await expect(computeCapabilityCompositionDigest()).resolves.toBe(digest);
    await expect(computeCapabilityRevisionForComposition()).resolves.toMatch(
      /^ltcap2-[a-f0-9]{64}$/,
    );
    await expect(computeCapabilityRevisionForComposition()).resolves.not.toBe(CAPABILITY_REVISION);
  });

  it("keeps the supported-language matrix explicit", () => {
    expect(capabilityMatrixEntry("uk")).toMatchObject({
      status: "supported",
      backendCode: "uk-UA",
    });
    expect(capabilityMatrixEntry("de")).toMatchObject({
      status: "supported",
      backendCode: "de-DE",
    });
    expect(capabilityMatrixEntry("ru")).toMatchObject({
      status: "supported",
      backendCode: "ru-RU",
    });
    expect(capabilityMatrixEntry("uz")).toMatchObject({ status: "unsupported", backendCode: null });
  });
});
