import {
  BACKEND_ADMISSION_LIMITS,
  CAPABILITY_REVISION,
  EVALUATION_ADMISSION_LIMITS,
  INTERACTIVE_CHECK_METERING_RETENTION_MS,
  INTERACTIVE_CHECK_METERING_REVISION,
  LANGUAGETOOL_SERVER_VERSION,
  PRODUCTION_CONTROL_LIMITS,
  PRODUCTION_CONTROL_POLICY_REVISION,
  RESULT_BYTE_LIMITS,
  capabilityCompositionForRevision,
  capabilityMatrixEntry,
  computeCapabilityCompositionDigest,
  publicGoldensEvidence,
  type CapabilitiesResponse,
  type CapabilityMatrixEntry,
  type LanguageStatus,
} from "@warpgogol/language-tools";

export async function capabilitiesDocument(): Promise<CapabilitiesResponse> {
  const inputs = capabilityCompositionForRevision(CAPABILITY_REVISION);
  if (!inputs) {
    throw new Error(`no capability composition is registered for ${CAPABILITY_REVISION}`);
  }
  return {
    schema: "language-tools/capabilities@2",
    generatedAt: new Date().toISOString(),
    capabilityRevision: CAPABILITY_REVISION,
    capabilityComposition: {
      digest: await computeCapabilityCompositionDigest(inputs),
      inputs,
    },
    interactiveMetering: {
      revision: INTERACTIVE_CHECK_METERING_REVISION,
      enforcement: "measurement-only" as const,
      metadataRetentionDays: INTERACTIVE_CHECK_METERING_RETENTION_MS / (24 * 60 * 60 * 1_000),
    },
    productionControls: {
      revision: PRODUCTION_CONTROL_POLICY_REVISION,
      asynchronousEvaluations: {
        enforcement: "baseline-enforced" as const,
        maxInflightEvaluationsPerTenant:
          EVALUATION_ADMISSION_LIMITS.maxInflightEvaluationsPerTenant,
        maxInflightEvaluationsGlobal: EVALUATION_ADMISSION_LIMITS.maxInflightEvaluationsGlobal,
        maxEvaluationsPerTenantPerHour: PRODUCTION_CONTROL_LIMITS.maxEvaluationsPerTenantPerHour,
        maxEvaluationsPerTenantPerDay: PRODUCTION_CONTROL_LIMITS.maxEvaluationsPerTenantPerDay,
      },
      interactiveChecks: {
        meteringEnforcement: "measurement-only" as const,
        frequencyCapEnforcement: "not-configured" as const,
        costCapEnforcement: "not-configured" as const,
      },
      backend: {
        maxConcurrentRequests: BACKEND_ADMISSION_LIMITS.maxConcurrentRequests,
        burstRequests: BACKEND_ADMISSION_LIMITS.burstRequests,
        sustainedRequestsPerSecond: BACKEND_ADMISSION_LIMITS.sustainedRequestsPerSecond,
        circuitFailureThreshold: PRODUCTION_CONTROL_LIMITS.backendCircuitFailureThreshold,
        circuitCooldownMs: PRODUCTION_CONTROL_LIMITS.backendCircuitCooldownMs,
      },
      resultBytes: {
        maxCheckResponseBytes: RESULT_BYTE_LIMITS.maxCheckResponseBytes,
        maxEvaluationEvidenceBytes: RESULT_BYTE_LIMITS.maxEvaluationEvidenceBytes,
        maxEvaluationResultBytes: RESULT_BYTE_LIMITS.maxEvaluationResultBytes,
      },
    },
    languages: inputs.analysis.capabilityMatrix.languages.map(capabilityLanguage),
  };
}

export function capabilityStatusForLanguage(lang: string): LanguageStatus {
  return capabilityMatrixEntry(lang)?.status ?? "unsupported";
}

function capabilityLanguage(entry: CapabilityMatrixEntry) {
  return {
    lang: entry.lang,
    status: entry.status,
    ...(entry.backendCode
      ? {
          backend: {
            kind: "languagetool" as const,
            serverVersion: LANGUAGETOOL_SERVER_VERSION,
          },
        }
      : {}),
    supports: entry.supports,
    evidence:
      entry.status === "unsupported"
        ? {
            publicGoldens: "not-run" as const,
            privateConformance: "not-applicable" as const,
          }
        : {
            publicGoldens: publicGoldensEvidence(CAPABILITY_REVISION),
            privateConformance: "not-run" as const,
          },
  };
}
