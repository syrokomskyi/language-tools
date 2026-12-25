import { describe, expect, it } from "vitest";
import { analyzeSegmentBatch, syncCachePolicyDigest } from "../src/lib/segment-analysis.js";

const cacheKey = "v1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

type StoredObject = {
  text: string;
};

function memoryArtifacts() {
  const objects = new Map<string, StoredObject>();
  const bucket = {
    async get(key: string) {
      const object = objects.get(key);
      if (!object) {
        return null;
      }
      return {
        json: async () => JSON.parse(object.text),
      };
    },
    async head(key: string) {
      return objects.has(key) ? { key } : null;
    },
    async put(
      key: string,
      value: Uint8Array,
      options?: { onlyIf?: { etagDoesNotMatch?: string } },
    ) {
      if (options?.onlyIf?.etagDoesNotMatch === "*" && objects.has(key)) {
        return null;
      }
      objects.set(key, { text: new TextDecoder().decode(value) });
      return { key };
    },
    async delete(key: string | string[]) {
      for (const entry of Array.isArray(key) ? key : [key]) {
        objects.delete(entry);
      }
    },
  };
  return { objects, bucket };
}

function mockContext() {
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
                matches: [
                  {
                    message: "This sentence does not start with an uppercase letter.",
                    offset: 0,
                    length: 3,
                    replacements: [{ value: "Das" }],
                    rule: {
                      id: "UPPERCASE_SENTENCE_START",
                      category: { id: "CASING", name: "Capitalization" },
                    },
                    issueType: "typographical",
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

function input(segmentId: string, text = "das ist ein Test.") {
  return {
    documentId: "doc-1",
    segment: { segmentId, text, kind: "text" },
    effectiveLang: "de",
    backendCode: "de-DE" as const,
  };
}

async function cacheEnv() {
  const { objects, bucket } = memoryArtifacts();
  const env = {
    EVALUATION_ARTIFACTS: bucket,
    LANGUAGE_TOOLS_CACHE_KEY: cacheKey,
  } as unknown as Env;
  return { env, objects, bucket, policyDigest: await syncCachePolicyDigest() };
}

describe("segment-atomic analysis cache", () => {
  it("deduplicates repeated cache keys inside one batch and reuses the immutable artifact in the next batch", async () => {
    const { env, objects, policyDigest } = await cacheEnv();
    const { ctx, upstreamCalls } = mockContext();
    const first = await analyzeSegmentBatch({
      items: [input("s1"), input("s2")],
      tenantScope: "service-token.access\u001fwarpgogol",
      ctx,
      concurrency: 2,
      env,
      cachePolicyDigest: policyDigest,
    });

    expect(upstreamCalls).toHaveLength(1);
    expect(first.map((entry) => entry.cache.status)).toEqual(["miss", "hit"]);
    expect(first[0].cache.artifactId).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(first[0].findings[0]).toMatchObject({
      matchedText: "das",
      replacements: ["Das"],
    });
    expect(objects.size).toBe(1);
    const [storedArtifact] = objects.values();
    const storedOuter = JSON.parse(storedArtifact.text) as Record<string, unknown>;
    expect(storedArtifact.text).not.toContain('"matchedText"');
    expect(storedArtifact.text).not.toContain('"replacements"');
    expect(storedOuter.analysis).toMatchObject({
      encryptedFindings: {
        schema: "language-tools/encrypted-payload@1",
      },
    });

    const second = await analyzeSegmentBatch({
      items: [input("s3")],
      tenantScope: "service-token.access\u001fwarpgogol",
      ctx,
      concurrency: 2,
      env,
      cachePolicyDigest: policyDigest,
    });

    expect(upstreamCalls).toHaveLength(1);
    expect(second[0].cache.status).toBe("hit");
    expect(second[0].cache.artifactId).toBe(first[0].cache.artifactId);
    expect(second[0].findings[0]).toMatchObject({
      matchedText: "das",
      replacements: ["Das"],
    });
  });

  it("partitions cache keys by tenant scope and policy digest without plaintext keys", async () => {
    const { env, objects, policyDigest } = await cacheEnv();
    const { ctx, upstreamCalls } = mockContext();
    await analyzeSegmentBatch({
      items: [input("s1")],
      tenantScope: "service-token.access\u001fwarpgogol",
      ctx,
      concurrency: 1,
      env,
      cachePolicyDigest: policyDigest,
    });
    await analyzeSegmentBatch({
      items: [input("s1")],
      tenantScope: "service-token.access\u001fdp7",
      ctx,
      concurrency: 1,
      env,
      cachePolicyDigest: policyDigest,
    });
    await analyzeSegmentBatch({
      items: [input("s1")],
      tenantScope: "service-token.access\u001fwarpgogol",
      ctx,
      concurrency: 1,
      env,
      cachePolicyDigest: "1".repeat(64),
    });

    expect(upstreamCalls).toHaveLength(3);
    expect(objects.size).toBe(3);
    for (const [key, object] of objects) {
      expect(key).not.toContain("warpgogol");
      expect(key).not.toContain("dp7");
      expect(key).not.toContain("das ist ein Test");
      expect(object.text).not.toContain("das ist ein Test");
    }
  });

  it("falls back to deterministic backend analysis when the cached artifact is invalid", async () => {
    const { env, objects, policyDigest } = await cacheEnv();
    const { ctx, upstreamCalls } = mockContext();
    await analyzeSegmentBatch({
      items: [input("s1")],
      tenantScope: "service-token.access\u001fwarpgogol",
      ctx,
      concurrency: 1,
      env,
      cachePolicyDigest: policyDigest,
    });
    const [key] = objects.keys();
    objects.set(key, { text: "{}" });

    const result = await analyzeSegmentBatch({
      items: [input("s2")],
      tenantScope: "service-token.access\u001fwarpgogol",
      ctx,
      concurrency: 1,
      env,
      cachePolicyDigest: policyDigest,
    });

    expect(upstreamCalls).toHaveLength(2);
    expect(result[0].cache.status).toBe("miss");
    expect(result[0].cache.invalidArtifact).toBe(true);
    expect(result[0].cache.writeFailed).toBe(true);
  });

  it("re-keys cache artifacts when cache key material rotates", async () => {
    const { env, objects, bucket, policyDigest } = await cacheEnv();
    const { ctx, upstreamCalls } = mockContext();
    await analyzeSegmentBatch({
      items: [input("s1")],
      tenantScope: "service-token.accesswarpgogol",
      ctx,
      concurrency: 1,
      env,
      cachePolicyDigest: policyDigest,
    });
    const rotatedEnv = {
      EVALUATION_ARTIFACTS: bucket,
      LANGUAGE_TOOLS_CACHE_KEY: "v1.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=",
    } as unknown as Env;

    await analyzeSegmentBatch({
      items: [input("s1")],
      tenantScope: "service-token.accesswarpgogol",
      ctx,
      concurrency: 1,
      env: rotatedEnv,
      cachePolicyDigest: policyDigest,
    });

    expect(upstreamCalls).toHaveLength(2);
    expect(objects.size).toBe(2);
    expect(new Set(objects.keys()).size).toBe(2);
  });

  it("rejects copied or tampered cache ciphertext instead of trusting artifact bytes", async () => {
    const { env, objects, policyDigest } = await cacheEnv();
    const { ctx, upstreamCalls } = mockContext();
    const textB = "das ist ein zweiter Test.";
    await analyzeSegmentBatch({
      items: [input("s1")],
      tenantScope: "service-token.accesswarpgogol",
      ctx,
      concurrency: 1,
      env,
      cachePolicyDigest: policyDigest,
    });
    await analyzeSegmentBatch({
      items: [input("s2", textB)],
      tenantScope: "service-token.accesswarpgogol",
      ctx,
      concurrency: 1,
      env,
      cachePolicyDigest: policyDigest,
    });
    expect(upstreamCalls).toHaveLength(2);
    const [keyA, keyB] = objects.keys();
    const objectA = objects.get(keyA);
    const objectB = objects.get(keyB);
    expect(objectA).toBeDefined();
    expect(objectB).toBeDefined();

    objects.set(keyB, { text: objectA!.text });
    const copied = await analyzeSegmentBatch({
      items: [input("s3", textB)],
      tenantScope: "service-token.accesswarpgogol",
      ctx,
      concurrency: 1,
      env,
      cachePolicyDigest: policyDigest,
    });
    expect(copied[0].cache.invalidArtifact).toBe(true);
    expect(upstreamCalls).toHaveLength(3);

    const tamperedOuter = JSON.parse(objectB!.text) as {
      analysis: { encryptedFindings: { ciphertext: string } };
    };
    const ciphertext = tamperedOuter.analysis.encryptedFindings.ciphertext;
    tamperedOuter.analysis.encryptedFindings.ciphertext = `${ciphertext.slice(0, -1)}${ciphertext.endsWith("A") ? "B" : "A"}`;
    objects.set(keyB, { text: JSON.stringify(tamperedOuter) });
    const tampered = await analyzeSegmentBatch({
      items: [input("s4", textB)],
      tenantScope: "service-token.accesswarpgogol",
      ctx,
      concurrency: 1,
      env,
      cachePolicyDigest: policyDigest,
    });
    expect(tampered[0].cache.invalidArtifact).toBe(true);
    expect(upstreamCalls).toHaveLength(4);
  });
});

describe("backend saturation admission", () => {
  function contextWithBackendResults(results: Array<Record<string, unknown>>) {
    let calls = 0;
    const ctx = {
      exports: {
        LanguageToolBackend: {
          getByName: () => ({
            proxyLanguageToolCheck: async () => {
              const result = results[Math.min(calls, results.length - 1)];
              calls += 1;
              return result;
            },
          }),
        },
      },
    } as unknown as ExecutionContext;
    return {
      ctx,
      calls: () => calls,
    };
  }

  function successfulBackendResult() {
    return {
      ok: true,
      status: 200,
      body: JSON.stringify({
        software: { version: "6.8" },
        matches: [],
      }),
    };
  }

  it("keeps synchronous analysis fail-fast when backend concurrency is saturated", async () => {
    const backend = contextWithBackendResults([
      { ok: false, code: "backend_concurrency_saturated" },
    ]);

    await expect(
      analyzeSegmentBatch({
        items: [input("s1")],
        tenantScope: "service-token.access\u001fwarpgogol",
        ctx: backend.ctx,
        concurrency: 1,
      }),
    ).rejects.toMatchObject({
      status: 429,
      code: "rate_limited",
      retryable: true,
      details: {
        backend: "languagetool",
        limit: "maxConcurrentBackendRequests",
        max: 4,
        saturationBehavior: "fail-fast",
      },
    });
    expect(backend.calls()).toBe(1);
  });

  it("retries transient backend saturation for evaluation analysis before surfacing typed exhaustion", async () => {
    const backend = contextWithBackendResults([
      { ok: false, code: "backend_concurrency_saturated" },
      successfulBackendResult(),
    ]);

    const result = await analyzeSegmentBatch({
      items: [input("s1")],
      tenantScope: "service-token.access\u001fwarpgogol",
      ctx: backend.ctx,
      concurrency: 1,
      backendSaturation: "retry",
    });

    expect(result[0].findings).toEqual([]);
    expect(backend.calls()).toBe(2);
  });
});
