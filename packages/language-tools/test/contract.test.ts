import { describe, expect, it, vi } from "vitest";
import {
  LanguageToolsApiError,
  LanguageToolsClient,
  checkRequestSchema,
  cloudflareServiceTokenHeaders,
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
