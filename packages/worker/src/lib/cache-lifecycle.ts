import { CAPABILITY_REVISION } from "@warpgogol/language-tools";
import { z } from "zod";

export const SEGMENT_CACHE_ARTIFACT_SCHEMA = "language-tools/segment-analysis-cache@2";
export const CHUNK_CACHE_ARTIFACT_SCHEMA = "language-tools/chunk-analysis-cache@1";
export const CACHE_LIFECYCLE_PREFIX = "cache/v1/";
export const CACHE_ORPHAN_GRACE_MS = 30 * 24 * 60 * 60 * 1_000;

const cacheObjectKeySchema = z
  .string()
  .regex(/^cache\/v1\/tenants\/([a-f0-9]{64})\/(segments|chunks)\/([a-f0-9]{64})\.json$/);

const cacheArtifactEnvelopeSchema = z.object({
  schema: z.string().min(1),
  cacheKeyDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  keyInputs: z
    .object({
      tenantDigest: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
      capabilityRevision: z.string().min(1).optional(),
    })
    .passthrough()
    .optional(),
});

export type CacheArtifactKind = "segments" | "chunks";
export type CacheLifecycleClass = "current" | "orphan" | "unknown";
export type CacheOrphanReason =
  | "schema-drift"
  | "capability-drift"
  | "key-input-mismatch"
  | "malformed-body"
  | "unrecognized-key";

export type CacheLifecycleClassification = {
  key: string;
  uploadedAt: string;
  bytes: number;
  tenantDigest?: string;
  artifactKind?: CacheArtifactKind;
  cacheKeyDigest?: string;
  artifactSchema?: string;
  capabilityRevision?: string;
  lifecycleClass: CacheLifecycleClass;
  orphanReason?: CacheOrphanReason;
};

export type CacheLifecycleObjectSummary = {
  objects: number;
  bytes: number;
  current: number;
  orphan: number;
  unknown: number;
  byKind: Record<CacheArtifactKind | "unrecognized", number>;
  byOrphanReason: Partial<Record<CacheOrphanReason, number>>;
};

export type CacheLifecycleAudit = CacheLifecycleObjectSummary & {
  classifications: CacheLifecycleClassification[];
};

export type CacheOrphanCleanupSummary = {
  candidateObjects: number;
  candidateBytes: number;
  classifiedCurrent: number;
  classifiedOrphan: number;
  classifiedUnknown: number;
  deletedObjects: number;
  deletedBytes: number;
};

type CacheBucket = {
  list(options: { prefix: string; cursor?: string; limit?: number }): Promise<{
    objects: Array<{ key: string; uploaded: Date; size: number }>;
    truncated?: boolean;
    cursor?: string;
  }>;
  get(key: string): Promise<{ text: () => Promise<string> } | null>;
  delete(keys: string[]): Promise<unknown>;
};

export function classifyCacheLifecycleObject(options: {
  key: string;
  uploadedAt: Date;
  bytes: number;
  bodyText?: string;
  bodyError?: unknown;
  currentCapabilityRevision?: string;
}): CacheLifecycleClassification {
  const capabilityRevision = options.currentCapabilityRevision ?? CAPABILITY_REVISION;
  const base: CacheLifecycleClassification = {
    key: options.key,
    uploadedAt: options.uploadedAt.toISOString(),
    bytes: options.bytes,
    lifecycleClass: "unknown",
  };
  const keyMatch = cacheObjectKeySchema.safeParse(options.key);
  if (!keyMatch.success) {
    return { ...base, orphanReason: "unrecognized-key" };
  }
  const keyParts =
    /^cache\/v1\/tenants\/([a-f0-9]{64})\/(segments|chunks)\/([a-f0-9]{64})\.json$/.exec(
      keyMatch.data,
    );
  if (!keyParts) {
    return { ...base, orphanReason: "unrecognized-key" };
  }
  const tenantDigest = keyParts[1] ?? "";
  const artifactKind: CacheArtifactKind = keyParts[2] === "chunks" ? "chunks" : "segments";
  const cacheKeyDigest = keyParts[3] ?? "";
  const withKey: CacheLifecycleClassification = {
    ...base,
    tenantDigest,
    artifactKind,
    cacheKeyDigest,
  };
  if (options.bodyError !== undefined || options.bodyText === undefined) {
    return withKey;
  }

  let parsed: z.infer<typeof cacheArtifactEnvelopeSchema>;
  try {
    const parsedResult = cacheArtifactEnvelopeSchema.safeParse(JSON.parse(options.bodyText));
    if (!parsedResult.success) {
      return { ...withKey, lifecycleClass: "orphan", orphanReason: "malformed-body" };
    }
    parsed = parsedResult.data;
  } catch {
    return { ...withKey, lifecycleClass: "orphan", orphanReason: "malformed-body" };
  }
  const classified: CacheLifecycleClassification = {
    ...withKey,
    artifactSchema: parsed.schema,
    capabilityRevision: parsed.keyInputs?.capabilityRevision,
  };
  const expectedSchema =
    artifactKind === "segments" ? SEGMENT_CACHE_ARTIFACT_SCHEMA : CHUNK_CACHE_ARTIFACT_SCHEMA;
  if (parsed.schema !== expectedSchema) {
    return { ...classified, lifecycleClass: "orphan", orphanReason: "schema-drift" };
  }
  if (parsed.keyInputs?.capabilityRevision !== capabilityRevision) {
    return { ...classified, lifecycleClass: "orphan", orphanReason: "capability-drift" };
  }
  if (parsed.cacheKeyDigest !== cacheKeyDigest || parsed.keyInputs?.tenantDigest !== tenantDigest) {
    return { ...classified, lifecycleClass: "orphan", orphanReason: "key-input-mismatch" };
  }
  return { ...classified, lifecycleClass: "current" };
}

function emptySummary(): CacheLifecycleObjectSummary {
  return {
    objects: 0,
    bytes: 0,
    current: 0,
    orphan: 0,
    unknown: 0,
    byKind: { segments: 0, chunks: 0, unrecognized: 0 },
    byOrphanReason: {},
  };
}

function addClassification(
  summary: CacheLifecycleObjectSummary,
  entry: CacheLifecycleClassification,
) {
  summary.objects += 1;
  summary.bytes += entry.bytes;
  summary[entry.lifecycleClass] += 1;
  const kind = entry.artifactKind ?? "unrecognized";
  summary.byKind[kind] += 1;
  if (entry.orphanReason) {
    summary.byOrphanReason[entry.orphanReason] =
      (summary.byOrphanReason[entry.orphanReason] ?? 0) + 1;
  }
}

export async function auditCacheLifecycle(
  bucket: CacheBucket,
  options: { prefix?: string } = {},
): Promise<CacheLifecycleAudit> {
  const summary = emptySummary();
  const classifications: CacheLifecycleClassification[] = [];
  let cursor: string | undefined;
  do {
    const listed = await bucket.list({
      prefix: options.prefix ?? CACHE_LIFECYCLE_PREFIX,
      cursor,
      limit: 1_000,
    });
    for (const object of listed.objects) {
      let bodyText: string | undefined;
      let bodyError: unknown;
      try {
        const objectBody = await bucket.get(object.key);
        bodyText = objectBody ? await objectBody.text() : undefined;
      } catch (error) {
        bodyError = error;
      }
      const entry = classifyCacheLifecycleObject({
        key: object.key,
        uploadedAt: object.uploaded,
        bytes: object.size,
        bodyText,
        bodyError,
      });
      classifications.push(entry);
      addClassification(summary, entry);
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
  return { ...summary, classifications };
}

export async function cleanupOrphanCacheArtifacts(
  bucket: CacheBucket,
  options: { graceMs: number; prefix?: string },
): Promise<CacheOrphanCleanupSummary> {
  if (!Number.isSafeInteger(options.graceMs) || options.graceMs <= 0) {
    throw new Error("cache orphan grace must be a positive integer number of milliseconds.");
  }
  const cutoffMs = Date.now() - options.graceMs;
  const summary: CacheOrphanCleanupSummary = {
    candidateObjects: 0,
    candidateBytes: 0,
    classifiedCurrent: 0,
    classifiedOrphan: 0,
    classifiedUnknown: 0,
    deletedObjects: 0,
    deletedBytes: 0,
  };
  let cursor: string | undefined;
  do {
    const listed = await bucket.list({
      prefix: options.prefix ?? CACHE_LIFECYCLE_PREFIX,
      cursor,
      limit: 1_000,
    });
    const candidates = listed.objects.filter((object) => object.uploaded.getTime() < cutoffMs);
    summary.candidateObjects += candidates.length;
    summary.candidateBytes += candidates.reduce((sum, object) => sum + object.size, 0);
    const deletable: string[] = [];
    let deletedBytes = 0;
    for (const object of candidates) {
      let bodyText: string | undefined;
      let bodyError: unknown;
      try {
        const objectBody = await bucket.get(object.key);
        bodyText = objectBody ? await objectBody.text() : undefined;
      } catch (error) {
        bodyError = error;
      }
      const entry = classifyCacheLifecycleObject({
        key: object.key,
        uploadedAt: object.uploaded,
        bytes: object.size,
        bodyText,
        bodyError,
      });
      summary[
        entry.lifecycleClass === "current"
          ? "classifiedCurrent"
          : entry.lifecycleClass === "orphan"
            ? "classifiedOrphan"
            : "classifiedUnknown"
      ] += 1;
      if (entry.lifecycleClass === "orphan") {
        deletable.push(object.key);
        deletedBytes += object.size;
      }
    }
    if (deletable.length > 0) {
      await bucket.delete(deletable);
      summary.deletedObjects += deletable.length;
      summary.deletedBytes += deletedBytes;
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
  return summary;
}
