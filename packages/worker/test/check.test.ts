import { describe, expect, it } from "vitest";
import { checkResponseSchema, type CheckRequest } from "@warpgogol/language-tools";
import { executeCheck, parseCheckRequest } from "../src/lib/check.js";

function validRequest(): CheckRequest {
  return {
    schema: "language-tools/check-request@1",
    tenantNamespace: "warpgogol",
    documentId: "doc-1",
    lang: "de",
    detailLevel: "diagnostic",
    segments: [
      { segmentId: "de-1", text: "Das ist ein Test." },
      { segmentId: "uk-1", text: "Це тест.", lang: "uk" },
      { segmentId: "uz-1", text: "Bu test.", lang: "uz" },
    ],
  };
}

describe("parseCheckRequest", () => {
  it("accepts a valid typed request", () => {
    const parsed = parseCheckRequest(JSON.stringify(validRequest()));
    expect(parsed.documentId).toBe("doc-1");
  });

  it("returns a typed segment-count limit error", () => {
    const request = {
      ...validRequest(),
      segments: Array.from({ length: 65 }, (_, index) => ({
        segmentId: `s${index}`,
        text: "Text",
      })),
    };

    expect(() => parseCheckRequest(JSON.stringify(request))).toThrowError(
      expect.objectContaining({ status: 413, code: "segment_limit_exceeded" }),
    );
  });

  it("does not expose input text in validation errors", () => {
    const request = validRequest();
    const body = JSON.stringify({ ...request, tenantNamespace: 42 });
    try {
      parseCheckRequest(body);
      expect.unreachable();
    } catch (error) {
      expect(JSON.stringify(error)).not.toContain("Das ist ein Test");
    }
  });
});

describe("executeCheck", () => {
  it("keeps mixed-language analysis segment-atomic and reports unsupported coverage", async () => {
    const upstreamCalls: Array<{ language: string; text: string }> = [];
    const ctx = {
      exports: {
        LanguageToolBackend: {
          getByName: () => ({
            proxyLanguageToolCheck: async (body: string) => {
              const params = new URLSearchParams(body);
              upstreamCalls.push({
                language: params.get("language") ?? "",
                text: params.get("text") ?? "",
              });
              return {
                ok: true,
                status: 200,
                body: JSON.stringify({
                  software: { version: "6.8" },
                  matches: [],
                }),
              };
            },
          }),
        },
      },
    } as unknown as ExecutionContext;

    const response = await executeCheck({
      request: validRequest(),
      accessConsumerId: "service-token.access",
      ctx,
    });

    expect(upstreamCalls).toEqual([
      { language: "de-DE", text: "Das ist ein Test." },
      { language: "uk-UA", text: "Це тест." },
    ]);
    expect(() => checkResponseSchema.parse(response)).not.toThrow();
    expect(response.coverage.status).toBe("partially-covered");
    expect(response.coverage.facts.find((fact) => fact.lang === "uz")).toMatchObject({
      checked: false,
      status: "unsupported",
    });
    expect(response.results).toHaveLength(2);
    expect(response.results.map((result) => result.segmentId)).toEqual(["de-1", "uk-1"]);
    expect(response.results[0].cache.status).toBe("disabled");
    expect(response.results[0].diagnostics?.backend?.instance).toBe("instance-0");
  });

  it("uses the tenant-scoped cache when worker bindings are available", async () => {
    const objects = new Map<string, string>();
    const env = {
      EVALUATION_ARTIFACTS: {
        async get(key: string) {
          const text = objects.get(key);
          return text === undefined ? null : { json: async () => JSON.parse(text) };
        },
        async put(
          key: string,
          value: Uint8Array,
          options?: { onlyIf?: { etagDoesNotMatch?: string } },
        ) {
          if (options?.onlyIf?.etagDoesNotMatch === "*" && objects.has(key)) {
            return null;
          }
          objects.set(key, new TextDecoder().decode(value));
          return { key };
        },
      },
      LANGUAGE_TOOLS_CACHE_KEY: "v1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    } as unknown as Env;
    const upstreamCalls: string[] = [];
    const ctx = {
      exports: {
        LanguageToolBackend: {
          getByName: () => ({
            proxyLanguageToolCheck: async (body: string) => {
              upstreamCalls.push(body);
              return {
                ok: true,
                status: 200,
                body: JSON.stringify({ software: { version: "6.8" }, matches: [] }),
              };
            },
          }),
        },
      },
    } as unknown as ExecutionContext;
    const request = {
      ...validRequest(),
      segments: [{ segmentId: "de-1", text: "Das ist ein Test." }],
    };

    const first = await executeCheck({
      request,
      accessConsumerId: "service-token.access",
      ctx,
      env,
    });
    const second = await executeCheck({
      request: { ...request, segments: [{ segmentId: "de-2", text: "Das ist ein Test." }] },
      accessConsumerId: "service-token.access",
      ctx,
      env,
    });

    expect(upstreamCalls).toHaveLength(1);
    expect(first.results[0].cache.status).toBe("miss");
    expect(second.results[0].cache.status).toBe("hit");
    expect(second.results[0].cache.artifactId).toBe(first.results[0].cache.artifactId);
    for (const key of objects.keys()) {
      expect(key).not.toContain("warpgogol");
      expect(key).not.toContain("Das ist ein Test");
    }
  });
});
