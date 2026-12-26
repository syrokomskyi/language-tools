import { describe, expect, it } from "vitest";
import {
  evaluationCreateRequestSchema,
  evaluationEvidenceSchema,
  computeCapabilityCompositionDigest,
  EVALUATION_LIMITS,
  type EvaluationCreateRequest,
  type InputBundle,
} from "@warpgogol/language-tools";
import {
  analyzeEvaluationBundle,
  buildEvaluationEvidence,
  parseEvaluationCreateRequest,
} from "../src/lib/evaluation-engine.js";

function futureIso(days = 30): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

function validBundle(overrides: Partial<InputBundle> = {}): InputBundle {
  return {
    schema: "language-tools/input-bundle@1",
    bundleRevision: "bundle-1",
    tenantNamespace: "warpgogol",
    createdAt: new Date().toISOString(),
    corpus: {
      schema: "test/corpus@1",
      documents: [
        {
          documentId: "doc-1",
          lang: "de",
          segments: [
            { segmentId: "de-1", text: "das ist ein Test." },
            { segmentId: "uz-1", text: "Bu test.", lang: "uz" },
          ],
        },
      ],
    },
    policy: {
      schema: "language-tools/editorial-policy@1",
      allowTerms: [],
      disabledRules: [],
      coverage: [
        {
          lang: "de",
          rule: "allow-uncovered",
          expiresAt: futureIso(),
          reason: "temporary platform-kernel verification",
        },
        {
          lang: "uz",
          rule: "allow-uncovered",
          expiresAt: futureIso(),
          reason: "Uzbek has no evidence-backed checker yet",
        },
      ],
    },
    baseline: {
      schema: "test/baseline@1",
      entries: [],
    },
    editorial: {
      revision: "editorial-1",
    },
    ...overrides,
  };
}

function validCreateRequest(bundle = validBundle()): EvaluationCreateRequest {
  return {
    schema: "language-tools/evaluation-create@1",
    tenantNamespace: bundle.tenantNamespace,
    detailLevel: "standard",
    inputBundle: bundle,
    client: {
      name: "contract-test",
      version: "0",
    },
  };
}

function mockContext(matchText = "das") {
  const upstreamCalls: Array<{ language: string; text: string }> = [];
  const ctx = {
    exports: {
      LanguageToolBackend: {
        getByName: () => ({
          proxyLanguageToolCheck: async (body: string) => {
            const params = new URLSearchParams(body);
            const text = params.get("text") ?? "";
            upstreamCalls.push({
              language: params.get("language") ?? "",
              text,
            });
            return {
              ok: true,
              status: 200,
              body: JSON.stringify({
                software: { version: "6.8" },
                matches: [
                  {
                    message: "This sentence does not start with an uppercase letter.",
                    shortMessage: "Capitalization",
                    offset: 0,
                    length: matchText.length,
                    replacements: [{ value: "Das" }],
                    rule: {
                      id: "UPPERCASE_SENTENCE_START",
                      category: { id: "CASING", name: "Capitalization" },
                    },
                    issueType: "grammar",
                  },
                ],
              }),
            };
          },
        }),
      },
    },
  } as unknown as ExecutionContext;
  return { ctx, upstreamCalls };
}

describe("parseEvaluationCreateRequest", () => {
  it("accepts a valid typed evaluation request", () => {
    const parsed = parseEvaluationCreateRequest(JSON.stringify(validCreateRequest()));
    expect(parsed.inputBundle?.corpus.documents).toHaveLength(1);
  });

  it("does not invent a maximum allow-uncovered horizon in the generic engine", () => {
    const bundle = validBundle();
    bundle.policy.coverage[0].expiresAt = futureIso(91);
    expect(() =>
      parseEvaluationCreateRequest(JSON.stringify(validCreateRequest(bundle))),
    ).not.toThrow();
  });

  it("accepts the raised full-corpus segment boundary", () => {
    const bundle = validBundle();
    bundle.corpus.documents = [
      {
        documentId: "doc-large",
        lang: "de",
        segments: Array.from({ length: EVALUATION_LIMITS.maxSegments }, (_, index) => ({
          segmentId: `s-${index}`,
          text: "Das.",
        })),
      },
    ];

    expect(() =>
      parseEvaluationCreateRequest(JSON.stringify(validCreateRequest(bundle))),
    ).not.toThrow();
  });

  it("fails closed above the raised full-corpus segment boundary", () => {
    const bundle = validBundle();
    bundle.corpus.documents = [
      {
        documentId: "doc-large",
        lang: "de",
        segments: Array.from({ length: EVALUATION_LIMITS.maxSegments + 1 }, (_, index) => ({
          segmentId: `s-${index}`,
          text: "Das.",
        })),
      },
    ];

    expect(() => parseEvaluationCreateRequest(JSON.stringify(validCreateRequest(bundle)))).toThrow(
      expect.objectContaining({ status: 413, code: "payload_too_large" }),
    );
  });

  it("fails closed above the document-count boundary", () => {
    const bundle = validBundle();
    bundle.corpus.documents = Array.from(
      { length: EVALUATION_LIMITS.maxDocuments + 1 },
      (_, index) => ({
        documentId: `doc-${index}`,
        lang: "de",
        segments: [{ segmentId: "s-0", text: "Das." }],
      }),
    );

    expect(() => parseEvaluationCreateRequest(JSON.stringify(validCreateRequest(bundle)))).toThrow(
      expect.objectContaining({ status: 413, code: "payload_too_large" }),
    );
  });

  it("rejects requests whose tenant namespace differs from the bundle namespace", () => {
    const request = validCreateRequest();
    const raw = JSON.parse(JSON.stringify(request));
    raw.inputBundle.tenantNamespace = "other-tenant";
    expect(evaluationCreateRequestSchema.safeParse(raw).success).toBe(false);
  });
});

describe("analyzeEvaluationBundle", () => {
  it("analyzes supported languages, keeps unsupported islands uncovered, and diffs an empty baseline", async () => {
    const { ctx, upstreamCalls } = mockContext();
    const evidence = await analyzeEvaluationBundle({
      evaluationId: "eval_test",
      tenantNamespace: "warpgogol",
      accessConsumerId: "service-token.access",
      detailLevel: "standard",
      inputDigest: `sha256:${"0".repeat(64)}`,
      bundle: validBundle(),
      productRevision: "test-revision",
      ctx,
    });

    expect(upstreamCalls).toEqual([{ language: "de-DE", text: "das ist ein Test." }]);
    expect(evidence.coverage.status).toBe("partially-covered");
    expect(evidence.coverage.facts).toEqual([
      expect.objectContaining({
        documentId: "doc-1",
        segmentId: "de-1",
        lang: "de",
        checked: true,
      }),
      expect.objectContaining({
        documentId: "doc-1",
        segmentId: "uz-1",
        lang: "uz",
        checked: false,
      }),
    ]);
    expect(evidence.coverage.violations).toEqual([]);
    expect(evidence.findings).toHaveLength(1);
    expect(evidence.findings[0].finding.rule.id).toBe("UPPERCASE_SENTENCE_START");
    expect(evidence.baselineDiff.counts.newFindings).toBe(1);
    expect(evidence.provenance.capabilityCompositionDigest).toBe(
      await computeCapabilityCompositionDigest(),
    );
    expect(evaluationEvidenceSchema.safeParse(evidence).success).toBe(true);
    expect(evidence.verdict.status).toBe("fail-closed");
  });

  it("suppresses exact allowTerms before baseline diffing", async () => {
    const { ctx } = mockContext();
    const bundle = validBundle();
    bundle.policy.allowTerms.push({
      term: "das",
      reason: "test fixture term",
    });
    const evidence = await analyzeEvaluationBundle({
      evaluationId: "eval_test",
      tenantNamespace: "warpgogol",
      accessConsumerId: "service-token.access",
      detailLevel: "standard",
      inputDigest: `sha256:${"0".repeat(64)}`,
      bundle,
      productRevision: "test-revision",
      ctx,
    });

    expect(evidence.findings).toEqual([]);
    expect(evidence.baselineDiff.counts.suppressedFindings).toBe(1);
    expect(evidence.baselineDiff.counts.newFindings).toBe(0);
    expect(evidence.verdict.status).toBe("pass");
  });

  it("marks a missing coverage policy as a violation without analyzing unsupported text", async () => {
    const { ctx } = mockContext();
    const bundle = validBundle();
    bundle.policy.coverage = bundle.policy.coverage.filter((rule) => rule.lang !== "uz");
    const evidence = await analyzeEvaluationBundle({
      evaluationId: "eval_test",
      tenantNamespace: "warpgogol",
      accessConsumerId: "service-token.access",
      detailLevel: "standard",
      inputDigest: `sha256:${"0".repeat(64)}`,
      bundle,
      productRevision: "test-revision",
      ctx,
    });

    expect(evidence.coverage.violations).toHaveLength(1);
    expect(evidence.coverage.violations[0]).toMatchObject({
      lang: "uz",
      coverageRule: "missing-policy",
      checked: false,
    });
    expect(evidence.verdict.status).toBe("fail-closed");
  });
});

describe("buildEvaluationEvidence", () => {
  it("fails closed with a typed error when finding volume exceeds the evidence limit", async () => {
    const digest = `sha256:${"0".repeat(64)}`;
    const bundle = validBundle();
    const control: Parameters<typeof buildEvaluationEvidence>[0]["control"] = {
      schema: "language-tools/evaluation-input-control@1",
      bundleRevision: bundle.bundleRevision,
      tenantNamespace: bundle.tenantNamespace,
      createdAt: bundle.createdAt,
      corpusSchema: bundle.corpus.schema,
      policy: bundle.policy,
      baseline: bundle.baseline,
      editorial: bundle.editorial,
      inputDigests: {
        bundle: digest,
        corpus: digest,
        policy: digest,
        baseline: digest,
      },
      counts: {
        documents: 1,
        segments: 1,
        chars: 1,
      },
      chunks: [
        {
          index: 0,
          artifactKey: "test-input",
          resultArtifactKey: "test-result",
          digest,
          documentCount: 1,
          segmentCount: 1,
          charCount: 1,
        },
      ],
    };
    const finding = {
      documentId: "doc-1",
      segmentId: "de-1",
      lang: "de",
      finding: {
        fingerprint: "f",
        rule: { id: "TEST_RULE" },
        message: "test",
        offset: 0,
        length: 1,
        matchedText: "d",
        replacements: [],
      },
    };
    const chunkResult: Parameters<typeof buildEvaluationEvidence>[0]["chunkResults"][number] = {
      schema: "language-tools/evaluation-chunk-result@1",
      chunkIndex: 0,
      coverageFacts: [],
      coverageViolations: [],
      findings: Array.from({ length: EVALUATION_LIMITS.maxFindings + 1 }, () => finding),
      suppressedFindings: 0,
      cache: {
        status: "disabled",
        hits: 0,
        misses: 0,
        writeFailures: 0,
        invalidArtifacts: 0,
        lookupFailures: 0,
        artifactIds: [],
      },
    };

    await expect(
      buildEvaluationEvidence({
        evaluationId: "eval_test",
        tenantNamespace: "warpgogol",
        detailLevel: "minimal",
        inputDigest: digest,
        control,
        chunkResults: [chunkResult],
        productRevision: "test-revision",
      }),
    ).rejects.toMatchObject({
      status: 413,
      code: "payload_too_large",
    });
  });

  it("fails closed with typed metadata when serialized evidence exceeds the byte limit", async () => {
    const digest = `sha256:${"0".repeat(64)}`;
    const bundle = validBundle();
    const control: Parameters<typeof buildEvaluationEvidence>[0]["control"] = {
      schema: "language-tools/evaluation-input-control@1",
      bundleRevision: bundle.bundleRevision,
      tenantNamespace: bundle.tenantNamespace,
      createdAt: bundle.createdAt,
      corpusSchema: bundle.corpus.schema,
      policy: bundle.policy,
      baseline: bundle.baseline,
      editorial: bundle.editorial,
      inputDigests: {
        bundle: digest,
        corpus: digest,
        policy: digest,
        baseline: digest,
      },
      counts: {
        documents: 1,
        segments: 1,
        chars: 1,
      },
      chunks: [
        {
          index: 0,
          artifactKey: "test-input",
          resultArtifactKey: "test-result",
          digest,
          documentCount: 1,
          segmentCount: 1,
          charCount: 1,
        },
      ],
    };
    const chunkResult: Parameters<typeof buildEvaluationEvidence>[0]["chunkResults"][number] = {
      schema: "language-tools/evaluation-chunk-result@1",
      chunkIndex: 0,
      coverageFacts: [],
      coverageViolations: [],
      findings: [
        {
          documentId: "doc-1",
          segmentId: "de-1",
          lang: "de",
          finding: {
            fingerprint: "f",
            rule: { id: "LARGE_MESSAGE_FIXTURE" },
            message: "m".repeat(8_400_000),
            offset: 0,
            length: 1,
            matchedText: "d",
            replacements: [],
          },
        },
      ],
      suppressedFindings: 0,
      cache: {
        status: "disabled",
        hits: 0,
        misses: 0,
        writeFailures: 0,
        invalidArtifacts: 0,
        lookupFailures: 0,
        artifactIds: [],
      },
    };

    await expect(
      buildEvaluationEvidence({
        evaluationId: "eval_test",
        tenantNamespace: "warpgogol",
        detailLevel: "minimal",
        inputDigest: digest,
        control,
        chunkResults: [chunkResult],
        productRevision: "test-revision",
      }),
    ).rejects.toMatchObject({
      status: 413,
      code: "payload_too_large",
      retryable: false,
      details: {
        limit: "maxEvaluationEvidenceBytes",
        max: 8_388_608,
        policyRevision: "production-control-policy-1",
      },
    });
  });
});
