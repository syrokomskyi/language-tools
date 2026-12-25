import { describe, expect, it, vi } from "vitest";
import {
  CAPABILITY_REVISION,
  LanguageToolsApiError,
  LanguageToolsClient,
  checkRequestSchema,
  editorialPolicySchema,
  evaluationCreateRequestSchema,
  evaluationEvidenceSchema,
  evaluationInputArtifactCreateRequestSchema,
  evaluationInputArtifactCreatedResponseSchema,
  cloudflareServiceTokenHeaders,
  type EvaluationEvidence,
} from "../src/index.js";

describe("capability revision", () => {
  it("keeps the cache capability revision stable for analysis-compatible cache access changes", () => {
    expect(CAPABILITY_REVISION).toBe(
      "languagetool-6.8+e807fcde.secoverlay-1.segment-atomic-1.cache-2",
    );
  });
});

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

  it("accepts a reference evaluation create request", () => {
    const request = validCreate();
    const inputBundle = request.inputBundle;
    delete (request as { inputBundle?: unknown }).inputBundle;
    Object.assign(request, {
      inputBundleRef: {
        artifactId: "inb_9c4b1b58-a8a6-45d6-92a4-9f2641c8aa0e",
        bundleDigest: `sha256:${"a".repeat(64)}`,
      },
    });

    const parsed = evaluationCreateRequestSchema.parse(request);
    expect(parsed.inputBundle).toBeUndefined();
    expect(parsed.inputBundleRef?.artifactId).toBe("inb_9c4b1b58-a8a6-45d6-92a4-9f2641c8aa0e");
    expect(inputBundle.schema).toBe("language-tools/input-bundle@1");
  });

  it("fails closed unless exactly one evaluation input transport is present", () => {
    const missing = validCreate();
    delete (missing as { inputBundle?: unknown }).inputBundle;
    expect(evaluationCreateRequestSchema.safeParse(missing).success).toBe(false);

    const both = validCreate();
    Object.assign(both, {
      inputBundleRef: {
        artifactId: "inb_9c4b1b58-a8a6-45d6-92a4-9f2641c8aa0e",
        bundleDigest: `sha256:${"a".repeat(64)}`,
      },
    });
    expect(evaluationCreateRequestSchema.safeParse(both).success).toBe(false);
  });

  it("accepts a typed evaluation input artifact upload request", () => {
    const artifactRequest = {
      schema: "language-tools/evaluation-input-artifact-create@1",
      tenantNamespace: "warpgogol",
      inputBundle: validCreate().inputBundle,
      client: {
        name: "contract-test",
        version: "0",
      },
      idempotencyKey: "artifact-upload-1",
    };

    expect(evaluationInputArtifactCreateRequestSchema.parse(artifactRequest)).toMatchObject({
      tenantNamespace: "warpgogol",
      idempotencyKey: "artifact-upload-1",
    });
  });

  it("rejects an artifact upload whose bundle tenant differs", () => {
    const artifactRequest = {
      schema: "language-tools/evaluation-input-artifact-create@1",
      tenantNamespace: "warpgogol",
      inputBundle: validCreate().inputBundle,
    };
    artifactRequest.inputBundle.tenantNamespace = "other-tenant";

    expect(evaluationInputArtifactCreateRequestSchema.safeParse(artifactRequest).success).toBe(
      false,
    );
  });

  it("accepts the typed input artifact creation response", () => {
    expect(
      evaluationInputArtifactCreatedResponseSchema.parse({
        schema: "language-tools/evaluation-input-artifact-created@1",
        artifactId: "inb_9c4b1b58-a8a6-45d6-92a4-9f2641c8aa0e",
        tenantNamespace: "warpgogol",
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        inputBundleRef: {
          artifactId: "inb_9c4b1b58-a8a6-45d6-92a4-9f2641c8aa0e",
          bundleDigest: `sha256:${"a".repeat(64)}`,
        },
        inputDigests: {
          bundle: `sha256:${"a".repeat(64)}`,
          corpus: `sha256:${"b".repeat(64)}`,
          policy: `sha256:${"c".repeat(64)}`,
          baseline: `sha256:${"d".repeat(64)}`,
        },
        counts: {
          documents: 1,
          segments: 1,
          chars: 17,
        },
        inputBytes: 512,
      }).inputBundleRef.bundleDigest,
    ).toBe(`sha256:${"a".repeat(64)}`);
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

  it("uploads an evaluation input artifact through the typed endpoint", async () => {
    const bodies: string[] = [];
    const urls: string[] = [];
    const artifactResponse = {
      schema: "language-tools/evaluation-input-artifact-created@1",
      artifactId: "inb_9c4b1b58-a8a6-45d6-92a4-9f2641c8aa0e",
      tenantNamespace: "warpgogol",
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      inputBundleRef: {
        artifactId: "inb_9c4b1b58-a8a6-45d6-92a4-9f2641c8aa0e",
        bundleDigest: `sha256:${"a".repeat(64)}`,
      },
      inputDigests: {
        bundle: `sha256:${"a".repeat(64)}`,
        corpus: `sha256:${"b".repeat(64)}`,
        policy: `sha256:${"c".repeat(64)}`,
        baseline: `sha256:${"d".repeat(64)}`,
      },
      counts: {
        documents: 1,
        segments: 1,
        chars: 17,
      },
      inputBytes: 512,
    };
    const client = new LanguageToolsClient({
      baseUrl: "https://dev.language.warpgogol.com",
      fetch: (async (url: string, init?: RequestInit) => {
        urls.push(url);
        bodies.push(String(init?.body));
        return new Response(JSON.stringify(artifactResponse), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    });

    const inputBundle = {
      schema: "language-tools/input-bundle@1" as const,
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
        schema: "language-tools/editorial-policy@1" as const,
        allowTerms: [],
        disabledRules: [],
        coverage: [{ lang: "de" as const, rule: "require-verified" as const }],
      },
      baseline: {
        schema: "test/baseline@1",
        entries: [],
      },
      editorial: {
        revision: "editorial-1",
      },
    };
    await expect(
      client.createEvaluationInputArtifact({
        schema: "language-tools/evaluation-input-artifact-create@1",
        tenantNamespace: "warpgogol",
        inputBundle,
      }),
    ).resolves.toMatchObject({ artifactId: artifactResponse.artifactId });
    expect(urls).toEqual(["https://dev.language.warpgogol.com/v1/evaluation-input-artifacts"]);
    expect(JSON.parse(bodies[0])).toMatchObject({
      schema: "language-tools/evaluation-input-artifact-create@1",
      tenantNamespace: "warpgogol",
    });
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
