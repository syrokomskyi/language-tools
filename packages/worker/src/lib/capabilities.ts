import {
  CAPABILITY_REVISION,
  INTERACTIVE_CHECK_METERING_RETENTION_MS,
  INTERACTIVE_CHECK_METERING_REVISION,
  LANGUAGETOOL_SERVER_VERSION,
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
    schema: "language-tools/capabilities@1",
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
