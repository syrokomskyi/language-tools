import { describe, expect, it } from "vitest";
import { CAPABILITY_REVISION } from "@warpgogol/language-tools";
import {
  auditCacheLifecycle,
  CACHE_ORPHAN_GRACE_MS,
  classifyCacheLifecycleObject,
  cleanupOrphanCacheArtifacts,
  UNIT_CACHE_ARTIFACT_SCHEMA,
} from "../src/lib/cache-lifecycle.js";

const tenantDigest = "b".repeat(64);
const cacheKeyDigest = "c".repeat(64);
const otherTenantDigest = "d".repeat(64);

function unitObjectKey(tenant = tenantDigest, digest = cacheKeyDigest) {
  return `cache/v1/tenants/${tenant}/units/${digest}.json`;
}

function unitArtifact(options: {
  schema?: string;
  capabilityRevision?: string;
  tenantDigest?: string;
  cacheKeyDigest?: string;
}) {
  return JSON.stringify({
    schema: options.schema ?? UNIT_CACHE_ARTIFACT_SCHEMA,
    cacheKeyDigest: options.cacheKeyDigest ?? cacheKeyDigest,
    keyInputs: {
      tenantDigest: options.tenantDigest ?? tenantDigest,
      capabilityRevision: options.capabilityRevision ?? CAPABILITY_REVISION,
    },
  });
}

function memoryBucket(
  objects: Array<{
    key: string;
    uploaded: Date;
    size?: number;
    bodyText?: string;
    bodyError?: unknown;
  }>,
) {
  const deletedKeys: string[][] = [];
  const bucket = {
    async list({ prefix }: { prefix: string }) {
      return {
        objects: objects
          .filter((object) => object.key.startsWith(prefix))
          .map((object) => ({
            key: object.key,
            uploaded: object.uploaded,
            size: object.size ?? (object.bodyText ?? "").length,
          })),
        truncated: false,
        cursor: undefined,
      };
    },
    async get(key: string) {
      const object = objects.find((entry) => entry.key === key);
      if (!object) {
        return null;
      }
      if (object.bodyError !== undefined) {
        throw object.bodyError;
      }
      return {
        text: async () => object.bodyText ?? "",
      };
    },
    async delete(keys: string[]) {
      deletedKeys.push(keys);
      for (const key of keys) {
        const index = objects.findIndex((entry) => entry.key === key);
        if (index >= 0) {
          objects.splice(index, 1);
        }
      }
    },
  };
  return { bucket, deletedKeys, objects };
}

describe("cache lifecycle classification", () => {
  const uploadedAt = new Date("2026-12-25T00:00:00.000Z");

  it("classifies a schema- and revision-compatible object as current", () => {
    const entry = classifyCacheLifecycleObject({
      key: unitObjectKey(),
      uploadedAt,
      bytes: 128,
      bodyText: unitArtifact({}),
    });
    expect(entry.lifecycleClass).toBe("current");
    expect(entry.orphanReason).toBeUndefined();
    expect(entry.artifactKind).toBe("units");
    expect(entry.capabilityRevision).toBe(CAPABILITY_REVISION);
  });

  it("classifies revision and schema drift as orphan", () => {
    const revisionDrift = classifyCacheLifecycleObject({
      key: unitObjectKey(),
      uploadedAt,
      bytes: 128,
      bodyText: unitArtifact({ capabilityRevision: "other-revision" }),
    });
    expect(revisionDrift.lifecycleClass).toBe("orphan");
    expect(revisionDrift.orphanReason).toBe("capability-drift");

    const schemaDrift = classifyCacheLifecycleObject({
      key: unitObjectKey(),
      uploadedAt,
      bytes: 128,
      bodyText: unitArtifact({ schema: "language-tools/unit-analysis-cache@0-retired-fixture" }),
    });
    expect(schemaDrift.lifecycleClass).toBe("orphan");
    expect(schemaDrift.orphanReason).toBe("schema-drift");
  });

  it("classifies key-input mismatch and malformed bodies as unreachable", () => {
    const keyMismatch = classifyCacheLifecycleObject({
      key: unitObjectKey(),
      uploadedAt,
      bytes: 128,
      bodyText: unitArtifact({ tenantDigest: otherTenantDigest }),
    });
    expect(keyMismatch.lifecycleClass).toBe("orphan");
    expect(keyMismatch.orphanReason).toBe("key-input-mismatch");

    const malformed = classifyCacheLifecycleObject({
      key: unitObjectKey(),
      uploadedAt,
      bytes: 128,
      bodyText: "{not-json",
    });
    expect(malformed.lifecycleClass).toBe("orphan");
    expect(malformed.orphanReason).toBe("malformed-body");
  });

  it("never classifies read failures or unrecognized keys as deletable orphans", () => {
    const readFailure = classifyCacheLifecycleObject({
      key: unitObjectKey(),
      uploadedAt,
      bytes: 128,
      bodyError: new Error("read failed"),
    });
    expect(readFailure.lifecycleClass).toBe("unknown");
    expect(readFailure.orphanReason).toBeUndefined();

    const unrecognized = classifyCacheLifecycleObject({
      key: "cache/v1/tenants/other/unknown/object.json",
      uploadedAt,
      bytes: 128,
      bodyText: unitArtifact({}),
    });
    expect(unrecognized.lifecycleClass).toBe("unknown");
    expect(unrecognized.orphanReason).toBe("unrecognized-key");
  });
});

describe("cache orphan cleanup", () => {
  it("deletes only aged unreachable artifacts and preserves current, fresh, and unknown objects", async () => {
    const oldUploaded = new Date(Date.now() - CACHE_ORPHAN_GRACE_MS - 1);
    const freshUploaded = new Date(Date.now() - CACHE_ORPHAN_GRACE_MS + 1);
    const { bucket, deletedKeys, objects } = memoryBucket([
      {
        key: unitObjectKey(tenantDigest, "a".repeat(64)),
        uploaded: oldUploaded,
        bodyText: unitArtifact({ cacheKeyDigest: "a".repeat(64) }),
      },
      {
        key: unitObjectKey(tenantDigest, "b".repeat(64)),
        uploaded: oldUploaded,
        bodyText: unitArtifact({ cacheKeyDigest: "b".repeat(64), capabilityRevision: "old" }),
      },
      {
        key: unitObjectKey(tenantDigest, "c".repeat(64)),
        uploaded: oldUploaded,
        bodyText: unitArtifact({ cacheKeyDigest: "c".repeat(64), schema: "old-schema" }),
      },
      {
        key: unitObjectKey(tenantDigest, "d".repeat(64)),
        uploaded: oldUploaded,
        bodyText: "{not-json",
      },
      {
        key: unitObjectKey(tenantDigest, "e".repeat(64)),
        uploaded: oldUploaded,
        bodyError: new Error("read failed"),
      },
      {
        key: "cache/v1/tenants/other/unknown/object.json",
        uploaded: oldUploaded,
        bodyText: unitArtifact({}),
      },
      {
        key: unitObjectKey(tenantDigest, "f".repeat(64)),
        uploaded: freshUploaded,
        bodyText: unitArtifact({ cacheKeyDigest: "f".repeat(64), capabilityRevision: "old" }),
      },
    ]);

    const summary = await cleanupOrphanCacheArtifacts(bucket, { graceMs: CACHE_ORPHAN_GRACE_MS });
    expect(summary).toEqual({
      candidateObjects: 6,
      candidateBytes: expect.any(Number),
      classifiedCurrent: 1,
      classifiedOrphan: 3,
      classifiedUnknown: 2,
      deletedObjects: 3,
      deletedBytes: expect.any(Number),
    });
    expect(deletedKeys).toEqual([
      [
        unitObjectKey(tenantDigest, "b".repeat(64)),
        unitObjectKey(tenantDigest, "c".repeat(64)),
        unitObjectKey(tenantDigest, "d".repeat(64)),
      ],
    ]);
    expect(objects.map((object) => object.key)).toEqual([
      unitObjectKey(tenantDigest, "a".repeat(64)),
      unitObjectKey(tenantDigest, "e".repeat(64)),
      "cache/v1/tenants/other/unknown/object.json",
      unitObjectKey(tenantDigest, "f".repeat(64)),
    ]);
  });

  it("audits objects without deleting anything", async () => {
    const uploadedAt = new Date("2026-12-25T00:00:00.000Z");
    const { bucket, deletedKeys } = memoryBucket([
      {
        key: unitObjectKey(),
        uploaded: uploadedAt,
        bodyText: unitArtifact({}),
      },
      {
        key: unitObjectKey(tenantDigest, "b".repeat(64)),
        uploaded: uploadedAt,
        bodyText: unitArtifact({ cacheKeyDigest: "b".repeat(64), capabilityRevision: "old" }),
      },
    ]);
    const audit = await auditCacheLifecycle(bucket);
    expect(audit.objects).toBe(2);
    expect(audit.current).toBe(1);
    expect(audit.orphan).toBe(1);
    expect(audit.byOrphanReason).toEqual({ "capability-drift": 1 });
    expect(deletedKeys).toEqual([]);
  });
});
