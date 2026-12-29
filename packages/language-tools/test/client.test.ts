import { describe, expect, it, vi } from "vitest";
import {
  LanguageToolsClient,
  cloudflareServiceTokenHeaders,
  computeExcludedUnitsAccounting,
  inputBundleSchema,
} from "../src/index.js";
import { LanguageToolsApiError } from "../src/errors.js";

const digest = `sha256:${"0".repeat(64)}`;

async function validInputBundle() {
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
  const bundle = {
    schema: "language-tools/input-bundle@2" as const,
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
          units: [
            {
              unitId: "unit-1",
              text: "Das ist ein Test.",
              unitKind: "paragraph",
              analysisProfile: "prose",
            },
          ],
          excludedUnits,
        },
      ],
    },
    policy: {
      schema: "language-tools/editorial-policy@2" as const,
      allowTerms: [],
      disabledRules: [],
      coverage: [],
    },
    baseline: {
      schema: "language-tools/evaluation-baseline@2" as const,
      entries: [],
    },
    editorial: { revision: "editorial-v1" },
  };
  // The fixture must satisfy the public contract it exercises: the transport
  // oracle is meaningless if the bundle it uploads is itself invalid @2 input.
  return inputBundleSchema.parse(bundle);
}

describe("cloudflareServiceTokenHeaders", () => {
  it("emits the exact Cloudflare Access service-token header names", () => {
    expect(cloudflareServiceTokenHeaders({ clientId: "id", clientSecret: "secret" })).toEqual({
      "CF-Access-Client-Id": "id",
      "CF-Access-Client-Secret": "secret",
    });
  });
});

describe("LanguageToolsClient", () => {
  it("sends service-token authentication and decodes a typed health response", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            schema: "language-tools/health@1",
            status: "ok",
            service: "language-tools",
            contractVersion: "v2",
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
      schema: "language-tools/evaluation-input-artifact-created@2",
      artifactId: "inb_9c4b1b58-a8a6-45d6-92a4-9f2641c8aa0e",
      tenantNamespace: "tenant",
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      inputBundleRef: {
        artifactId: "inb_9c4b1b58-a8a6-45d6-92a4-9f2641c8aa0e",
        bundleDigest: digest,
      },
      inputDigests: {
        bundle: digest,
        corpus: digest,
        policy: digest,
        baseline: digest,
      },
      counts: {
        documents: 1,
        evaluatedUnits: 1,
        excludedUnits: 1,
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

    const inputBundle = await validInputBundle();
    await expect(
      client.createEvaluationInputArtifact({
        schema: "language-tools/evaluation-input-artifact-create@2",
        tenantNamespace: "tenant",
        inputBundle,
      }),
    ).resolves.toMatchObject({ artifactId: artifactResponse.artifactId });
    expect(urls).toEqual(["https://dev.language.warpgogol.com/v1/evaluation-input-artifacts"]);
    expect(JSON.parse(bodies[0])).toMatchObject({
      schema: "language-tools/evaluation-input-artifact-create@2",
      tenantNamespace: "tenant",
      inputBundle: { schema: "language-tools/input-bundle@2" },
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
              code: "invalid-input",
              message: "bundle validation failed",
              retryable: false,
              details: { field: "corpus" },
              traceId: "trace-1",
            },
          }),
          { status: 422, headers: { "content-type": "application/json" } },
        )) as typeof fetch,
    });

    const failure = await client.health().then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(LanguageToolsApiError);
    const apiError = failure as LanguageToolsApiError;
    expect(apiError.status).toBe(422);
    expect(apiError.code).toBe("invalid-input");
    expect(apiError.retryable).toBe(false);
    expect(apiError.traceId).toBe("trace-1");
  });
});
