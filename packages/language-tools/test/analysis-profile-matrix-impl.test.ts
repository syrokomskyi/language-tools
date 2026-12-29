import { describe, expect, it } from "vitest";
import {
  ANALYSIS_PROFILE_MATRIX,
  ANALYSIS_PROFILE_MATRIX_REVISION,
  ANALYSIS_PROFILE_MATRIX_SCHEMA,
  LANGUAGETOOL_RULE_INVENTORY,
  analysisProfileDisabledRules,
  validateAnalysisProfileMatrix,
} from "../src/index.js";

describe("analysis-profile matrix implementation regression", () => {
  it("pins the audited LanguageTool inventory", () => {
    expect(LANGUAGETOOL_RULE_INVENTORY.languageToolVersion).toBe("6.8");
    expect(LANGUAGETOOL_RULE_INVENTORY.languages.de.ruleIds).toHaveLength(2416);
    expect(LANGUAGETOOL_RULE_INVENTORY.languages.uk.ruleIds).toHaveLength(654);
    expect(LANGUAGETOOL_RULE_INVENTORY.languages.ru.ruleIds).toHaveLength(503);
  });

  it("contains only exact sorted fragment suppressions in revision 1", () => {
    expect(ANALYSIS_PROFILE_MATRIX.schema).toBe(ANALYSIS_PROFILE_MATRIX_SCHEMA);
    expect(ANALYSIS_PROFILE_MATRIX.matrixRevision).toBe(ANALYSIS_PROFILE_MATRIX_REVISION);
    expect(ANALYSIS_PROFILE_MATRIX.entries).toHaveLength(3);
    expect(ANALYSIS_PROFILE_MATRIX.entries.map((entry) => entry.ruleId)).toEqual([
      "UPPERCASE_SENTENCE_START",
      "UPPERCASE_SENTENCE_START",
      "UPPERCASE_SENTENCE_START",
    ]);
    expect(ANALYSIS_PROFILE_MATRIX.entries.every((entry) => entry.profile === "fragment")).toBe(
      true,
    );
  });

  it("returns exact disabled rules only for fragment units", () => {
    expect(analysisProfileDisabledRules("fragment", "de")).toEqual(["UPPERCASE_SENTENCE_START"]);
    expect(analysisProfileDisabledRules("fragment", "uk")).toEqual(["UPPERCASE_SENTENCE_START"]);
    expect(analysisProfileDisabledRules("fragment", "ru")).toEqual(["UPPERCASE_SENTENCE_START"]);
    expect(analysisProfileDisabledRules("prose", "de")).toEqual([]);
    expect(analysisProfileDisabledRules("fragment", "uz")).toEqual([]);
  });

  it("recomputes the pinned inventory digest", async () => {
    await expect(validateAnalysisProfileMatrix()).resolves.toBeUndefined();
  });
});
