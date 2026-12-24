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
            fetch: async (_url: string, init?: RequestInit) => {
              const params = new URLSearchParams(String(init?.body ?? ""));
              upstreamCalls.push({
                language: params.get("language") ?? "",
                text: params.get("text") ?? "",
              });
              return new Response(
                JSON.stringify({
                  software: { version: "6.8" },
                  matches: [],
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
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
});
