import {
  CAPABILITY_COMPOSITION,
  CAPABILITY_REVISION,
  capabilitiesResponseSchema,
  computeCapabilityCompositionDigest,
} from "@warpgogol/language-tools";
import { describe, expect, it } from "vitest";
import { capabilitiesDocument, capabilityStatusForLanguage } from "../src/lib/capabilities.js";

describe("capabilities document", () => {
  it("exposes the exact current capability composition and deterministic digest", async () => {
    const document = await capabilitiesDocument();

    expect(capabilitiesResponseSchema.safeParse(document).success).toBe(true);
    expect(document.capabilityRevision).toBe(CAPABILITY_REVISION);
    expect(document.capabilityComposition.inputs).toBe(CAPABILITY_COMPOSITION);
    expect(document.capabilityComposition.digest).toBe(
      await computeCapabilityCompositionDigest(CAPABILITY_COMPOSITION),
    );
  });

  it("discloses the versioned production-control posture without final interactive numeric caps", async () => {
    const document = await capabilitiesDocument();

    expect(document.productionControls).toEqual({
      revision: "production-control-policy-1",
      asynchronousEvaluations: {
        enforcement: "baseline-enforced",
        maxInflightEvaluationsPerTenant: 2,
        maxInflightEvaluationsGlobal: 4,
        maxEvaluationsPerTenantPerHour: 4,
        maxEvaluationsPerTenantPerDay: 12,
      },
      interactiveChecks: {
        meteringEnforcement: "measurement-only",
        frequencyCapEnforcement: "not-configured",
        costCapEnforcement: "not-configured",
      },
      backend: {
        maxConcurrentRequests: 4,
        burstRequests: 4,
        sustainedRequestsPerSecond: 4,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 60_000,
      },
      resultBytes: {
        maxCheckResponseBytes: 1_048_576,
        maxEvaluationEvidenceBytes: 8_388_608,
        maxEvaluationResultBytes: 9_437_184,
      },
    });
  });

  it("derives public language entries from the composition matrix", async () => {
    const document = await capabilitiesDocument();

    expect(document.languages.map((entry) => entry.lang)).toEqual(["uk", "de", "ru", "uz"]);
    for (const entry of document.languages) {
      const matrixEntry = CAPABILITY_COMPOSITION.analysis.capabilityMatrix.languages.find(
        (candidate) => candidate.lang === entry.lang,
      );
      expect(matrixEntry).toBeDefined();
      expect(entry.status).toBe(matrixEntry?.status);
      expect(entry.supports).toEqual(matrixEntry?.supports);
    }
    expect(document.languages.find((entry) => entry.lang === "uk")).toMatchObject({
      status: "supported",
      backend: { kind: "languagetool", serverVersion: "6.8" },
      evidence: { publicGoldens: "pass", privateConformance: "not-run" },
    });
    expect(document.languages.find((entry) => entry.lang === "uz")).toMatchObject({
      status: "unsupported",
      evidence: { publicGoldens: "not-run", privateConformance: "not-applicable" },
    });
    expect(document.languages.find((entry) => entry.lang === "uz")?.backend).toBeUndefined();
  });

  it("derives coverage routing status from the same matrix", () => {
    expect(capabilityStatusForLanguage("uk")).toBe("supported");
    expect(capabilityStatusForLanguage("de")).toBe("supported");
    expect(capabilityStatusForLanguage("ru")).toBe("supported");
    expect(capabilityStatusForLanguage("uz")).toBe("unsupported");
    expect(capabilityStatusForLanguage("en")).toBe("unsupported");
  });
});
