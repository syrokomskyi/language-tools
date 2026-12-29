import { describe, expect, it } from "vitest";
import type { InputBundle } from "@warpgogol/language-tools";
import {
  createEvaluationInputChunks,
  decryptEvaluationChunkResult,
  decryptEvaluationInputChunk,
  decryptEvaluationInputBundle,
  decryptEvaluationInputControl,
  encryptEvaluationChunkResult,
  encryptEvaluationInputBundle,
  prepareEncryptedEvaluationInput,
  type EvaluationChunkResult,
} from "../src/lib/evaluation-chunks.js";
import { analyzeEvaluationChunk } from "../src/lib/evaluation-engine.js";
import { canonicalJson, sha256Hex } from "../src/lib/evaluation-crypto.js";

const inputKek = "v1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const cacheKey = "v1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const fixtureDigest = `sha256:${"a".repeat(64)}`;

function futureIso(days = 30): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

function unit(unitId: string, text: string, lang?: string) {
  return {
    unitId,
    text,
    unitKind: "paragraph",
    analysisProfile: "prose" as const,
    ...(lang ? { lang } : {}),
  };
}

function validBundle(): InputBundle {
  return {
    schema: "language-tools/input-bundle@2",
    bundleRevision: "bundle-1",
    tenantNamespace: "warpgogol",
    createdAt: new Date().toISOString(),
    corpus: {
      schema: "test/corpus@2",
      documents: [
        {
          documentId: "doc-1",
          unitRegistryRevision: "registry-1",
          lang: "de",
          units: [unit("de-1", "das ist ein geheimer Test.")],
        },
        {
          documentId: "doc-excluded",
          unitRegistryRevision: "registry-1",
          lang: "de",
          units: [],
          excludedUnits: {
            count: 2,
            digest: fixtureDigest,
            classes: [
              {
                exclusionClass: "confidential",
                count: 2,
                digest: fixtureDigest,
              },
            ],
          },
        },
      ],
    },
    policy: {
      schema: "language-tools/editorial-policy@2",
      allowTerms: [{ term: "Geheimwort", reason: "privacy fixture" }],
      disabledRules: [],
      coverage: [
        {
          lang: "de",
          rule: "allow-uncovered",
          expiresAt: futureIso(),
          reason: "temporary verification allowance",
        },
      ],
    },
    baseline: {
      schema: "language-tools/evaluation-baseline@2",
      entries: [],
    },
    editorial: {
      revision: "editorial-1",
    },
  };
}

describe("evaluation input chunking", () => {
  it("splits oversized document unit runs without reordering or dropping units", () => {
    const bundle = validBundle();
    bundle.corpus.documents = [
      {
        documentId: "doc-large",
        unitRegistryRevision: "registry-1",
        lang: "de",
        units: Array.from({ length: 130 }, (_, index) => unit(`large-${index}`, `Unit ${index}`)),
      },
      {
        documentId: "doc-next",
        unitRegistryRevision: "registry-1",
        lang: "de",
        units: [unit("next-0", "next")],
      },
    ];

    const chunks = createEvaluationInputChunks(bundle);
    expect(chunks).toHaveLength(2);
    expect(chunks[0].documents[0].units).toHaveLength(128);
    expect(chunks[1].documents[0].documentId).toBe("doc-large");
    expect(chunks[1].documents[0].units.map((entry) => entry.unitId)).toEqual([
      "large-128",
      "large-129",
    ]);
    expect(chunks[1].documents[1].documentId).toBe("doc-next");
    expect(
      chunks.flatMap((chunk) =>
        chunk.documents.flatMap((document) => document.units.map((entry) => entry.unitId)),
      ),
    ).toEqual([...Array.from({ length: 130 }, (_, index) => `large-${index}`), "next-0"]);
  });

  it("encrypts control/chunk/chunk-result payloads separately and carries exclusion provenance", async () => {
    const bundle = validBundle();
    const inputDigest = `sha256:${"1".repeat(64)}`;
    const prepared = await prepareEncryptedEvaluationInput({
      bundle,
      evaluationId: "eval_test",
      inputDigest,
      inputChunkKeyPrefix: "input/evaluations/eval_test/chunks/",
      resultChunkKeyPrefix: "results/evaluations/eval_test/chunks/",
      kekMaterial: inputKek,
    });

    const serializedArtifacts = JSON.stringify([
      prepared.controlEnvelope,
      ...prepared.chunks.map((chunk) => chunk.envelope),
    ]);
    expect(serializedArtifacts).not.toContain("das ist ein geheimer Test");
    expect(serializedArtifacts).not.toContain("Geheimwort");
    expect(prepared.control.chunks).toHaveLength(1);
    expect(prepared.control.counts).toEqual({
      documents: 2,
      evaluatedUnits: 1,
      excludedUnits: 2,
      chars: 26,
    });
    expect(prepared.control.excludedUnits.count).toBe(2);
    expect(prepared.control.unitRegistryRevisions).toEqual([
      { documentId: "doc-1", unitRegistryRevision: "registry-1" },
      { documentId: "doc-excluded", unitRegistryRevision: "registry-1" },
    ]);

    const control = await decryptEvaluationInputControl({
      envelope: prepared.controlEnvelope,
      evaluationId: "eval_test",
      inputDigest,
      kekMaterial: inputKek,
    });
    expect(control.control.inputDigests.bundle).toBe(inputDigest);

    const decryptedChunk = await decryptEvaluationInputChunk({
      envelope: prepared.chunks[0].envelope,
      evaluationId: "eval_test",
      inputDigest,
      chunkIndex: 0,
      kekMaterial: inputKek,
    });
    expect(decryptedChunk.chunk.documents[0].units[0].text).toBe("das ist ein geheimer Test.");
    expect(decryptedChunk.chunk.documents).toHaveLength(1);
    await expect(
      decryptEvaluationInputChunk({
        envelope: prepared.chunks[0].envelope,
        evaluationId: "eval_test",
        inputDigest,
        chunkIndex: 1,
        kekMaterial: inputKek,
      }),
    ).rejects.toThrow();

    const result: EvaluationChunkResult = {
      schema: "language-tools/evaluation-chunk-result@2",
      chunkIndex: 0,
      coverageFacts: [],
      coverageViolations: [],
      findings: [],
      suppressedFindings: 0,
      cache: {
        status: "enabled",
        hits: 1,
        misses: 0,
        writeFailures: 0,
        invalidArtifacts: 0,
        lookupFailures: 0,
        artifactIds: [],
      },
    };
    const encryptedResult = await encryptEvaluationChunkResult({
      result,
      evaluationId: "eval_test",
      inputDigest,
      chunkIndex: 0,
      dekBytes: control.dekBytes,
    });
    expect(JSON.stringify(encryptedResult)).not.toContain("artifactIds");
    await expect(
      decryptEvaluationChunkResult({
        payload: encryptedResult,
        evaluationId: "eval_test",
        inputDigest,
        chunkIndex: 0,
        dekBytes: control.dekBytes,
      }),
    ).resolves.toMatchObject({ chunkIndex: 0, cache: { hits: 1 } });
  });
});

describe("sealed evaluation input bundle artifacts", () => {
  it("encrypts and decrypts a canonical input bundle without exposing plaintext in the envelope", async () => {
    const bundle = validBundle();
    const bundleDigest = `sha256:${await sha256Hex(canonicalJson(bundle))}`;
    const envelope = await encryptEvaluationInputBundle({
      bundle,
      artifactId: "inb_test",
      bundleDigest,
      kekMaterial: inputKek,
    });

    const serialized = JSON.stringify(envelope);
    expect(serialized).not.toContain("das ist ein geheimer Test");
    expect(serialized).not.toContain("Geheimwort");
    expect(envelope).toMatchObject({
      schema: "language-tools/encrypted-input-bundle@1",
      kekVersion: "v1",
      artifactId: "inb_test",
    });

    const decrypted = await decryptEvaluationInputBundle({
      envelope,
      bundleDigest,
      expectedArtifactId: "inb_test",
      kekMaterial: inputKek,
    });
    expect(decrypted.artifactId).toBe("inb_test");
    expect(decrypted.bundle.corpus.documents[0].documentId).toBe("doc-1");
  });

  it("fails closed on digest, artifact-identity, ciphertext, or retired-schema confusion", async () => {
    const bundle = validBundle();
    const bundleDigest = `sha256:${await sha256Hex(canonicalJson(bundle))}`;
    const envelope = await encryptEvaluationInputBundle({
      bundle,
      artifactId: "inb_test",
      bundleDigest,
      kekMaterial: inputKek,
    });

    await expect(
      decryptEvaluationInputBundle({
        envelope,
        bundleDigest: `sha256:${"0".repeat(64)}`,
        expectedArtifactId: "inb_test",
        kekMaterial: inputKek,
      }),
    ).rejects.toThrow();
    await expect(
      decryptEvaluationInputBundle({
        envelope,
        bundleDigest,
        expectedArtifactId: "inb_other",
        kekMaterial: inputKek,
      }),
    ).rejects.toThrow("artifact identity");
    await expect(
      decryptEvaluationInputBundle({
        envelope: { ...envelope, artifactId: "inb_other" },
        bundleDigest,
        kekMaterial: inputKek,
      }),
    ).rejects.toThrow();
    await expect(
      decryptEvaluationInputBundle({
        envelope: {
          ...envelope,
          payload: {
            ...envelope.payload,
            ciphertext: envelope.payload.ciphertext.replace(/.$/, "A"),
          },
        },
        bundleDigest,
        kekMaterial: inputKek,
      }),
    ).rejects.toThrow();
  });
});

describe("cached evaluation chunk analysis", () => {
  function cacheFixture() {
    const objects = new Map<string, string>();
    const bucket = {
      async get(key: string) {
        const text = objects.get(key);
        return text === undefined ? null : { json: async () => JSON.parse(text) };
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
        objects.set(key, new TextDecoder().decode(value));
        return { key };
      },
    };
    const env = {
      EVALUATION_ARTIFACTS: bucket,
      LANGUAGE_TOOLS_CACHE_KEY: cacheKey,
    } as unknown as Env;
    const upstreamCalls: string[] = [];
    const ctx = {
      exports: {
        LanguageToolBackend: {
          getByName: () => ({
            proxyLanguageToolCheck: async (body: string) => {
              const params = new URLSearchParams(body);
              upstreamCalls.push(params.get("text") ?? "");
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
    return { objects, env, upstreamCalls, ctx };
  }

  it("reuses semantic raw results across unit/document identity variation and rotates on text change", async () => {
    const { objects, env, upstreamCalls, ctx } = cacheFixture();
    const bundle = validBundle();
    const chunk = {
      schema: "language-tools/evaluation-input-chunk@2" as const,
      chunkIndex: 0,
      totalChunks: 1,
      documents: [bundle.corpus.documents[0]],
    };
    const renamedChunk = structuredClone(chunk);
    renamedChunk.documents[0].documentId = "doc-renamed";
    renamedChunk.documents[0].units[0].unitId = "unit-renamed";

    const first = await analyzeEvaluationChunk({
      tenantScope: "service-token.access\u001fwarpgogol",
      policy: bundle.policy,
      chunk,
      ctx,
      env,
    });
    const second = await analyzeEvaluationChunk({
      tenantScope: "service-token.access\u001fwarpgogol",
      policy: bundle.policy,
      chunk: renamedChunk,
      ctx,
      env,
    });

    expect(upstreamCalls).toHaveLength(1);
    expect(first.cache).toMatchObject({ status: "enabled", misses: 1, hits: 0 });
    expect(second.cache).toMatchObject({ status: "enabled", misses: 0, hits: 1 });
    expect([...objects.keys()].filter((key) => key.includes("/units/"))).toHaveLength(1);
    expect([...objects.keys()].filter((key) => key.includes("/chunks/"))).toHaveLength(1);

    const mutatedChunk = structuredClone(chunk);
    mutatedChunk.documents[0].units[0].text = `${mutatedChunk.documents[0].units[0].text} geändert.`;
    const third = await analyzeEvaluationChunk({
      tenantScope: "service-token.access\u001fwarpgogol",
      policy: bundle.policy,
      chunk: mutatedChunk,
      ctx,
      env,
    });
    const fourth = await analyzeEvaluationChunk({
      tenantScope: "service-token.access\u001fwarpgogol",
      policy: bundle.policy,
      chunk: mutatedChunk,
      ctx,
      env,
    });

    expect(upstreamCalls).toHaveLength(2);
    expect(third.cache).toMatchObject({ status: "enabled", misses: 1, hits: 0 });
    expect(fourth.cache).toMatchObject({ status: "enabled", misses: 0, hits: 1 });
    expect([...objects.keys()].filter((key) => key.includes("/units/"))).toHaveLength(2);
    expect([...objects.keys()].filter((key) => key.includes("/chunks/"))).toHaveLength(2);
  });
});
