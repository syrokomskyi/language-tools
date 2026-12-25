import {
  CAPABILITY_REVISION,
  LANGUAGETOOL_SERVER_VERSION,
  publicGoldensEvidence,
  type CapabilitiesResponse,
  type LanguageStatus,
} from "@warpgogol/language-tools";

export function capabilitiesDocument(): CapabilitiesResponse {
  return {
    schema: "language-tools/capabilities@1",
    generatedAt: new Date().toISOString(),
    capabilityRevision: CAPABILITY_REVISION,
    languages: [
      supportedLanguage("uk"),
      supportedLanguage("de"),
      supportedLanguage("ru"),
      {
        lang: "uz",
        status: "unsupported",
        supports: {
          spelling: false,
          grammar: false,
          style: false,
          punctuation: false,
        },
        evidence: {
          publicGoldens: "not-run",
          privateConformance: "not-applicable",
        },
      },
    ],
  };
}

export function capabilityStatusForLanguage(lang: string): LanguageStatus {
  return lang === "uk" || lang === "de" || lang === "ru" ? "supported" : "unsupported";
}

function supportedLanguage(lang: "uk" | "de" | "ru") {
  return {
    lang,
    status: "supported" as const,
    backend: {
      kind: "languagetool" as const,
      serverVersion: LANGUAGETOOL_SERVER_VERSION,
    },
    supports: {
      spelling: true,
      grammar: true,
      style: true,
      punctuation: true,
    },
    evidence: {
      publicGoldens: publicGoldensEvidence(CAPABILITY_REVISION),
      privateConformance: "not-run" as const,
    },
  };
}
