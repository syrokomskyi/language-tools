/*
<MODULE_CONTRACT>
<purpose>
RFC-0002 canonical immutable analysis-profile matrix. The matrix is evaluator
semantics: exact LanguageTool rule treatment for exact supported languages,
validated against the pinned audited backend inventory and versioned as one
scalar revision consumed by cache keys, fingerprints, capabilities, evidence,
and policy review provenance.
</purpose>
<non-goals>
  <item>Do not infer context, concatenate units, alter submitted text, or suppress broad categories.</item>
  <item>Do not support wildcard rules, regexes, producer unit kinds, or freeform categories.</item>
  <item>Do not maintain a worker-local mirror; the worker consumes this package artifact.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0002: introduce analysis-profile-matrix-1 with audited exact fragment suppression of UPPERCASE_SENTENCE_START</item>
</CHANGE_SUMMARY>
*/

import { z } from "zod";
import { LANGUAGETOOL_SERVER_VERSION, LANGUAGETOOL_UPSTREAM_COMMIT } from "./constants.js";
import { canonicalJson, sha256Hex } from "./crypto.js";
import { LANGUAGETOOL_RULE_INVENTORY } from "./languagetool-rule-inventory.js";

export const ANALYSIS_PROFILE_MATRIX_SCHEMA = "language-tools/analysis-profile-matrix@1";
export const ANALYSIS_PROFILE_MATRIX_REVISION = "analysis-profile-matrix-1";
export const LANGUAGETOOL_RULE_INVENTORY_DIGEST =
  "sha256:2cd7607a6b6f67b6e76d96b5e3dda95466164fbd05d294637cea9f17e042ac7f";
export const ANALYSIS_PROFILE_DISABLED_RULES_LIMIT = 1024;

const matrixLanguageSchema = z.enum(["de", "uk", "ru"]);
const matrixProfileSchema = z.enum(["prose", "fragment"]);

export const analysisProfileMatrixEntrySchema = z.strictObject({
  profile: matrixProfileSchema,
  lang: matrixLanguageSchema,
  ruleId: z.string().min(1).max(256),
  treatment: z.literal("suppress"),
  reason: z.string().min(1).max(1024),
});

export const analysisProfileMatrixSchema = z.strictObject({
  schema: z.literal(ANALYSIS_PROFILE_MATRIX_SCHEMA),
  matrixRevision: z.literal(ANALYSIS_PROFILE_MATRIX_REVISION),
  backendAudit: z.strictObject({
    languageToolVersion: z.literal(LANGUAGETOOL_SERVER_VERSION),
    upstreamCommit: z.literal(LANGUAGETOOL_UPSTREAM_COMMIT),
    sourceEndpoint: z.literal("/v2/configinfo"),
    auditedAt: z.string().datetime(),
    ruleInventoryDigest: z.literal(LANGUAGETOOL_RULE_INVENTORY_DIGEST),
  }),
  entries: z.array(analysisProfileMatrixEntrySchema),
});

export type AnalysisProfileMatrixEntry = z.infer<typeof analysisProfileMatrixEntrySchema>;
export type AnalysisProfileMatrix = z.infer<typeof analysisProfileMatrixSchema>;

const sentenceCompletionReason =
  "Live LanguageTool 6.8 audit: UPPERCASE_SENTENCE_START depends on sentence-start completion and fires on an intentionally lowercase standalone fragment; suppression is exact, per-language, and limited to fragment units.";

// @ai-invariant[INV-analysis-matrix-01]: The immutable matrix is exact per-language evaluator semantics validated against the pinned audited backend inventory; unknown, duplicate, broad, or unversioned rule treatment fails closed. (checked-by: test:packages/language-tools/test/analysis-profile-matrix.test.ts)
export const ANALYSIS_PROFILE_MATRIX: AnalysisProfileMatrix = {
  schema: ANALYSIS_PROFILE_MATRIX_SCHEMA,
  matrixRevision: ANALYSIS_PROFILE_MATRIX_REVISION,
  backendAudit: {
    languageToolVersion: LANGUAGETOOL_SERVER_VERSION,
    upstreamCommit: LANGUAGETOOL_UPSTREAM_COMMIT,
    sourceEndpoint: "/v2/configinfo",
    auditedAt: "2026-12-29T13:35:07Z",
    ruleInventoryDigest: LANGUAGETOOL_RULE_INVENTORY_DIGEST,
  },
  entries: [
    {
      profile: "fragment",
      lang: "de",
      ruleId: "UPPERCASE_SENTENCE_START",
      treatment: "suppress",
      reason: sentenceCompletionReason,
    },
    {
      profile: "fragment",
      lang: "ru",
      ruleId: "UPPERCASE_SENTENCE_START",
      treatment: "suppress",
      reason: sentenceCompletionReason,
    },
    {
      profile: "fragment",
      lang: "uk",
      ruleId: "UPPERCASE_SENTENCE_START",
      treatment: "suppress",
      reason: sentenceCompletionReason,
    },
  ],
};

function compareCodeUnitStrings(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

function entrySortKey(entry: AnalysisProfileMatrixEntry): string {
  return `${entry.profile}\u001f${entry.lang}\u001f${entry.ruleId}`;
}

function validateAnalysisProfileMatrixStructure(matrix: AnalysisProfileMatrix): void {
  const parsed = analysisProfileMatrixSchema.parse(matrix);
  const inventoryLanguages = new Map(
    Object.entries(LANGUAGETOOL_RULE_INVENTORY.languages).map(([lang, entry]) => [
      lang,
      new Set(entry.ruleIds),
    ]),
  );
  const seen = new Set<string>();
  const disabledCounts = new Map<string, number>();
  let previousKey = "";
  parsed.entries.forEach((entry, index) => {
    const key = entrySortKey(entry);
    if (seen.has(key)) {
      throw new Error(`duplicate analysis-profile matrix entry: ${key}`);
    }
    seen.add(key);
    if (index > 0 && compareCodeUnitStrings(previousKey, key) >= 0) {
      throw new Error("analysis-profile matrix entries must be sorted by (profile, lang, ruleId)");
    }
    previousKey = key;
    const inventory = inventoryLanguages.get(entry.lang);
    if (!inventory?.has(entry.ruleId)) {
      throw new Error(
        `analysis-profile matrix rule ${entry.ruleId} is absent from audited ${entry.lang} inventory`,
      );
    }
    const disabledKey = `${entry.profile}\u001f${entry.lang}`;
    const nextCount = (disabledCounts.get(disabledKey) ?? 0) + 1;
    if (nextCount > ANALYSIS_PROFILE_DISABLED_RULES_LIMIT) {
      throw new Error(
        `analysis-profile matrix exceeds ${ANALYSIS_PROFILE_DISABLED_RULES_LIMIT} suppressed rules for ${entry.profile}/${entry.lang}`,
      );
    }
    disabledCounts.set(disabledKey, nextCount);
  });
  if (
    parsed.backendAudit.languageToolVersion !== LANGUAGETOOL_RULE_INVENTORY.languageToolVersion ||
    parsed.backendAudit.upstreamCommit !== LANGUAGETOOL_RULE_INVENTORY.upstreamCommit
  ) {
    throw new Error("analysis-profile matrix backend audit does not match the pinned inventory");
  }
}

let matrixStructureValidated = false;

function ensureAnalysisProfileMatrixStructure(): void {
  if (matrixStructureValidated) {
    return;
  }
  validateAnalysisProfileMatrixStructure(ANALYSIS_PROFILE_MATRIX);
  matrixStructureValidated = true;
}

ensureAnalysisProfileMatrixStructure();

const disabledRuleIndex = new Map<string, readonly string[]>();
for (const entry of ANALYSIS_PROFILE_MATRIX.entries) {
  const key = `${entry.profile}\u001f${entry.lang}`;
  const current = disabledRuleIndex.get(key) ?? [];
  disabledRuleIndex.set(key, [...current, entry.ruleId].sort(compareCodeUnitStrings));
}

/**
 * Exact sorted unique rule ids to pass as LanguageTool `disabledRules` for one
 * semantic unit. Absence of an entry deliberately means backend default
 * treatment; unsupported languages return the empty backend-default list and
 * fail closed later through capability coverage.
 */
export function analysisProfileDisabledRules(
  profile: "prose" | "fragment",
  lang: string,
): readonly string[] {
  return disabledRuleIndex.get(`${profile}\u001f${lang}`) ?? [];
}

let inventoryValidationPromise: Promise<void> | undefined;

/**
 * Recompute the pinned inventory digest once per isolate. Structural exact-rule
 * validation already runs at module initialization; this async digest check is
 * the startup/deployment fail-closed companion required for backend pinning.
 */
export function validateAnalysisProfileMatrix(): Promise<void> {
  inventoryValidationPromise ??= (async () => {
    ensureAnalysisProfileMatrixStructure();
    const digest = `sha256:${await sha256Hex(canonicalJson(LANGUAGETOOL_RULE_INVENTORY))}`;
    if (digest !== ANALYSIS_PROFILE_MATRIX.backendAudit.ruleInventoryDigest) {
      throw new Error(
        `analysis-profile matrix inventory digest mismatch: expected ${ANALYSIS_PROFILE_MATRIX.backendAudit.ruleInventoryDigest}, got ${digest}`,
      );
    }
  })();
  return inventoryValidationPromise;
}
