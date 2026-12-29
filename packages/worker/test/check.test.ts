import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { checkResponseSchema, type CheckRequest } from "@warpgogol/language-tools";
import { executeCheck, parseCheckRequest } from "../src/lib/check.js";
import {
  applyEvaluationMigrationFixture,
  memoryD1,
  type SqliteMigrationDatabase,
} from "./evaluation-migration-utils.js";

function unit(
  unitId: string,
  text: string,
  lang?: string,
): CheckRequest["units"][number] {
  return {
    unitId,
    text,
    unitKind: "paragraph",
    analysisProfile: "prose",
    ...(lang ? { lang } : {}),
  };
}

function validRequest(): CheckRequest {
  return {
    schema: "language-tools/check-request@2",
    tenantNamespace: "warpgogol",
    documentId: "doc-1",
    unitRegistryRevision: "registry-test-1",
    lang: "de",
    detailLevel: "diagnostic",
    units: [
      unit("de-1", "Das ist ein Test."),
      unit("uk-1", "Це тест.", "uk"),
      unit("uz-1", "Bu test.", "uz"),
    ],
  };
}

describe("parseCheckRequest", () => {
  it("accepts a valid typed request", () => {
    const parsed = parseCheckRequest(JSON.stringify(validRequest()));
    expect(parsed.documentId).toBe("doc-1");
  });

  it("rejects a retired positional request closed at the boundary", () => {
    expect(() =>
      parseCheckRequest(
        JSON.stringify({
          schema: "language-tools/check-request@1",
          tenantNamespace: "warpgogol",
          documentId: "doc-1",
          lang: "de",
          segments: [{ segmentId: "s1", text: "Das ist ein Test." }],
        }),
      ),
    ).toThrowError(expect.objectContaining({ status: 400, code: "invalid_request" }));
  });

  it("returns a typed unit-count limit error", () => {
    const request = {
      ...validRequest(),
      units: Array.from({ length: 65 }, (_, index) => unit(`u${index}`, "Text")),
    };

    expect(() => parseCheckRequest(JSON.stringify(request))).toThrowError(
      expect.objectContaining({ status: 413, code: "unit_limit_exceeded" }),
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
  it("keeps mixed-language analysis unit-atomic and reports unsupported coverage", async () => {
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
    expect(response.results.map((result) => result.unitId)).toEqual(["de-1", "uk-1"]);
    expect(response.results[0].cache.status).toBe("disabled");
    expect(response.results[0].diagnostics?.backend?.instance).toBe("instance-0");
  });

  it("fails closed with typed metadata when the shaped response exceeds the byte limit", async () => {
    const ctx = {
      exports: {
        LanguageToolBackend: {
          getByName: () => ({
            proxyLanguageToolCheck: async () => ({
              ok: true,
              status: 200,
              body: JSON.stringify({
                software: { version: "6.8" },
                matches: [
                  {
                    message: "m".repeat(1_100_000),
                    offset: 0,
                    length: 1,
                    replacements: [],
                    rule: { id: "LARGE_MESSAGE_FIXTURE" },
                  },
                ],
              }),
            }),
          }),
        },
      },
    } as unknown as ExecutionContext;

    await expect(
      executeCheck({
        request: {
          ...validRequest(),
          units: [unit("de-1", "x")],
        },
        accessConsumerId: "service-token.access",
        ctx,
      }),
    ).rejects.toMatchObject({
      status: 413,
      code: "payload_too_large",
      retryable: false,
      details: {
        limit: "maxCheckResponseBytes",
        max: 1_048_576,
        policyRevision: "production-control-policy-1",
      },
    });
  });

  it("uses the tenant-scoped semantic-unit cache when worker bindings are available", async () => {
    const objects = new Map<string, string>();
    const db = new DatabaseSync(":memory:") as unknown as SqliteMigrationDatabase;
    applyEvaluationMigrationFixture(db);
    const env = {
      EVALUATION_DB: memoryD1(db),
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
      units: [unit("de-1", "Das ist ein Test.")],
    };

    const first = await executeCheck({
      request,
      accessConsumerId: "service-token.access",
      ctx,
      env,
    });
    const second = await executeCheck({
      request: { ...request, units: [unit("de-2", "Das ist ein Test.")] },
      accessConsumerId: "service-token.access",
      ctx,
      env,
    });

    expect(upstreamCalls).toHaveLength(1);
    expect(first.results[0].cache.status).toBe("miss");
    expect(second.results[0].cache.status).toBe("hit");
    expect(second.results[0].cache.artifactId).toBe(first.results[0].cache.artifactId);
    for (const key of objects.keys()) {
      expect(key).toContain("/units/");
      expect(key).not.toContain("warpgogol");
      expect(key).not.toContain("Das ist ein Test");
    }

    const meteringRows = db
      .prepare(
        `SELECT status, cache_hit_count, cache_miss_count, backend_request_count
           FROM interactive_check_metering
          ORDER BY created_at, check_id`,
      )
      .all() as Array<Record<string, unknown>>;
    expect(meteringRows).toHaveLength(2);
    expect(meteringRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "succeeded",
          cache_hit_count: 0,
          cache_miss_count: 1,
          backend_request_count: 1,
        }),
        expect.objectContaining({
          status: "succeeded",
          cache_hit_count: 1,
          cache_miss_count: 0,
          backend_request_count: 0,
        }),
      ]),
    );
  });

  it("meters unsupported-only success without backend or cache cost", async () => {
    const db = new DatabaseSync(":memory:") as unknown as SqliteMigrationDatabase;
    applyEvaluationMigrationFixture(db);
    const env = {
      EVALUATION_DB: memoryD1(db),
      EVALUATION_ARTIFACTS: {
        async get() {
          return null;
        },
        async put() {
          throw new Error("unsupported-only checks must not write cache artifacts");
        },
      },
      LANGUAGE_TOOLS_CACHE_KEY: "v1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    } as unknown as Env;
    const ctx = {
      exports: {
        LanguageToolBackend: {
          getByName: () => ({
            proxyLanguageToolCheck: async () => {
              throw new Error("unsupported-only checks must not call the backend");
            },
          }),
        },
      },
    } as unknown as ExecutionContext;
    const request = {
      ...validRequest(),
      units: [unit("uz-1", "Bu test.", "uz")],
    };

    const response = await executeCheck({
      request,
      accessConsumerId: "service-token.access",
      ctx,
      env,
    });

    expect(response.coverage.status).toBe("uncovered");
    expect(response.results).toHaveLength(0);
    const rows = db
      .prepare(
        `SELECT status, checked_unit_count, checked_char_count, backend_request_count,
                backend_char_count, cache_hit_count, cache_miss_count, cache_disabled_count
           FROM interactive_check_metering`,
      )
      .all() as Array<Record<string, unknown>>;
    expect(rows).toEqual([
      expect.objectContaining({
        status: "succeeded",
        checked_unit_count: 0,
        checked_char_count: 0,
        backend_request_count: 0,
        backend_char_count: 0,
        cache_hit_count: 0,
        cache_miss_count: 0,
        cache_disabled_count: 0,
      }),
    ]);
  });

  it("marks the metering row failed when backend analysis fails", async () => {
    const db = new DatabaseSync(":memory:") as unknown as SqliteMigrationDatabase;
    applyEvaluationMigrationFixture(db);
    const env = {
      EVALUATION_DB: memoryD1(db),
      EVALUATION_ARTIFACTS: {
        async get() {
          return null;
        },
        async put() {
          throw new Error("failed backend analysis must not write cache artifacts");
        },
      },
      LANGUAGE_TOOLS_CACHE_KEY: "v1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    } as unknown as Env;
    const ctx = {
      exports: {
        LanguageToolBackend: {
          getByName: () => ({
            proxyLanguageToolCheck: async () => ({
              ok: false,
              status: 503,
              body: "backend failed",
            }),
          }),
        },
      },
    } as unknown as ExecutionContext;
    const request = {
      ...validRequest(),
      units: [unit("de-1", "Das ist ein Test.")],
    };

    await expect(
      executeCheck({
        request,
        accessConsumerId: "service-token.access",
        ctx,
        env,
      }),
    ).rejects.toMatchObject({
      status: 503,
      code: "backend_unavailable",
    });

    const rows = db
      .prepare(
        `SELECT status, error_code, unit_count, checked_unit_count, response_bytes,
                backend_request_count
           FROM interactive_check_metering`,
      )
      .all() as Array<Record<string, unknown>>;
    expect(rows).toEqual([
      expect.objectContaining({
        status: "failed",
        error_code: "backend_unavailable",
        unit_count: 1,
        checked_unit_count: 1,
        response_bytes: null,
        backend_request_count: null,
      }),
    ]);
  });

  it("fails closed without backend analysis when interactive metering is unavailable", async () => {
    let upstreamCalls = 0;
    const ctx = {
      exports: {
        LanguageToolBackend: {
          getByName: () => ({
            proxyLanguageToolCheck: async () => {
              upstreamCalls += 1;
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
    const env = {
      EVALUATION_DB: {
        prepare() {
          throw new Error("metering store unavailable");
        },
      },
    } as unknown as Env;

    await expect(
      executeCheck({
        request: validRequest(),
        accessConsumerId: "service-token.access",
        ctx,
        env,
      }),
    ).rejects.toMatchObject({
      status: 503,
      code: "metering_unavailable",
      retryable: true,
    });
    expect(upstreamCalls).toBe(0);
  });
});
