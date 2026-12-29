import {
  ANALYSIS_PROFILE_MATRIX_REVISION,
  LANGUAGETOOL_SERVER_VERSION,
  SYNC_CHECK_LIMITS,
  type AnalysisProfile,
  type Finding,
  computeFindingFingerprint,
  sha256Hex,
} from "@warpgogol/language-tools";
import { z } from "zod";
import { serviceError } from "./service-error.js";

const languageToolReplacementSchema = z.object({
  value: z.string(),
});

const languageToolMatchSchema = z.object({
  message: z.string(),
  shortMessage: z.string().optional(),
  offset: z.number().int().nonnegative(),
  length: z.number().int().nonnegative(),
  replacements: z.array(languageToolReplacementSchema).default([]),
  rule: z.object({
    id: z.string(),
    category: z
      .object({
        id: z.string().optional(),
        name: z.string().optional(),
      })
      .optional(),
  }),
  issueType: z.string().optional(),
});

const languageToolCheckResponseSchema = z.object({
  software: z.object({
    version: z.string(),
  }),
  matches: z.array(languageToolMatchSchema).default([]),
});

export type CanonicalFinding = Omit<Finding, "fingerprint"> & {
  matchedTextHash: string;
};

export type LanguageToolBackendCode = "uk-UA" | "de-DE" | "ru-RU";

export function backendLanguageCode(lang: string): LanguageToolBackendCode | undefined {
  switch (lang) {
    case "uk":
      return "uk-UA";
    case "de":
      return "de-DE";
    case "ru":
      return "ru-RU";
    default:
      return undefined;
  }
}

// @ai-invariant[INV-backend-rule-treatment-01]: Analysis-profile treatment reaches the pinned backend only as exact matrix-derived disabledRules; submitted text, offsets, language, and all other request semantics remain byte-identical. (checked-by: test:packages/worker/test/languagetool.test.ts)
export function languageToolRequestBody(
  text: string,
  backendCode: LanguageToolBackendCode,
  disabledRules: readonly string[] = [],
): string {
  const params = new URLSearchParams();
  params.set("text", text);
  params.set("language", backendCode);
  if (disabledRules.length > 0) {
    params.set("disabledRules", disabledRules.join(","));
  }
  return params.toString();
}

export async function normalizeLanguageToolResponseCanonical(options: {
  payload: unknown;
  text: string;
}): Promise<CanonicalFinding[]> {
  const parsed = languageToolCheckResponseSchema.safeParse(options.payload);
  if (!parsed.success) {
    throw serviceError(
      503,
      "backend_unavailable",
      "Language backend returned an invalid response contract.",
      true,
      { backend: "languagetool" },
    );
  }

  if (parsed.data.software.version !== LANGUAGETOOL_SERVER_VERSION) {
    throw serviceError(
      503,
      "backend_unavailable",
      "Language backend version does not match the pinned product capability revision.",
      true,
      {
        backend: "languagetool",
        expectedVersion: LANGUAGETOOL_SERVER_VERSION,
      },
    );
  }

  const findings: CanonicalFinding[] = [];
  for (const match of parsed.data.matches) {
    const end = match.offset + match.length;
    if (end > options.text.length) {
      throw serviceError(
        503,
        "backend_unavailable",
        "Language backend returned offsets outside the analyzed unit.",
        true,
        { backend: "languagetool" },
      );
    }

    const exactMatchedText = options.text.slice(match.offset, end);
    const matchedText = [...exactMatchedText]
      .slice(0, SYNC_CHECK_LIMITS.maxMatchedTextChars)
      .join("");
    const matchedTextTruncated = matchedText !== exactMatchedText;
    const matchedTextHash = await sha256Hex(exactMatchedText);
    const category = normalizeCategory(match.rule.category?.id, match.issueType);

    findings.push({
      rule: {
        id: match.rule.id,
        category,
      },
      message: match.shortMessage || match.message,
      issueType: category,
      offset: match.offset,
      length: match.length,
      matchedText,
      ...(matchedTextTruncated ? { matchedTextTruncated: true } : {}),
      matchedTextHash,
      replacements: match.replacements
        .map((replacement) => replacement.value)
        .slice(0, SYNC_CHECK_LIMITS.maxReplacements),
      provenance: {
        backend: "languagetool",
        serverVersion: LANGUAGETOOL_SERVER_VERSION,
      },
    });
  }

  return findings;
}

export async function normalizeLanguageToolResponse(options: {
  payload: unknown;
  text: string;
  tenantScope: string;
  documentId: string;
  unitId: string;
  effectiveLang: string;
  analysisProfile: AnalysisProfile;
}): Promise<Finding[]> {
  const canonicalFindings = await normalizeLanguageToolResponseCanonical({
    payload: options.payload,
    text: options.text,
  });
  return Promise.all(
    canonicalFindings.map((finding) =>
      bindCanonicalFinding({
        finding,
        tenantScope: options.tenantScope,
        documentId: options.documentId,
        unitId: options.unitId,
        effectiveLang: options.effectiveLang,
        analysisProfile: options.analysisProfile,
      }),
    ),
  );
}

export async function bindCanonicalFinding(options: {
  finding: CanonicalFinding;
  tenantScope: string;
  documentId: string;
  unitId: string;
  effectiveLang: string;
  analysisProfile: AnalysisProfile;
}): Promise<Finding> {
  const { matchedTextHash, ...canonical } = options.finding;
  const end = canonical.offset + canonical.length;
  const fingerprint = await computeFindingFingerprint({
    tenantScope: options.tenantScope,
    documentId: options.documentId,
    unitId: options.unitId,
    effectiveLang: options.effectiveLang,
    analysisProfile: options.analysisProfile,
    matrixRevision: ANALYSIS_PROFILE_MATRIX_REVISION,
    offsetStart: canonical.offset,
    offsetEnd: end,
    ruleId: canonical.rule.id,
    matchedTextHash,
  });
  return {
    fingerprint,
    ...canonical,
  };
}

export function shapeFindingForDetailLevel(
  finding: Finding,
  detailLevel: "minimal" | "standard" | "diagnostic",
): Finding {
  if (detailLevel === "minimal") {
    return {
      fingerprint: finding.fingerprint,
      rule: {
        id: finding.rule.id,
      },
      message: finding.message,
      offset: finding.offset,
      length: finding.length,
      matchedText: finding.matchedText,
      ...(finding.matchedTextTruncated
        ? { matchedTextTruncated: finding.matchedTextTruncated }
        : {}),
      replacements: finding.replacements,
    };
  }
  return finding;
}

function normalizeCategory(categoryId: string | undefined, issueType: string | undefined): string {
  const source = `${categoryId ?? ""} ${issueType ?? ""}`.toLowerCase();
  if (source.includes("typo") || source.includes("misspell")) {
    return "spelling";
  }
  if (source.includes("grammar") || source.includes("casing") || source.includes("syntax")) {
    return "grammar";
  }
  if (source.includes("punct")) {
    return "punctuation";
  }
  if (source.includes("style")) {
    return "style";
  }
  return "other";
}
