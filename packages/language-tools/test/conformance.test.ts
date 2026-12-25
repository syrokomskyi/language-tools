import { describe, expect, it } from "vitest";
import {
  CAPABILITY_REVISION,
  conformanceCorpusSchema,
  evaluateConformanceCase,
  publicGoldensEvidence,
  type CheckResponse,
  type ConformanceCase,
} from "../src/index.js";

const tenant = "language-tools-conformance-test";

function response(overrides = {}): CheckResponse {
  return {
    schema: "language-tools/check-response@1",
    tenantNamespace: tenant,
    documentId: "document-1",
    detailLevel: "diagnostic",
    coverage: {
      status: "covered",
      facts: [
        {
          segmentId: "segment-1",
          lang: "de",
          status: "supported",
          checked: true,
        },
      ],
    },
    results: [
      {
        segmentId: "segment-1",
        lang: "de",
        capabilityRevision: CAPABILITY_REVISION,
        cache: { status: "miss" },
        findings: [],
      },
    ],
    ...overrides,
  };
}

function finding(overrides = {}) {
  return {
    fingerprint: "ltf_test",
    rule: { id: "TEST_RULE" },
    message: "Test finding",
    offset: 4,
    length: 5,
    matchedText: "wrong",
    replacements: ["right"],
    ...overrides,
  };
}

function testCase(overrides = {}): ConformanceCase {
  return {
    id: "case-1",
    lang: "de",
    dimension: "grammar",
    provenance: { kind: "synthetic", note: "test" },
    documentId: "document-1",
    segmentId: "segment-1",
    text: "This is wrong text.",
    expect: {
      coverageStatus: "covered",
      capabilityStatus: "supported",
      checked: true,
      findings: [],
    },
    ...overrides,
  };
}

describe("public golden conformance contract", () => {
  it("parses a minimal valid corpus", () => {
    const corpus = conformanceCorpusSchema.parse({
      schema: "language-tools/conformance-fixture@1",
      revision: "public-goldens-v1",
      capabilityRevision: CAPABILITY_REVISION,
      provenance: { kind: "synthetic", note: "test corpus" },
      cases: [testCase()],
    });
    expect(corpus.cases).toHaveLength(1);
  });

  it("passes when coverage and expected findings match", () => {
    const result = evaluateConformanceCase(
      testCase({
        expect: {
          coverageStatus: "covered",
          capabilityStatus: "supported",
          checked: true,
          findings: [{ ruleId: "TEST_RULE", offset: 4, length: 5, matchedText: "wrong" }],
        },
      }),
      response({
        results: [
          {
            segmentId: "segment-1",
            lang: "de",
            capabilityRevision: CAPABILITY_REVISION,
            cache: { status: "miss" },
            findings: [finding()],
          },
        ],
      }),
      tenant,
    );
    expect(result.status).toBe("pass");
    expect(result.failures).toEqual([]);
  });

  it("fails on missing expected finding", () => {
    const result = evaluateConformanceCase(
      testCase({
        expect: {
          coverageStatus: "covered",
          capabilityStatus: "supported",
          checked: true,
          findings: [{ ruleId: "TEST_RULE", offset: 4, length: 5, matchedText: "wrong" }],
        },
      }),
      response(),
      tenant,
    );
    expect(result.status).toBe("fail");
    expect(result.failures).toContain("missing expected finding TEST_RULE at offset 4 length 5");
  });

  it("fails a clean case when unexpected findings appear", () => {
    const result = evaluateConformanceCase(
      testCase(),
      response({
        results: [
          {
            segmentId: "segment-1",
            lang: "de",
            capabilityRevision: CAPABILITY_REVISION,
            cache: { status: "miss" },
            findings: [finding()],
          },
        ],
      }),
      tenant,
    );
    expect(result.status).toBe("fail");
    expect(result.failures).toContain(
      "expected clean segment but received 1 finding(s): TEST_RULE",
    );
    expect(result.failures).toContain("unexpected finding(s): TEST_RULE");
  });

  it("fails when tenant or document identity drifts", () => {
    const result = evaluateConformanceCase(
      testCase(),
      response({
        tenantNamespace: "other-tenant",
        documentId: "other-document",
      }),
      tenant,
    );
    expect(result.status).toBe("fail");
    expect(result.failures).toContain(
      "tenant namespace mismatch: expected language-tools-conformance-test, got other-tenant",
    );
    expect(result.failures).toContain(
      "document id mismatch: expected document-1, got other-document",
    );
  });

  it("claims public golden evidence only for the pinned capability revision", () => {
    expect(publicGoldensEvidence(CAPABILITY_REVISION)).toBe("pass");
    expect(publicGoldensEvidence("other-revision")).toBe("not-run");
  });
});
