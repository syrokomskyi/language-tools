import {
  BACKEND_ADMISSION_LIMITS,
  CAPABILITY_REVISION,
  CONTRACT_VERSION,
  LANGUAGETOOL_SERVER_VERSION,
  NORMALIZATION_SEMANTICS_REVISION,
  PRODUCTION_CONTROL_LIMITS,
  PRODUCTION_CONTROL_POLICY_REVISION,
  SYNC_CHECK_LIMITS,
  type CheckRequest,
  type Finding,
} from "@warpgogol/language-tools";
import { z } from "zod";
import type { LanguageToolProxyResult } from "../durable-object.js";
import {
  canonicalJson,
  decryptPayloadWithDek,
  encryptPayloadWithDek,
  deriveHkdfSha256Bytes,
  hmacSha256Hex,
  parseVersionedKeyBytes,
  sha256Hex,
} from "./evaluation-crypto.js";
import { mapWithConcurrency } from "./concurrency.js";
import {
  bindCanonicalFinding,
  languageToolRequestBody,
  normalizeLanguageToolResponseCanonical,
  type CanonicalFinding,
  type LanguageToolBackendCode,
} from "./languagetool.js";
import { disposeRpcValue, withTimeout } from "./rpc.js";
import { serviceError } from "./service-error.js";

export const BACKEND_POOL_INSTANCE = "instance-0";
const BACKEND_RPC_TIMEOUT_MS = 150_000;
const BACKEND_SATURATION_RETRY_ATTEMPTS = 12;
const BACKEND_SATURATION_INITIAL_DELAY_MS = 100;
const BACKEND_SATURATION_MAX_DELAY_MS = 1_000;
const CACHE_ARTIFACT_SCHEMA = "language-tools/segment-analysis-cache@2";
const CACHE_KEY_SCHEMA = "language-tools/segment-cache-key@1";
const CACHE_PAYLOAD_SCHEMA = "language-tools/segment-analysis-cache-findings@1";
const CACHE_AAD_SCHEMA = "language-tools/segment-analysis-cache-aad@1";
const CHUNK_CACHE_ARTIFACT_SCHEMA = "language-tools/chunk-analysis-cache@1";
const CHUNK_CACHE_KEY_SCHEMA = "language-tools/chunk-cache-key@1";
const CHUNK_CACHE_PAYLOAD_SCHEMA = "language-tools/chunk-analysis-cache-findings@1";
const CHUNK_CACHE_AAD_SCHEMA = "language-tools/chunk-analysis-cache-aad@1";
const CHUNK_CACHE_CONTENT_FORM = "evaluation-input-chunk-canonical-json-1";
const CACHE_ENCRYPTION_KEY_INFO = "language-tools/cache-encryption-key@1";

export type SegmentAnalysisInput = {
  documentId: string;
  segment: CheckRequest["segments"][number];
  effectiveLang: string;
  backendCode: LanguageToolBackendCode;
};

export type SegmentAnalysisOutput = {
  input: SegmentAnalysisInput;
  findings: Finding[];
  cache: {
    status: "hit" | "miss" | "disabled";
    artifactId?: string;
    writeFailed?: boolean;
    invalidArtifact?: boolean;
    lookupFailed?: boolean;
  };
  timings: {
    backendMs: number;
    totalMs: number;
  };
};

type SegmentCacheDescriptor = {
  artifactId: string;
  cacheKeyDigest: string;
  keyInputs: {
    schema: typeof CACHE_KEY_SCHEMA;
    tenantDigest: string;
    lang: string;
    backendCode: LanguageToolBackendCode;
    contractVersion: string;
    capabilityRevision: string;
    profile: "proofread";
    policyDigest: string;
    segmentKind: string | null;
    normalizedTextForm: typeof NORMALIZATION_SEMANTICS_REVISION;
    normalizedTextDigest: string;
  };
  objectKey: string;
  tenantDigest: string;
};

export type SegmentCachePackInput = {
  chunkSchema: string;
  chunkDigest: string;
};

type ChunkCacheDescriptor = {
  artifactId: string;
  cacheKeyDigest: string;
  keyInputs: {
    schema: typeof CHUNK_CACHE_KEY_SCHEMA;
    tenantDigest: string;
    contractVersion: string;
    capabilityRevision: string;
    profile: "proofread";
    policyDigest: string;
    cacheArtifactSchema: typeof CHUNK_CACHE_ARTIFACT_SCHEMA;
    cachePayloadSchema: typeof CHUNK_CACHE_PAYLOAD_SCHEMA;
    chunkSchema: string;
    chunkContentForm: typeof CHUNK_CACHE_CONTENT_FORM;
    chunkContentDigest: string;
  };
  objectKey: string;
  tenantDigest: string;
};

const cachedFindingSchema = z.strictObject({
  rule: z.strictObject({
    id: z.string().min(1),
    category: z.string().optional(),
  }),
  message: z.string(),
  issueType: z.string().optional(),
  offset: z.number().int().nonnegative(),
  length: z.number().int().nonnegative(),
  matchedTextTruncated: z.boolean().optional(),
  replacements: z.array(z.string()).max(SYNC_CHECK_LIMITS.maxReplacements),
  provenance: z
    .strictObject({
      backend: z.literal("languagetool"),
      serverVersion: z.string(),
    })
    .optional(),
});

const encryptedPayloadSchema = z.strictObject({
  schema: z.literal("language-tools/encrypted-payload@1"),
  nonce: z.string().min(1),
  ciphertext: z.string().min(1),
});

const cachePayloadSchema = z.strictObject({
  schema: z.literal(CACHE_PAYLOAD_SCHEMA),
  findings: z.array(cachedFindingSchema),
});

const cacheArtifactSchema = z.strictObject({
  schema: z.literal(CACHE_ARTIFACT_SCHEMA),
  cacheKeyDigest: z.string().regex(/^[a-f0-9]{64}$/),
  keyInputs: z.strictObject({
    schema: z.literal(CACHE_KEY_SCHEMA),
    tenantDigest: z.string().regex(/^[a-f0-9]{64}$/),
    lang: z.string().min(1),
    backendCode: z.enum(["uk-UA", "de-DE", "ru-RU"]),
    contractVersion: z.string().min(1),
    capabilityRevision: z.string().min(1),
    profile: z.literal("proofread"),
    policyDigest: z.string().regex(/^[a-f0-9]{64}$/),
    segmentKind: z.string().nullable(),
    normalizedTextForm: z.literal(NORMALIZATION_SEMANTICS_REVISION),
    normalizedTextDigest: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  analysis: z.strictObject({
    backend: z.literal("languagetool"),
    serverVersion: z.literal(LANGUAGETOOL_SERVER_VERSION),
    encryptedFindings: encryptedPayloadSchema,
  }),
});

const chunkCachePayloadSchema = z.strictObject({
  schema: z.literal(CHUNK_CACHE_PAYLOAD_SCHEMA),
  entries: z.array(z.array(cachedFindingSchema)).max(128),
});

const chunkCacheArtifactSchema = z.strictObject({
  schema: z.literal(CHUNK_CACHE_ARTIFACT_SCHEMA),
  cacheKeyDigest: z.string().regex(/^[a-f0-9]{64}$/),
  keyInputs: z.strictObject({
    schema: z.literal(CHUNK_CACHE_KEY_SCHEMA),
    tenantDigest: z.string().regex(/^[a-f0-9]{64}$/),
    contractVersion: z.string().min(1),
    capabilityRevision: z.string().min(1),
    profile: z.literal("proofread"),
    policyDigest: z.string().regex(/^[a-f0-9]{64}$/),
    cacheArtifactSchema: z.literal(CHUNK_CACHE_ARTIFACT_SCHEMA),
    cachePayloadSchema: z.literal(CHUNK_CACHE_PAYLOAD_SCHEMA),
    chunkSchema: z.string().min(1).max(256),
    chunkContentForm: z.literal(CHUNK_CACHE_CONTENT_FORM),
    chunkContentDigest: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  analysis: z.strictObject({
    backend: z.literal("languagetool"),
    serverVersion: z.literal(LANGUAGETOOL_SERVER_VERSION),
    encryptedFindings: encryptedPayloadSchema,
  }),
});

export async function analyzeSegmentBatch(options: {
  items: SegmentAnalysisInput[];
  tenantScope: string;
  ctx: ExecutionContext;
  concurrency: number;
  cacheConcurrency?: number;
  backendSaturation?: "fail-fast" | "retry";
  env?: Env;
  cachePolicyDigest?: string;
  cachePack?: SegmentCachePackInput;
}): Promise<SegmentAnalysisOutput[]> {
  const backendSaturation = options.backendSaturation ?? "fail-fast";
  const outputs = new Array<SegmentAnalysisOutput | undefined>(options.items.length);
  const cache = options.env
    ? await createCacheContext({
        env: options.env,
        policyDigest: requiredCachePolicyDigest(options.cachePolicyDigest),
      })
    : undefined;

  if (!cache) {
    await mapWithConcurrency(options.items, options.concurrency, async (item, index) => {
      const started = performance.now();
      const direct = await analyzeCanonicalBackend({
        item,
        ctx: options.ctx,
        saturationBehavior: backendSaturation,
      });
      outputs[index] = await bindOutput({
        input: item,
        canonicalFindings: direct.findings,
        tenantScope: options.tenantScope,
        cache: { status: "disabled" },
        timings: {
          backendMs: direct.backendMs,
          totalMs: performance.now() - started,
        },
      });
    });
    return outputs.map(assertOutput);
  }

  const descriptors = await Promise.all(
    options.items.map((item) =>
      describeSegmentCacheKey({
        item,
        tenantScope: options.tenantScope,
        keyBytes: cache.keyBytes,
        policyDigest: cache.policyDigest,
      }),
    ),
  );
  const groups = new Map<string, { descriptor: SegmentCacheDescriptor; indexes: number[] }>();
  descriptors.forEach((descriptor, index) => {
    const existing = groups.get(descriptor.cacheKeyDigest);
    if (existing) {
      existing.indexes.push(index);
    } else {
      groups.set(descriptor.cacheKeyDigest, { descriptor, indexes: [index] });
    }
  });

  const resolutions = new Map<
    string,
    {
      canonicalFindings: CanonicalFinding[];
      cache: SegmentAnalysisOutput["cache"];
      backendMs: number;
      totalMs: number;
    }
  >();
  const lookups = new Map<
    string,
    {
      status: "missing" | "invalid" | "error";
      started: number;
    }
  >();
  const groupValues = [...groups.values()];
  const segmentTextByDigest = new Map(
    groupValues.map((group) => [
      group.descriptor.cacheKeyDigest,
      options.items[group.indexes[0]].segment.text,
    ]),
  );
  let chunkPackDescriptor: ChunkCacheDescriptor | undefined;
  let chunkPackLookup:
    | {
        status: "missing" | "invalid" | "error";
        started: number;
      }
    | undefined;
  if (options.cachePack && groupValues.length > 0) {
    chunkPackDescriptor = await describeChunkCacheKey({
      input: options.cachePack,
      tenantScope: options.tenantScope,
      keyBytes: cache.keyBytes,
      policyDigest: cache.policyDigest,
    });
    const started = performance.now();
    const packRead = await readValidChunkCacheArtifact({
      env: options.env as Env,
      descriptor: chunkPackDescriptor,
      encryptionKeyBytes: cache.encryptionKeyBytes,
      segmentTextByDigest,
    });
    if (packRead.status === "hit") {
      for (const [cacheKeyDigest, findings] of packRead.entries) {
        resolutions.set(cacheKeyDigest, {
          canonicalFindings: findings,
          cache: { status: "hit", artifactId: chunkPackDescriptor.artifactId },
          backendMs: 0,
          totalMs: performance.now() - started,
        });
      }
    } else {
      chunkPackLookup = {
        status: packRead.status,
        started,
      };
    }
  }
  const segmentLookupGroups = groupValues.filter(
    (group) => !resolutions.has(group.descriptor.cacheKeyDigest),
  );
  await mapWithConcurrency(
    segmentLookupGroups,
    Math.max(1, options.cacheConcurrency ?? options.concurrency),
    async (group) => {
      const first = options.items[group.indexes[0]];
      const started = performance.now();
      const cacheRead = await readValidCacheArtifact({
        env: options.env as Env,
        descriptor: group.descriptor,
        encryptionKeyBytes: cache.encryptionKeyBytes,
        segmentText: first.segment.text,
      });
      if (cacheRead.status === "hit") {
        resolutions.set(group.descriptor.cacheKeyDigest, {
          canonicalFindings: cacheRead.findings,
          cache: { status: "hit", artifactId: group.descriptor.artifactId },
          backendMs: 0,
          totalMs: performance.now() - started,
        });
        return;
      }
      lookups.set(group.descriptor.cacheKeyDigest, {
        status: cacheRead.status,
        started,
      });
    },
  );

  const missGroups = groupValues.filter(
    (group) => !resolutions.has(group.descriptor.cacheKeyDigest),
  );
  await mapWithConcurrency(missGroups, options.concurrency, async (group) => {
    const first = options.items[group.indexes[0]];
    const lookup = lookups.get(group.descriptor.cacheKeyDigest);
    if (!lookup) {
      throw new Error("segment cache lookup is missing");
    }
    const invalidArtifact = lookup.status === "invalid";
    const lookupFailed = lookup.status === "error";
    const direct = await analyzeCanonicalBackend({
      item: first,
      ctx: options.ctx,
      saturationBehavior: backendSaturation,
    });
    const write = await writeCacheArtifact({
      env: options.env as Env,
      descriptor: group.descriptor,
      encryptionKeyBytes: cache.encryptionKeyBytes,
      segmentText: first.segment.text,
      findings: direct.findings,
    });
    resolutions.set(group.descriptor.cacheKeyDigest, {
      canonicalFindings: direct.findings,
      cache: {
        status: "miss",
        artifactId: group.descriptor.artifactId,
        ...(write.writeFailed ? { writeFailed: true } : {}),
        ...(invalidArtifact ? { invalidArtifact: true } : {}),
        ...(lookupFailed ? { lookupFailed: true } : {}),
      },
      backendMs: direct.backendMs,
      totalMs: performance.now() - lookup.started,
    });
  });

  if (chunkPackDescriptor && chunkPackLookup) {
    const entries = new Map<string, CanonicalFinding[]>();
    for (const group of groupValues) {
      const resolution = resolutions.get(group.descriptor.cacheKeyDigest);
      if (!resolution) {
        throw new Error("segment cache resolution is missing for chunk cache pack");
      }
      entries.set(group.descriptor.cacheKeyDigest, resolution.canonicalFindings);
    }
    await writeChunkCacheArtifact({
      env: options.env as Env,
      descriptor: chunkPackDescriptor,
      encryptionKeyBytes: cache.encryptionKeyBytes,
      entries,
      segmentTextByDigest,
    });
  }

  await Promise.all(
    options.items.map(async (item, index) => {
      const descriptor = descriptors[index];
      const resolution = resolutions.get(descriptor.cacheKeyDigest);
      if (!resolution) {
        throw new Error("segment cache resolution is missing");
      }
      const group = groups.get(descriptor.cacheKeyDigest);
      const isDuplicateReuse = group ? group.indexes[0] !== index : false;
      const totalStarted = performance.now();
      outputs[index] = await bindOutput({
        input: item,
        canonicalFindings: resolution.canonicalFindings,
        tenantScope: options.tenantScope,
        cache: {
          ...resolution.cache,
          status: isDuplicateReuse ? "hit" : resolution.cache.status,
        },
        timings: {
          backendMs: isDuplicateReuse ? 0 : resolution.backendMs,
          totalMs: isDuplicateReuse ? performance.now() - totalStarted : resolution.totalMs,
        },
      });
    }),
  );

  return outputs.map(assertOutput);
}

export async function analysisCachePolicyDigest(): Promise<string> {
  return sha256Hex(
    canonicalJson({
      schema: "language-tools/cache-policy-context@1",
      profile: "proofread",
      editorialPolicy: null,
    }),
  );
}

export const syncCachePolicyDigest = analysisCachePolicyDigest;

async function analyzeCanonicalBackend(options: {
  item: SegmentAnalysisInput;
  ctx: ExecutionContext;
  saturationBehavior: "fail-fast" | "retry";
}): Promise<{ findings: CanonicalFinding[]; backendMs: number }> {
  const backendStarted = performance.now();
  const payload = await callLanguageTool({
    segment: options.item.segment,
    backendCode: options.item.backendCode,
    ctx: options.ctx,
    saturationBehavior: options.saturationBehavior,
  });
  const backendMs = performance.now() - backendStarted;
  const findings = await normalizeLanguageToolResponseCanonical({
    payload,
    text: options.item.segment.text,
  });
  return { findings, backendMs };
}

async function bindOutput(options: {
  input: SegmentAnalysisInput;
  canonicalFindings: CanonicalFinding[];
  tenantScope: string;
  cache: SegmentAnalysisOutput["cache"];
  timings: SegmentAnalysisOutput["timings"];
}): Promise<SegmentAnalysisOutput> {
  const findings = await Promise.all(
    options.canonicalFindings.map((finding) =>
      bindCanonicalFinding({
        finding,
        tenantScope: options.tenantScope,
        documentId: options.input.documentId,
        segmentId: options.input.segment.segmentId,
      }),
    ),
  );
  return {
    input: options.input,
    findings,
    cache: options.cache,
    timings: options.timings,
  };
}

async function createCacheContext(options: { env: Env; policyDigest: string }): Promise<{
  keyBytes: Uint8Array<ArrayBuffer>;
  encryptionKeyBytes: Uint8Array<ArrayBuffer>;
  policyDigest: string;
}> {
  const material = options.env.LANGUAGE_TOOLS_CACHE_KEY;
  if (!material) {
    throw new Error(
      "LANGUAGE_TOOLS_CACHE_KEY is required when the evaluation artifact cache is enabled",
    );
  }
  const keyBytes = parseVersionedKeyBytes(material, "cache key");
  return {
    keyBytes,
    encryptionKeyBytes: await deriveHkdfSha256Bytes({
      keyBytes,
      salt: CACHE_ARTIFACT_SCHEMA,
      info: CACHE_ENCRYPTION_KEY_INFO,
    }),
    policyDigest: options.policyDigest,
  };
}

function compareCodeUnitStrings(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

function requiredCachePolicyDigest(value: string | undefined): string {
  if (!value || !/^[a-f0-9]{64}$/.test(value)) {
    throw new Error("a canonical sha256 policy digest is required for segment cache keys");
  }
  return value;
}

async function describeSegmentCacheKey(options: {
  item: SegmentAnalysisInput;
  tenantScope: string;
  keyBytes: Uint8Array<ArrayBuffer>;
  policyDigest: string;
}): Promise<SegmentCacheDescriptor> {
  const tenantDigest = await hmacSha256Hex(
    options.keyBytes,
    ["language-tools/cache-tenant@1", options.tenantScope].join("\u001f"),
  );
  const normalizedTextDigest = await hmacSha256Hex(
    options.keyBytes,
    [NORMALIZATION_SEMANTICS_REVISION, options.item.segment.text].join("\u001f"),
  );
  const keyInputs: SegmentCacheDescriptor["keyInputs"] = {
    schema: CACHE_KEY_SCHEMA,
    tenantDigest,
    lang: options.item.effectiveLang,
    backendCode: options.item.backendCode,
    contractVersion: CONTRACT_VERSION,
    capabilityRevision: CAPABILITY_REVISION,
    profile: "proofread",
    policyDigest: options.policyDigest,
    segmentKind: options.item.segment.kind ?? null,
    normalizedTextForm: NORMALIZATION_SEMANTICS_REVISION,
    normalizedTextDigest,
  };
  const cacheKeyDigest = await hmacSha256Hex(options.keyBytes, canonicalJson(keyInputs));
  return {
    artifactId: `sha256:${cacheKeyDigest}`,
    cacheKeyDigest,
    keyInputs,
    objectKey: `cache/v1/tenants/${tenantDigest}/segments/${cacheKeyDigest}.json`,
    tenantDigest,
  };
}

async function readValidCacheArtifact(options: {
  env: Env;
  descriptor: SegmentCacheDescriptor;
  encryptionKeyBytes: Uint8Array<ArrayBuffer>;
  segmentText: string;
}): Promise<
  { status: "hit"; findings: CanonicalFinding[] } | { status: "missing" | "invalid" | "error" }
> {
  let value: unknown;
  try {
    const object = await options.env.EVALUATION_ARTIFACTS.get(options.descriptor.objectKey);
    if (!object) {
      return { status: "missing" };
    }
    value = await object.json();
  } catch {
    return { status: "error" };
  }
  const parsed = cacheArtifactSchema.safeParse(value);
  if (!parsed.success) {
    return { status: "invalid" };
  }
  const artifact = parsed.data;
  if (
    artifact.cacheKeyDigest !== options.descriptor.cacheKeyDigest ||
    canonicalJson(artifact.keyInputs) !== canonicalJson(options.descriptor.keyInputs)
  ) {
    return { status: "invalid" };
  }

  let payloadValue: unknown;
  try {
    payloadValue = JSON.parse(
      await decryptPayloadWithDek({
        payload: artifact.analysis.encryptedFindings,
        dekBytes: options.encryptionKeyBytes,
        aad: cacheArtifactAad(options.descriptor),
      }),
    );
  } catch {
    return { status: "invalid" };
  }
  const payload = cachePayloadSchema.safeParse(payloadValue);
  if (!payload.success) {
    return { status: "invalid" };
  }
  const findings = await hydrateCachedFindings({
    findings: payload.data.findings,
    segmentText: options.segmentText,
  });
  if (!findings) {
    return { status: "invalid" };
  }
  return { status: "hit", findings };
}

async function writeCacheArtifact(options: {
  env: Env;
  descriptor: SegmentCacheDescriptor;
  encryptionKeyBytes: Uint8Array<ArrayBuffer>;
  segmentText: string;
  findings: CanonicalFinding[];
}): Promise<{ writeFailed: boolean }> {
  try {
    const encryptedFindings = await encryptPayloadWithDek({
      plaintext: canonicalJson({
        schema: CACHE_PAYLOAD_SCHEMA,
        findings: options.findings.map(stripCanonicalFindingForCache),
      }),
      dekBytes: options.encryptionKeyBytes,
      aad: cacheArtifactAad(options.descriptor),
    });
    const artifact = {
      schema: CACHE_ARTIFACT_SCHEMA,
      cacheKeyDigest: options.descriptor.cacheKeyDigest,
      keyInputs: options.descriptor.keyInputs,
      analysis: {
        backend: "languagetool" as const,
        serverVersion: LANGUAGETOOL_SERVER_VERSION,
        encryptedFindings,
      },
    };
    const bytes = new TextEncoder().encode(canonicalJson(artifact));
    const sha256 = await sha256Hex(bytes);
    const written = await options.env.EVALUATION_ARTIFACTS.put(
      options.descriptor.objectKey,
      bytes,
      {
        onlyIf: { etagDoesNotMatch: "*" },
        httpMetadata: {
          contentType: "application/json; charset=utf-8",
        },
        customMetadata: {
          sha256,
          schema: CACHE_ARTIFACT_SCHEMA,
        },
      },
    );
    if (written !== null) {
      return { writeFailed: false };
    }
    const existing = await readValidCacheArtifact({
      env: options.env,
      descriptor: options.descriptor,
      encryptionKeyBytes: options.encryptionKeyBytes,
      segmentText: options.segmentText,
    });
    return { writeFailed: existing.status !== "hit" };
  } catch {
    return { writeFailed: true };
  }
}

async function describeChunkCacheKey(options: {
  input: SegmentCachePackInput;
  tenantScope: string;
  keyBytes: Uint8Array<ArrayBuffer>;
  policyDigest: string;
}): Promise<ChunkCacheDescriptor> {
  if (!/^[a-f0-9]{64}$/.test(options.input.chunkDigest)) {
    throw new Error("a canonical sha256 chunk digest is required for chunk cache keys");
  }
  const tenantDigest = await hmacSha256Hex(
    options.keyBytes,
    ["language-tools/cache-tenant@1", options.tenantScope].join("\u001f"),
  );
  const chunkContentDigest = await hmacSha256Hex(
    options.keyBytes,
    [CHUNK_CACHE_CONTENT_FORM, options.input.chunkDigest].join("\u001f"),
  );
  const keyInputs: ChunkCacheDescriptor["keyInputs"] = {
    schema: CHUNK_CACHE_KEY_SCHEMA,
    tenantDigest,
    contractVersion: CONTRACT_VERSION,
    capabilityRevision: CAPABILITY_REVISION,
    profile: "proofread",
    policyDigest: options.policyDigest,
    cacheArtifactSchema: CHUNK_CACHE_ARTIFACT_SCHEMA,
    cachePayloadSchema: CHUNK_CACHE_PAYLOAD_SCHEMA,
    chunkSchema: options.input.chunkSchema,
    chunkContentForm: CHUNK_CACHE_CONTENT_FORM,
    chunkContentDigest,
  };
  const cacheKeyDigest = await hmacSha256Hex(options.keyBytes, canonicalJson(keyInputs));
  return {
    artifactId: `sha256:${cacheKeyDigest}`,
    cacheKeyDigest,
    keyInputs,
    objectKey: `cache/v1/tenants/${tenantDigest}/chunks/${cacheKeyDigest}.json`,
    tenantDigest,
  };
}

async function readValidChunkCacheArtifact(options: {
  env: Env;
  descriptor: ChunkCacheDescriptor;
  encryptionKeyBytes: Uint8Array<ArrayBuffer>;
  segmentTextByDigest: Map<string, string>;
}): Promise<
  | { status: "hit"; entries: Map<string, CanonicalFinding[]> }
  | { status: "missing" | "invalid" | "error" }
> {
  let value: unknown;
  try {
    const object = await options.env.EVALUATION_ARTIFACTS.get(options.descriptor.objectKey);
    if (!object) {
      return { status: "missing" };
    }
    value = await object.json();
  } catch {
    return { status: "error" };
  }
  const parsed = chunkCacheArtifactSchema.safeParse(value);
  if (!parsed.success) {
    return { status: "invalid" };
  }
  const artifact = parsed.data;
  if (
    artifact.cacheKeyDigest !== options.descriptor.cacheKeyDigest ||
    canonicalJson(artifact.keyInputs) !== canonicalJson(options.descriptor.keyInputs)
  ) {
    return { status: "invalid" };
  }

  let payloadValue: unknown;
  try {
    payloadValue = JSON.parse(
      await decryptPayloadWithDek({
        payload: artifact.analysis.encryptedFindings,
        dekBytes: options.encryptionKeyBytes,
        aad: chunkCacheArtifactAad(options.descriptor),
      }),
    );
  } catch {
    return { status: "invalid" };
  }
  const payload = chunkCachePayloadSchema.safeParse(payloadValue);
  if (!payload.success || payload.data.entries.length !== options.segmentTextByDigest.size) {
    return { status: "invalid" };
  }

  const entries = new Map<string, CanonicalFinding[]>();
  const orderedCacheKeyDigests = [...options.segmentTextByDigest.keys()].sort(
    compareCodeUnitStrings,
  );
  for (const [index, cachedFindings] of payload.data.entries.entries()) {
    const cacheKeyDigest = orderedCacheKeyDigests[index];
    const segmentText = cacheKeyDigest
      ? options.segmentTextByDigest.get(cacheKeyDigest)
      : undefined;
    if (cacheKeyDigest === undefined || segmentText === undefined) {
      return { status: "invalid" };
    }
    const findings = await hydrateCachedFindings({
      findings: cachedFindings,
      segmentText,
    });
    if (!findings) {
      return { status: "invalid" };
    }
    entries.set(cacheKeyDigest, findings);
  }
  if (entries.size !== options.segmentTextByDigest.size) {
    return { status: "invalid" };
  }
  return { status: "hit", entries };
}

async function writeChunkCacheArtifact(options: {
  env: Env;
  descriptor: ChunkCacheDescriptor;
  encryptionKeyBytes: Uint8Array<ArrayBuffer>;
  entries: Map<string, CanonicalFinding[]>;
  segmentTextByDigest: Map<string, string>;
}): Promise<{ writeFailed: boolean }> {
  try {
    const encryptedFindings = await encryptPayloadWithDek({
      plaintext: canonicalJson({
        schema: CHUNK_CACHE_PAYLOAD_SCHEMA,
        entries: [...options.entries.entries()]
          .sort(([left], [right]) => compareCodeUnitStrings(left, right))
          .map(([, findings]) => findings.map(stripCanonicalFindingForCache)),
      }),
      dekBytes: options.encryptionKeyBytes,
      aad: chunkCacheArtifactAad(options.descriptor),
    });
    const artifact = {
      schema: CHUNK_CACHE_ARTIFACT_SCHEMA,
      cacheKeyDigest: options.descriptor.cacheKeyDigest,
      keyInputs: options.descriptor.keyInputs,
      analysis: {
        backend: "languagetool" as const,
        serverVersion: LANGUAGETOOL_SERVER_VERSION,
        encryptedFindings,
      },
    };
    const bytes = new TextEncoder().encode(canonicalJson(artifact));
    const sha256 = await sha256Hex(bytes);
    const written = await options.env.EVALUATION_ARTIFACTS.put(
      options.descriptor.objectKey,
      bytes,
      {
        onlyIf: { etagDoesNotMatch: "*" },
        httpMetadata: {
          contentType: "application/json; charset=utf-8",
        },
        customMetadata: {
          sha256,
          schema: CHUNK_CACHE_ARTIFACT_SCHEMA,
        },
      },
    );
    if (written !== null) {
      return { writeFailed: false };
    }
    const existing = await readValidChunkCacheArtifact({
      env: options.env,
      descriptor: options.descriptor,
      encryptionKeyBytes: options.encryptionKeyBytes,
      segmentTextByDigest: options.segmentTextByDigest,
    });
    return { writeFailed: existing.status !== "hit" };
  } catch {
    return { writeFailed: true };
  }
}

function chunkCacheArtifactAad(descriptor: ChunkCacheDescriptor): string {
  return canonicalJson({
    schema: CHUNK_CACHE_AAD_SCHEMA,
    cacheKeyDigest: descriptor.cacheKeyDigest,
    tenantDigest: descriptor.tenantDigest,
  });
}

function cacheArtifactAad(descriptor: SegmentCacheDescriptor): string {
  return canonicalJson({
    schema: CACHE_AAD_SCHEMA,
    cacheKeyDigest: descriptor.cacheKeyDigest,
    tenantDigest: descriptor.tenantDigest,
  });
}

function stripCanonicalFindingForCache(
  finding: CanonicalFinding,
): z.infer<typeof cachedFindingSchema> {
  const { matchedText, matchedTextHash, ...cached } = finding;
  void matchedText;
  void matchedTextHash;
  return cached;
}

async function hydrateCachedFindings(options: {
  findings: z.infer<typeof cachedFindingSchema>[];
  segmentText: string;
}): Promise<CanonicalFinding[] | undefined> {
  const hydrated: CanonicalFinding[] = [];
  for (const finding of options.findings) {
    const end = finding.offset + finding.length;
    if (end > options.segmentText.length) {
      return undefined;
    }
    const exactMatchedText = options.segmentText.slice(finding.offset, end);
    const matchedText = [...exactMatchedText]
      .slice(0, SYNC_CHECK_LIMITS.maxMatchedTextChars)
      .join("");
    const matchedTextTruncated = matchedText !== exactMatchedText;
    if (Boolean(finding.matchedTextTruncated) !== matchedTextTruncated) {
      return undefined;
    }
    const { matchedTextTruncated: cachedTruncation, ...withoutTruncation } = finding;
    void cachedTruncation;
    hydrated.push({
      ...withoutTruncation,
      matchedText,
      ...(matchedTextTruncated ? { matchedTextTruncated: true } : {}),
      matchedTextHash: await sha256Hex(exactMatchedText),
    });
  }
  return hydrated;
}

async function callLanguageTool(options: {
  segment: CheckRequest["segments"][number];
  backendCode: LanguageToolBackendCode;
  ctx: ExecutionContext;
  saturationBehavior: "fail-fast" | "retry";
}): Promise<unknown> {
  const backend = options.ctx.exports.LanguageToolBackend.getByName(BACKEND_POOL_INSTANCE);
  try {
    for (let attempt = 0; ; attempt += 1) {
      let proxied: LanguageToolProxyResult;
      try {
        proxied = await withTimeout<LanguageToolProxyResult>(
          backend.proxyLanguageToolCheck(
            languageToolRequestBody(options.segment.text, options.backendCode),
          ),
          BACKEND_RPC_TIMEOUT_MS,
        );
      } catch {
        throw serviceError(503, "backend_unavailable", "Language backend request failed.", true, {
          backend: "languagetool",
        });
      }

      let retrySaturation = false;
      let retrySaturationDelayMs = 0;
      try {
        if (!proxied.ok && proxied.code === "backend_circuit_open") {
          throw serviceError(
            429,
            "circuit_open",
            "Language backend circuit breaker is currently open after repeated backend failures.",
            true,
            {
              backend: "languagetool",
              limit: "backendCircuitFailureThreshold",
              max: PRODUCTION_CONTROL_LIMITS.backendCircuitFailureThreshold,
              cooldownMs: PRODUCTION_CONTROL_LIMITS.backendCircuitCooldownMs,
              policyRevision: PRODUCTION_CONTROL_POLICY_REVISION,
            },
          );
        }

        if (!proxied.ok && proxied.code === "backend_cadence_saturated") {
          retrySaturation =
            options.saturationBehavior === "retry" && attempt < BACKEND_SATURATION_RETRY_ATTEMPTS;
          retrySaturationDelayMs = proxied.retryAfterMs;
          if (!retrySaturation) {
            throw serviceError(
              429,
              "rate_limited",
              "Language backend burst/cadence limit is currently saturated.",
              true,
              {
                backend: "languagetool",
                limit: "backendSustainedRequestsPerSecond",
                max: BACKEND_ADMISSION_LIMITS.sustainedRequestsPerSecond,
                burstRequests: BACKEND_ADMISSION_LIMITS.burstRequests,
                retryAfterMs: proxied.retryAfterMs,
                saturationBehavior:
                  options.saturationBehavior === "retry" ? "retry-exhausted" : "fail-fast",
                ...(options.saturationBehavior === "retry"
                  ? { retryAttempts: BACKEND_SATURATION_RETRY_ATTEMPTS }
                  : {}),
                policyRevision: PRODUCTION_CONTROL_POLICY_REVISION,
              },
            );
          }
        }

        if (!proxied.ok && proxied.code === "backend_concurrency_saturated") {
          retrySaturation =
            options.saturationBehavior === "retry" && attempt < BACKEND_SATURATION_RETRY_ATTEMPTS;
          if (!retrySaturation) {
            throw serviceError(
              429,
              "rate_limited",
              "Language backend concurrency limit is currently saturated.",
              true,
              {
                backend: "languagetool",
                limit: "maxConcurrentBackendRequests",
                max: BACKEND_ADMISSION_LIMITS.maxConcurrentRequests,
                saturationBehavior:
                  options.saturationBehavior === "retry" ? "retry-exhausted" : "fail-fast",
                ...(options.saturationBehavior === "retry"
                  ? { retryAttempts: BACKEND_SATURATION_RETRY_ATTEMPTS }
                  : {}),
                policyRevision: PRODUCTION_CONTROL_POLICY_REVISION,
              },
            );
          }
        }

        if (!retrySaturation) {
          if (!proxied.ok) {
            throw serviceError(
              503,
              "backend_unavailable",
              "Language backend request failed.",
              true,
              {
                backend: "languagetool",
              },
            );
          }

          if (proxied.status !== 200) {
            throw serviceError(
              503,
              "backend_unavailable",
              "Language backend did not complete analysis.",
              true,
              {
                backend: "languagetool",
                backendStatus: proxied.status,
              },
            );
          }

          try {
            return JSON.parse(proxied.body);
          } catch {
            throw serviceError(
              503,
              "backend_unavailable",
              "Language backend returned invalid JSON.",
              true,
              {
                backend: "languagetool",
              },
            );
          }
        }
      } finally {
        disposeRpcValue(proxied);
      }

      if (retrySaturation) {
        await sleep(Math.max(backendSaturationDelayMs(attempt), retrySaturationDelayMs));
      }
    }
  } finally {
    disposeRpcValue(backend);
  }
}

function backendSaturationDelayMs(attempt: number): number {
  return Math.min(
    BACKEND_SATURATION_INITIAL_DELAY_MS * 2 ** attempt,
    BACKEND_SATURATION_MAX_DELAY_MS,
  );
}

async function sleep(durationMs: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, durationMs));
}

function assertOutput(value: SegmentAnalysisOutput | undefined): SegmentAnalysisOutput {
  if (!value) {
    throw new Error("segment analysis output is missing");
  }
  return value;
}
