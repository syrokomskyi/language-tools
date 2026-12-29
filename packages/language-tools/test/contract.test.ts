import { describe, expect, it } from "vitest";
import {
  ANALYSIS_PROFILE_MATRIX_REVISION,
  CAPABILITY_REVISION,
  aggregateExcludedUnitsAccounting,
  checkRequestSchema,
  computeExcludedUnitsAccounting,
  editorialPolicySchema,
  evaluationEvidenceSchema,
  inputBundleCounts,
  inputBundleSchema,
  summarizeEvaluationInputBundle,
} from "../src/index.js";

const digest = `sha256:${"0".repeat(64)}`;

function unit(overrides: Record<string, unknown> = {}) {
  return {
    unitId: "unit-1",
    text: "Das ist ein Test.",
    unitKind: "paragraph",
    analysisProfile: "prose",
    ...overrides,
  };
}

function checkRequest(overrides: Record<string, unknown> = {}) {
  return {
    schema: "language-tools/check-request@2",
    tenantNamespace: "tenant",
    documentId: "document",
    unitRegistryRevision: "registry-v1",
    lang: "de",
    units: [unit()],
    ...overrides,
  };
}

async function validBundle() {
  const excludedUnits = await computeExcludedUnitsAccounting([
    {
      documentId: "document",
      unitId: "legal-notice",
      unitKind: "legal",
      exclusionClass: "intentional-verbatim",
      lang: "de",
      text: "Impressum",
    },
  ]);
  return {
    schema: "language-tools/input-bundle@2",
    bundleRevision: "bundle-v1",
    tenantNamespace: "tenant",
    createdAt: "2026-12-29T00:00:00.000Z",
    corpus: {
      schema: "test-corpus@2",
      documents: [
        {
          documentId: "document",
          unitRegistryRevision: "registry-v1",
          lang: "de",
          units: [unit()],
          excludedUnits,
        },
      ],
    },
    policy: {
      schema: "language-tools/editorial-policy@2",
    },
    baseline: {
      schema: "language-tools/evaluation-baseline@2",
      entries: [] as { fingerprint: string; note?: string }[],
    },
    editorial: { revision: "editorial-v1" },
  };
}

describe("@2 semantic input contracts", () => {
  it("accepts mixed-language units with document language fallback", () => {
    const parsed = checkRequestSchema.parse(
      checkRequest({
        units: [
          unit(),
          unit({
            unitId: "unit-2",
            text: "Тестовий текст.",
            lang: "uk",
            analysisProfile: "fragment",
          }),
        ],
      }),
    );
    expect(parsed.units).toHaveLength(2);
    expect(parsed.units[1]?.analysisProfile).toBe("fragment");
  });

  it("rejects missing effective language, duplicate unit ids, and retired @1 input", () => {
    const noLang = checkRequest({ lang: undefined });
    expect(checkRequestSchema.safeParse(noLang).success).toBe(false);
    const duplicate = checkRequest({ units: [unit(), unit()] });
    expect(checkRequestSchema.safeParse(duplicate).success).toBe(false);
    const retired = {
      schema: "language-tools/check-request@1",
      tenantNamespace: "tenant",
      documentId: "document",
      lang: "de",
      segments: [{ segmentId: "a", text: "Alt." }],
    };
    expect(checkRequestSchema.safeParse(retired).success).toBe(false);
  });

  it("rejects unknown fields and invalid opaque identifiers", () => {
    expect(checkRequestSchema.safeParse(checkRequest({ unexpected: true })).success).toBe(false);
    expect(checkRequestSchema.safeParse(checkRequest({ documentId: "white space" })).success).toBe(
      false,
    );
  });
});

describe("@2 evaluation bundles and exclusion accounting", () => {
  it("accepts a bundle with plaintext-free excluded-unit accounting", async () => {
    const parsed = inputBundleSchema.parse(await validBundle());
    expect(parsed.corpus.documents[0]?.excludedUnits?.count).toBe(1);
    expect(parsed.corpus.documents[0]?.excludedUnits?.digest).toMatch(/^sha256:[a-f0-9]{64}$/);
  });

  it("rejects malformed class totals and duplicate baseline fingerprints", async () => {
    const bundle = await validBundle();
    const document = bundle.corpus.documents[0]!;
    document.excludedUnits = {
      ...document.excludedUnits!,
      count: 2,
    };
    expect(inputBundleSchema.safeParse(bundle).success).toBe(false);

    const duplicateBaseline = await validBundle();
    duplicateBaseline.baseline = {
      schema: "language-tools/evaluation-baseline@2",
      entries: [{ fingerprint: "fp" }, { fingerprint: "fp" }],
    };
    expect(inputBundleSchema.safeParse(duplicateBaseline).success).toBe(false);
  });

  it("derives counts, digests, and aggregate exclusion accounting deterministically", async () => {
    const parsed = inputBundleSchema.parse(await validBundle());
    expect(inputBundleCounts(parsed)).toEqual({
      documents: 1,
      evaluatedUnits: 1,
      excludedUnits: 1,
      chars: 17,
    });
    const first = await summarizeEvaluationInputBundle(parsed);
    const second = await summarizeEvaluationInputBundle(parsed);
    expect(first.digests).toEqual(second.digests);
    expect(first.excludedUnits).toEqual(
      await aggregateExcludedUnitsAccounting(parsed.corpus.documents),
    );
    expect(first.excludedUnits.count).toBe(1);
  });
});

describe("@2 editorial policy", () => {
  it("accepts exact conjunctive semantic scopes", () => {
    const parsed = editorialPolicySchema.parse({
      schema: "language-tools/editorial-policy@2",
      disabledRules: [
        {
          ruleId: "UPPERCASE_SENTENCE_START",
          reason: "exact fragment exception",
          scope: {
            lang: "de",
            ruleId: "UPPERCASE_SENTENCE_START",
            unitKind: "label",
            analysisProfile: "fragment",
            documentId: "document",
            unitId: "unit-1",
          },
        },
      ],
    });
    expect(parsed.disabledRules[0]?.scope?.unitId).toBe("unit-1");
  });

  it("rejects wildcard or regex rule syntax and retired positional scope fields", () => {
    const base = {
      schema: "language-tools/editorial-policy@2",
      disabledRules: [{ ruleId: "RULE_.*", reason: "wildcard", scope: { lang: "de" } }],
    };
    expect(editorialPolicySchema.safeParse(base).success).toBe(false);
    const positional = {
      schema: "language-tools/editorial-policy@2",
      disabledRules: [
        {
          ruleId: "UPPERCASE_SENTENCE_START",
          reason: "retired positional scope",
          scope: { segmentId: "html>body>p:0" },
        },
      ],
    };
    expect(editorialPolicySchema.safeParse(positional).success).toBe(false);
  });
});

describe("@2 evaluation evidence", () => {
  it("parses unit-scoped evidence with registry and matrix provenance", () => {
    const parsed = evaluationEvidenceSchema.parse({
      schema: "language-tools/evaluation-evidence@2",
      evaluationId: "evaluation",
      tenantNamespace: "tenant",
      detailLevel: "standard",
      inputDigests: { bundle: digest, corpus: digest, policy: digest, baseline: digest },
      counts: { documents: 1, evaluatedUnits: 1, excludedUnits: 0, chars: 17 },
      excludedUnits: { count: 0, classes: [], digest },
      unitRegistryRevisions: [{ documentId: "document", unitRegistryRevision: "registry-v1" }],
      coverage: {
        status: "covered",
        facts: [
          {
            documentId: "document",
            unitId: "unit-1",
            lang: "de",
            unitKind: "paragraph",
            analysisProfile: "prose",
            status: "supported",
            checked: true,
          },
        ],
        violations: [],
      },
      findings: [],
      baselineDiff: {
        new: [],
        matched: [],
        stale: [],
        counts: {
          newFindings: 0,
          matchedBaselineEntries: 0,
          staleBaselineEntries: 0,
          suppressedFindings: 0,
        },
      },
      semanticDiff: { status: "not-requested" },
      cache: { status: "disabled", hits: 0, misses: 0 },
      provenance: {
        backend: "languagetool",
        capabilityRevision: CAPABILITY_REVISION,
        capabilityCompositionDigest: digest,
        analysisProfileMatrix: { revision: ANALYSIS_PROFILE_MATRIX_REVISION },
        productRevision: "test",
        bundleRevision: "bundle-v1",
        corpusSchema: "test-corpus@2",
        policySchema: "language-tools/editorial-policy@2",
        baselineSchema: "language-tools/evaluation-baseline@2",
        editorialRevision: "editorial-v1",
      },
      errors: [],
      verdict: {
        status: "pass",
        summary: {
          newFindings: 0,
          staleBaselineEntries: 0,
          coverageViolations: 0,
          suppressedFindings: 0,
        },
      },
    });
    expect(parsed.schema).toBe("language-tools/evaluation-evidence@2");
    expect(parsed.unitRegistryRevisions[0]?.unitRegistryRevision).toBe("registry-v1");
  });
});
