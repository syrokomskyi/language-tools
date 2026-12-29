import { describe, expect, it } from "vitest";
import {
  CAPABILITY_REVISION,
  CONFORMANCE_FIXTURE_SCHEMA,
  conformanceCorpusSchema,
  evaluateConformanceCase,
  publicGoldensEvidence,
  type CheckResponse,
  type ConformanceCase,
} from "../src/index.js";

const baseCase: ConformanceCase = {
  id: "case-1",
  lang: "de",
  dimension: "clean",
  provenance: { kind: "synthetic", note: "implementation regression fixture" },
  documentId: "document",
  unitRegistryRevision: "registry-v1",
  unitId: "unit-1",
  unitKind: "paragraph",
  analysisProfile: "prose",
  text: "Das ist ein Test.",
  expect: {
    coverageStatus: "covered",
    capabilityStatus: "supported",
    checked: true,
    findings: [],
  },
};

function response(overrides: Partial<CheckResponse> = {}): CheckResponse {
  return {
    schema: "language-tools/check-response@2",
    tenantNamespace: "tenant",
    documentId: "document",
    unitRegistryRevision: "registry-v1",
    detailLevel: "standard",
    coverage: {
      status: "covered",
      facts: [
        {
          unitId: "unit-1",
          lang: "de",
          unitKind: "paragraph",
          analysisProfile: "prose",
          status: "supported",
          checked: true,
        },
      ],
    },
    results: [
      {
        unitId: "unit-1",
        lang: "de",
        unitKind: "paragraph",
        analysisProfile: "prose",
        capabilityRevision: CAPABILITY_REVISION,
        cache: { status: "disabled" },
        findings: [],
      },
    ],
    ...overrides,
  };
}

describe("conformance helpers", () => {
  it("parses a semantic-unit conformance corpus", () => {
    const corpus = conformanceCorpusSchema.parse({
      schema: CONFORMANCE_FIXTURE_SCHEMA,
      revision: "test-v1",
      capabilityRevision: CAPABILITY_REVISION,
      provenance: { kind: "synthetic", note: "test" },
      cases: [baseCase],
    });
    expect(corpus.cases[0]?.unitId).toBe("unit-1");
  });

  it("passes a matching semantic-unit response", () => {
    expect(evaluateConformanceCase(baseCase, response(), "tenant")).toMatchObject({
      status: "pass",
      failures: [],
    });
  });

  it("fails closed on missing or mismatched unit evidence", () => {
    const missingUnit = response({
      coverage: { status: "covered", facts: [] },
      results: [],
    });
    const result = evaluateConformanceCase(baseCase, missingUnit, "tenant");
    expect(result.status).toBe("fail");
    expect(result.failures.join(" ")).toContain("missing coverage fact for unit unit-1");
  });

  it("detects unexpected findings on a clean unit", () => {
    const dirty = response();
    dirty.results[0]?.findings.push({
      fingerprint: "ltf2_0123456789abcdef0123456789abcdef",
      rule: { id: "RULE" },
      message: "finding",
      offset: 0,
      length: 3,
      matchedText: "Das",
      replacements: [],
    });
    const result = evaluateConformanceCase(baseCase, dirty, "tenant");
    expect(result.status).toBe("fail");
    expect(result.failures.join(" ")).toContain("unexpected finding");
  });

  it("binds public-golden evidence to the current capability revision", () => {
    expect(publicGoldensEvidence(CAPABILITY_REVISION)).toBe("pass");
    expect(publicGoldensEvidence("other-revision")).toBe("not-run");
  });
});
