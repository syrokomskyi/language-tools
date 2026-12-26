import { describe, expect, it } from "vitest";
import { CAPABILITY_REVISION } from "@warpgogol/language-tools";
import { analyzeSegmentBatch, syncCachePolicyDigest } from "../src/lib/segment-analysis.js";

const cacheKey = "v1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

type StoredObject = {
  text: string;
};

function memoryArtifacts() {
  const objects = new Map<string, StoredObject>();
  const operations: Array<{ type: "get" | "put"; key: string }> = [];
  const bucket = {
    async get(key: string) {
      operations.push({ type: "get", key });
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
      operations.push({ type: "put", key });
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
  return { objects, operations, bucket };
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
  const { objects, operations, bucket } = memoryArtifacts();
  const env = {
    EVALUATION_ARTIFACTS: bucket,
    LANGUAGE_TOOLS_CACHE_KEY: cacheKey,
  } as unknown as Env;
  return { env, objects, operations, bucket, policyDigest: await syncCachePolicyDigest() };
}

function cachePack(seed: string) {
  return {
    chunkSchema: "language-tools/evaluation-input-chunk@1",
    chunkDigest: seed.repeat(64),
  };
}

function segmentObjectOperations(operations: Array<{ type: "get" | "put"; key: string }>) {
  return operations.filter((entry) => entry.key.includes("/segments/"));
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
  it("serves an unchanged evaluation chunk from one immutable pack artifact", async () => {
    const { env, objects, operations, policyDigest } = await cacheEnv();
    const { ctx, upstreamCalls } = mockContext();
    const pack = cachePack("a");
    const items = [input("s1"), input("s2")];

    const first = await analyzeSegmentBatch({
      items,
      tenantScope: "service-token.access\u001fwarpgogol",
      ctx,
      concurrency: 2,
      env,
      cachePolicyDigest: policyDigest,
      cachePack: pack,
    });

    expect(upstreamCalls).toHaveLength(1);
    expect(first.map((entry) => entry.cache.status)).toEqual(["miss", "hit"]);
    expect([...objects.keys()].filter((key) => key.includes("/segments/"))).toHaveLength(1);
    expect([...objects.keys()].filter((key) => key.includes("/chunks/"))).toHaveLength(1);
    for (const [key, object] of objects) {
      expect(key).not.toContain("warpgogol");
      expect(key).not.toContain("das ist ein Test");
      expect(object.text).not.toContain("das ist ein Test");
      expect(object.text).not.toContain('\"matchedText\"');
    }

    operations.length = 0;
    const second = await analyzeSegmentBatch({
      items,
      tenantScope: "service-token.access\u001fwarpgogol",
      ctx,
      concurrency: 2,
      env,
      cachePolicyDigest: policyDigest,
      cachePack: pack,
    });

    expect(upstreamCalls).toHaveLength(1);
    expect(second.map((entry) => entry.cache.status)).toEqual(["hit", "hit"]);
    const packKey = [...objects.keys()].find((key) => key.includes("/chunks/"));
    expect(packKey).toBeDefined();
    const packDigest = /\/chunks\/([a-f0-9]{64})\.json$/.exec(packKey ?? "")?.[1];
    expect(packDigest).toBeDefined();
    expect(second[0].cache.artifactId).toBe(`sha256:${packDigest}`);
    expect(second[1].cache.artifactId).toBe(`sha256:${packDigest}`);
    const packArtifact = JSON.parse(objects.get(packKey!)!.text);
    expect(packArtifact.keyInputs).toMatchObject({
      capabilityRevision: CAPABILITY_REVISION,
      cacheArtifactSchema: "language-tools/chunk-analysis-cache@1",
      cachePayloadSchema: "language-tools/chunk-analysis-cache-findings@1",
    });
    expect(operations).toEqual([{ type: "get", key: packKey }]);
    expect(segmentObjectOperations(operations)).toEqual([]);
  });

  it("falls back to segment artifacts for changed chunks and packs the new shape", async () => {
    const { env, objects, operations, policyDigest } = await cacheEnv();
    const { ctx, upstreamCalls } = mockContext();
    const textA = "das ist ein Test.";
    const textB = "das ist ein zweiter Test.";

    await analyzeSegmentBatch({
      items: [input("s1", textA)],
      tenantScope: "service-token.access\u001fwarpgogol",
      ctx,
      concurrency: 2,
      env,
      cachePolicyDigest: policyDigest,
      cachePack: cachePack("b"),
    });
    expect(upstreamCalls.map((entry) => entry.text)).toEqual([textA]);

    await analyzeSegmentBatch({
      items: [input("s2", textA), input("s3", textB)],
      tenantScope: "service-token.access\u001fwarpgogol",
      ctx,
      concurrency: 2,
      env,
      cachePolicyDigest: policyDigest,
      cachePack: cachePack("c"),
    });
    expect(upstreamCalls.map((entry) => entry.text)).toEqual([textA, textB]);
    expect([...objects.keys()].filter((key) => key.includes("/segments/"))).toHaveLength(2);
    expect([...objects.keys()].filter((key) => key.includes("/chunks/"))).toHaveLength(2);

    operations.length = 0;
    const third = await analyzeSegmentBatch({
      items: [input("s4", textA), input("s5", textB)],
      tenantScope: "service-token.access\u001fwarpgogol",
      ctx,
      concurrency: 2,
      env,
      cachePolicyDigest: policyDigest,
      cachePack: cachePack("c"),
    });

    expect(upstreamCalls).toHaveLength(2);
    expect(third.map((entry) => entry.cache.status)).toEqual(["hit", "hit"]);
    expect(segmentObjectOperations(operations)).toEqual([]);
    expect(operations.filter((entry) => entry.type === "get")).toHaveLength(1);
    expect(operations.some((entry) => entry.key.includes("/chunks/"))).toBe(true);
  });

  it("does not trust or overwrite an invalid chunk pack artifact", async () => {
    const { env, objects, operations, policyDigest } = await cacheEnv();
    const { ctx, upstreamCalls } = mockContext();
    const pack = cachePack("d");
    const first = await analyzeSegmentBatch({
      items: [input("s1")],
      tenantScope: "service-token.access\u001fwarpgogol",
      ctx,
      concurrency: 1,
      env,
      cachePolicyDigest: policyDigest,
      cachePack: pack,
    });
    const packKey = [...objects.keys()].find((key) => key.includes("/chunks/"));
    expect(packKey).toBeDefined();
    objects.set(packKey!, { text: "{}" });

    operations.length = 0;
    const second = await analyzeSegmentBatch({
      items: [input("s2")],
      tenantScope: "service-token.access\u001fwarpgogol",
      ctx,
      concurrency: 1,
      env,
      cachePolicyDigest: policyDigest,
      cachePack: pack,
    });

    expect(upstreamCalls).toHaveLength(1);
    expect(second[0].cache.status).toBe("hit");
    expect(second[0].cache.artifactId).toBe(first[0].cache.artifactId);
    expect(segmentObjectOperations(operations).some((entry) => entry.type === "get")).toBe(true);
    expect(objects.get(packKey!)?.text).toBe("{}");
  });

  it("rejects ciphertext-tampered chunk packs without trusting or overwriting them", async () => {
    const { env, objects, operations, policyDigest } = await cacheEnv();
    const { ctx, upstreamCalls } = mockContext();
    const pack = cachePack("8");
    const first = await analyzeSegmentBatch({
      items: [input("s1")],
      tenantScope: "service-token.access\u001fwarpgogol",
      ctx,
      concurrency: 1,
      env,
      cachePolicyDigest: policyDigest,
      cachePack: pack,
    });
    const packKey = [...objects.keys()].find((key) => key.includes("/chunks/"));
    expect(packKey).toBeDefined();
    const originalText = objects.get(packKey!)!.text;
    const artifact = JSON.parse(originalText);
    artifact.analysis.encryptedFindings.ciphertext =
      artifact.analysis.encryptedFindings.ciphertext.replace(/.$/, (last: string) =>
        last === "A" ? "B" : "A",
      );
    objects.set(packKey!, { text: JSON.stringify(artifact) });

    operations.length = 0;
    const second = await analyzeSegmentBatch({
      items: [input("s2")],
      tenantScope: "service-token.access\u001fwarpgogol",
      ctx,
      concurrency: 1,
      env,
      cachePolicyDigest: policyDigest,
      cachePack: pack,
    });

    expect(upstreamCalls).toHaveLength(1);
    expect(second[0].cache.status).toBe("hit");
    expect(second[0].cache.artifactId).toBe(first[0].cache.artifactId);
    expect(segmentObjectOperations(operations).some((entry) => entry.type === "get")).toBe(true);
    expect(objects.get(packKey!)?.text).not.toBe(originalText);
    expect(objects.get(packKey!)?.text).toBe(JSON.stringify(artifact));
  });

  it("keeps chunk packs tenant isolated even for identical chunk content", async () => {
    const { env, objects, policyDigest } = await cacheEnv();
    const { ctx, upstreamCalls } = mockContext();
    const pack = cachePack("7");
    const items = [input("s1")];

    const first = await analyzeSegmentBatch({
      items,
      tenantScope: "service-token.access\u001fwarpgogol",
      ctx,
      concurrency: 1,
      env,
      cachePolicyDigest: policyDigest,
      cachePack: pack,
    });
    const secondTenant = await analyzeSegmentBatch({
      items,
      tenantScope: "service-token.access\u001fother-tenant",
      ctx,
      concurrency: 1,
      env,
      cachePolicyDigest: policyDigest,
      cachePack: pack,
    });

    expect(first[0].cache.status).toBe("miss");
    expect(secondTenant[0].cache.status).toBe("miss");
    expect(upstreamCalls).toHaveLength(2);
    expect([...objects.keys()].filter((key) => key.includes("/chunks/"))).toHaveLength(2);
    expect([...objects.keys()].filter((key) => key.includes("/segments/"))).toHaveLength(2);
    for (const key of objects.keys()) {
      expect(key).not.toContain("warpgogol");
      expect(key).not.toContain("other-tenant");
    }
  });

  it("rejects a chunk pack copied under another chunk cache key", async () => {
    const { env, objects, policyDigest } = await cacheEnv();
    const { ctx, upstreamCalls } = mockContext();
    const items = [input("s1")];
    await analyzeSegmentBatch({
      items,
      tenantScope: "service-token.access\u001fwarpgogol",
      ctx,
      concurrency: 1,
      env,
      cachePolicyDigest: policyDigest,
      cachePack: cachePack("e"),
    });
    await analyzeSegmentBatch({
      items,
      tenantScope: "service-token.access\u001fwarpgogol",
      ctx,
      concurrency: 1,
      env,
      cachePolicyDigest: policyDigest,
      cachePack: cachePack("f"),
    });
    expect(upstreamCalls).toHaveLength(1);
    const chunkKeys = [...objects.keys()].filter((key) => key.includes("/chunks/"));
    expect(chunkKeys).toHaveLength(2);
    const [sourceKey, targetKey] = chunkKeys;
    objects.set(targetKey, { text: objects.get(sourceKey)!.text });

    const copied = await analyzeSegmentBatch({
      items,
      tenantScope: "service-token.access\u001fwarpgogol",
      ctx,
      concurrency: 1,
      env,
      cachePolicyDigest: policyDigest,
      cachePack: cachePack("f"),
    });

    expect(upstreamCalls).toHaveLength(1);
    expect(copied[0].cache.status).toBe("hit");
    expect(copied[0].cache.artifactId).not.toBe(
      `sha256:${/\/chunks\/([a-f0-9]{64})\.json$/.exec(targetKey)?.[1]}`,
    );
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

  it("surfaces backend cadence saturation as typed retryable 429 with policy metadata", async () => {
    const backend = contextWithBackendResults([
      { ok: false, code: "backend_cadence_saturated", retryAfterMs: 250 },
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
        limit: "backendSustainedRequestsPerSecond",
        max: 4,
        burstRequests: 4,
        retryAfterMs: 250,
        saturationBehavior: "fail-fast",
        policyRevision: "production-control-policy-1",
      },
    });
    expect(backend.calls()).toBe(1);
  });

  it("surfaces an open backend circuit as typed retryable 429 without retrying", async () => {
    const backend = contextWithBackendResults([{ ok: false, code: "backend_circuit_open" }]);

    await expect(
      analyzeSegmentBatch({
        items: [input("s1")],
        tenantScope: "service-token.access\u001fwarpgogol",
        ctx: backend.ctx,
        concurrency: 1,
        backendSaturation: "retry",
      }),
    ).rejects.toMatchObject({
      status: 429,
      code: "circuit_open",
      retryable: true,
      details: {
        backend: "languagetool",
        limit: "backendCircuitFailureThreshold",
        max: 3,
        cooldownMs: 60_000,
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
