import { describe, expect, it, vi } from "vitest";
import {
  LanguageToolsApiError,
  LanguageToolsClient,
  checkRequestSchema,
  editorialPolicySchema,
  evaluationCreateRequestSchema,
  evaluationEvidenceSchema,
  cloudflareServiceTokenHeaders,
  type EvaluationEvidence,
} from "../src/index.js";

describe("checkRequestSchema", () => {
  it("accepts mixed-language segments with document language fallback", () => {
    const parsed = checkRequestSchema.parse({
      schema: "language-tools/check-request@1",
      tenantNamespace: "warpgogol",
      documentId: "doc-1",
      lang: "de",
      segments: [
        { segmentId: "a", text: "Das ist ein Test." },
        { segmentId: "b", text: "Тестовий текст.", lang: "uk", kind: "paragraph" },
      ],
    });

    expect(parsed.segments).toHaveLength(2);
  });

  it("fails closed when a segment has no effective language", () => {
    const result = checkRequestSchema.safeParse({
      schema: "language-tools/check-request@1",
      tenantNamespace: "warpgogol",
      documentId: "doc-1",
      segments: [{ segmentId: "a", text: "No language" }],
    });

    expect(result.success).toBe(false);
  });

  it("rejects duplicate segment ids in one document", () => {
    const result = checkRequestSchema.safeParse({
      schema: "language-tools/check-request@1",
      tenantNamespace: "warpgogol",
      documentId: "doc-1",
      lang: "de",
      segments: [
        { segmentId: "a", text: "Eins." },
        { segmentId: "a", text: "Zwei." },
      ],
    });

    expect(result.success).toBe(false);
  });

  it("rejects unknown request fields", () => {
    const result = checkRequestSchema.safeParse({
      schema: "language-tools/check-request@1",
      tenantNamespace: "warpgogol",
      documentId: "doc-1",
      lang: "de",
      unexpected: true,
      segments: [{ segmentId: "a", text: "Das ist ein Test." }],
    });

    expect(result.success).toBe(false);
  });
});

describe("evaluation contract", () => {
  const validCreate = () => ({
    schema: "language-tools/evaluation-create@1",
    tenantNamespace: "warpgogol",
    inputBundle: {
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
            segments: [{ segmentId: "s1", text: "Das ist ein Test." }],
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
            rule: "require-verified",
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
    },
  });

  it("accepts a minimal typed evaluation create request", () => {
    expect(evaluationCreateRequestSchema.parse(validCreate()).tenantNamespace).toBe("warpgogol");
  });

  const validEvidence = (): EvaluationEvidence => ({
    schema: "language-tools/evaluation-evidence@1",
    evaluationId: "eval_test",
    tenantNamespace: "warpgogol",
    detailLevel: "standard",
    inputDigests: {
      bundle: `sha256:${"0".repeat(64)}`,
      corpus: `sha256:${"1".repeat(64)}`,
      policy: `sha256:${"2".repeat(64)}`,
      baseline: `sha256:${"3".repeat(64)}`,
    },
    coverage: {
      status: "covered",
      facts: [
        {
          documentId: "doc-1",
          segmentId: "s1",
          lang: "de",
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
      capabilityRevision: "test",
      productRevision: "test",
      bundleRevision: "bundle-1",
      corpusSchema: "test/corpus@1",
      policySchema: "language-tools/editorial-policy@1",
      baselineSchema: "test/baseline@1",
      editorialRevision: "editorial-1",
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

  it("preserves document identity in evaluation coverage facts", () => {
    expect(evaluationEvidenceSchema.parse(validEvidence()).coverage.facts[0]).toMatchObject({
      documentId: "doc-1",
      segmentId: "s1",
    });
  });

  it("accepts honest enabled cache evidence with bounded diagnostic artifact ids", () => {
    const evidence = validEvidence();
    evidence.cache = {
      status: "enabled",
      hits: 129,
      misses: 1,
      writeFailures: 0,
      invalidArtifacts: 0,
      lookupFailures: 0,
      artifactDigest: `sha256:${"4".repeat(64)}`,
      artifactIds: Array.from({ length: 16 }, () => `sha256:${"5".repeat(64)}`),
      artifactIdsTruncated: true,
    };

    expect(evaluationEvidenceSchema.parse(evidence).cache).toMatchObject({
      status: "enabled",
      hits: 129,
      misses: 1,
      artifactIdsTruncated: true,
    });
  });

  it("rejects unbounded diagnostic cache artifact id lists", () => {
    const evidence = validEvidence();
    evidence.cache = {
      status: "enabled",
      hits: 0,
      misses: 1,
      artifactIds: Array.from({ length: 17 }, () => `sha256:${"5".repeat(64)}`),
    };

    expect(evaluationEvidenceSchema.safeParse(evidence).success).toBe(false);
  });

  it("fails closed when create and bundle tenant namespaces differ", () => {
    const request = validCreate();
    request.inputBundle.tenantNamespace = "other-tenant";
    expect(evaluationCreateRequestSchema.safeParse(request).success).toBe(false);
  });

  it("rejects contradictory disabled-rule scopes", () => {
    const policy = {
      schema: "language-tools/editorial-policy@1",
      allowTerms: [],
      disabledRules: [
        {
          ruleId: "RULE_A",
          reason: "test fixture",
          scope: { ruleId: "RULE_B" },
        },
      ],
      coverage: [],
    };

    expect(editorialPolicySchema.safeParse(policy).success).toBe(false);
  });
});

describe("Cloudflare service token helpers", () => {
  it("uses the exact Access header names", () => {
    expect(cloudflareServiceTokenHeaders({ clientId: "id", clientSecret: "secret" })).toEqual({
      "CF-Access-Client-Id": "id",
      "CF-Access-Client-Secret": "secret",
    });
  });
});

describe("LanguageToolsClient", () => {
  it("sends service-token authentication and decodes a typed response", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            schema: "language-tools/health@1",
            status: "ok",
            service: "language-tools",
            contractVersion: "v1",
            productRevision: "test",
            backend: {
              status: "ok",
              mode: "standby",
              capabilityRevision: "test-revision",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );

    const client = new LanguageToolsClient({
      baseUrl: "https://dev.language.warpgogol.com/",
      auth: { clientId: "id", clientSecret: "secret" },
      fetch: fetchMock as typeof fetch,
    });

    await expect(client.health()).resolves.toMatchObject({ status: "ok" });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const headers = new Headers(init.headers);
    expect(headers.get("CF-Access-Client-Id")).toBe("id");
    expect(headers.get("CF-Access-Client-Secret")).toBe("secret");
  });

  it("decodes typed API errors", async () => {
    const client = new LanguageToolsClient({
      baseUrl: "https://dev.language.warpgogol.com",
      fetch: (async () =>
        new Response(
          JSON.stringify({
            schema: "language-tools/error@1",
            error: {
              code: "unsupported_language",
              message: "No checker.",
              retryable: false,
              details: { lang: "uz" },
              traceId: "trace",
            },
          }),
          { status: 422, headers: { "content-type": "application/json" } },
        )) as typeof fetch,
    });

    const error = await client.capabilities().catch((value: unknown) => value);
    expect(error).toBeInstanceOf(LanguageToolsApiError);
    expect((error as LanguageToolsApiError).code).toBe("unsupported_language");
    expect((error as LanguageToolsApiError).status).toBe(422);
  });
});
