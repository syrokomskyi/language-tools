import { describe, expect, it } from "vitest";
import { CACHE_ORPHAN_GRACE_MS } from "../src/lib/cache-lifecycle.js";
import {
  cleanupEvaluationRetention,
  evaluationEphemeralInputObjectDeletable,
  evaluationInputArtifactObjectDeletable,
  evaluationRetentionPolicy,
  INPUT_ARTIFACT_RETENTION_MS,
  RESULT_ARTIFACT_RETENTION_MS,
  CACHE_ARTIFACT_RETENTION_MS,
} from "../src/lib/evaluation-retention.js";
import { REQUIRED_EVALUATION_MIGRATIONS } from "../src/lib/evaluation-store.js";

type RetentionRow = {
  artifact_key: string;
  status: "sealed" | "consumed" | "deleted";
  expires_at: string;
  consumed_evaluation_id: string | null;
  evaluation_status: "queued" | "running" | "succeeded" | "failed" | "cancelled" | null;
};

function retentionFixture(retentionRows: RetentionRow[] = []) {
  const now = new Date("2026-12-25T00:00:00.000Z");
  const objects = [
    {
      key: "input/evaluations/old.encrypted.json",
      uploaded: new Date(now.getTime() - INPUT_ARTIFACT_RETENTION_MS - 1),
    },
    {
      key: "input/evaluations/new.encrypted.json",
      uploaded: new Date(now.getTime() - INPUT_ARTIFACT_RETENTION_MS + 1),
    },
    {
      key: "input/artifacts/inb_old.encrypted.json",
      uploaded: new Date(now.getTime() - INPUT_ARTIFACT_RETENTION_MS - 1),
    },
    {
      key: "input/artifacts/inb_new.encrypted.json",
      uploaded: new Date(now.getTime() - INPUT_ARTIFACT_RETENTION_MS + 1),
    },
    {
      key: "results/evaluations/old.json",
      uploaded: new Date(now.getTime() - RESULT_ARTIFACT_RETENTION_MS - 1),
    },
    {
      key: "results/evaluations/new.json",
      uploaded: new Date(now.getTime() - RESULT_ARTIFACT_RETENTION_MS + 1),
    },
    {
      key: "results/evaluations/orphaned/chunks/000000.encrypted.json",
      uploaded: new Date(now.getTime() - INPUT_ARTIFACT_RETENTION_MS - 1),
    },
    {
      key: "cache/v1/tenants/old/segments/old.json",
      uploaded: new Date(now.getTime() - CACHE_ARTIFACT_RETENTION_MS - 1),
    },
    {
      key: "cache/v1/tenants/old/chunks/pack.json",
      uploaded: new Date(now.getTime() - CACHE_ARTIFACT_RETENTION_MS - 1),
    },
    {
      key: "cache/v1/tenants/new/segments/new.json",
      uploaded: new Date(now.getTime() - CACHE_ARTIFACT_RETENTION_MS + 1),
    },
    {
      key: "cache/v1/tenants/new/chunks/pack.json",
      uploaded: new Date(now.getTime() - CACHE_ARTIFACT_RETENTION_MS + 1),
    },
  ];
  const deletedKeys: string[][] = [];
  const sql: string[] = [];
  const params: unknown[][] = [];
  const env = {
    EVALUATION_ARTIFACTS: {
      async list(options: { prefix?: string }) {
        return {
          objects: objects.filter((object) => object.key.startsWith(options.prefix ?? "")),
          truncated: false,
          cursor: undefined,
        };
      },
      async get() {
        return null;
      },
      async delete(keys: string[]) {
        deletedKeys.push(keys);
        for (const key of keys) {
          const index = objects.findIndex((object) => object.key === key);
          if (index >= 0) {
            objects.splice(index, 1);
          }
        }
      },
    },
    EVALUATION_DB: {
      async exec() {
        return { count: 0, duration: 0 };
      },
      prepare(query: string) {
        const run = async (values: unknown[] = []) => {
          sql.push(query);
          params.push(values);
          return { meta: { changes: 7 } };
        };
        return {
          bind(...values: unknown[]) {
            return {
              run: () => run(values),
              all: async () => ({
                results: query.includes("FROM d1_migrations")
                  ? REQUIRED_EVALUATION_MIGRATIONS.map((name) => ({ name }))
                  : retentionRows,
              }),
            };
          },
          run: () => run(),
        };
      },
    },
  } as unknown as Env;

  return { now, env, deletedKeys, sql, params };
}

describe("evaluationRetentionPolicy", () => {
  it("uses the contract defaults when dev verification overrides are absent or empty", () => {
    expect(evaluationRetentionPolicy({})).toEqual({
      inputArtifactMs: INPUT_ARTIFACT_RETENTION_MS,
      resultArtifactMs: RESULT_ARTIFACT_RETENTION_MS,
      cacheArtifactMs: CACHE_ARTIFACT_RETENTION_MS,
      cacheOrphanGraceMs: CACHE_ORPHAN_GRACE_MS,
    });
    expect(
      evaluationRetentionPolicy({
        LANGUAGE_TOOLS_DEV_INPUT_ARTIFACT_RETENTION_MS: "",
        LANGUAGE_TOOLS_DEV_RESULT_ARTIFACT_RETENTION_MS: "",
        LANGUAGE_TOOLS_DEV_CACHE_ARTIFACT_RETENTION_MS: "",
        LANGUAGE_TOOLS_DEV_CACHE_ORPHAN_GRACE_MS: "",
      }),
    ).toEqual({
      inputArtifactMs: INPUT_ARTIFACT_RETENTION_MS,
      resultArtifactMs: RESULT_ARTIFACT_RETENTION_MS,
      cacheArtifactMs: CACHE_ARTIFACT_RETENTION_MS,
      cacheOrphanGraceMs: CACHE_ORPHAN_GRACE_MS,
    });
  });

  it("accepts positive shorten-only millisecond overrides", () => {
    expect(
      evaluationRetentionPolicy({
        LANGUAGE_TOOLS_DEV_INPUT_ARTIFACT_RETENTION_MS: "120000",
        LANGUAGE_TOOLS_DEV_RESULT_ARTIFACT_RETENTION_MS: "600000",
        LANGUAGE_TOOLS_DEV_CACHE_ARTIFACT_RETENTION_MS: "600000",
        LANGUAGE_TOOLS_DEV_CACHE_ORPHAN_GRACE_MS: "120000",
      }),
    ).toEqual({
      inputArtifactMs: 120_000,
      resultArtifactMs: 600_000,
      cacheArtifactMs: 600_000,
      cacheOrphanGraceMs: 120_000,
    });
  });

  it("fails closed for malformed, non-positive, or retention-extending overrides", () => {
    for (const value of ["0", "-1", "1.5", "not-a-number"]) {
      expect(() =>
        evaluationRetentionPolicy({ LANGUAGE_TOOLS_DEV_INPUT_ARTIFACT_RETENTION_MS: value }),
      ).toThrow(/positive integer/);
    }
    expect(() =>
      evaluationRetentionPolicy({
        LANGUAGE_TOOLS_DEV_INPUT_ARTIFACT_RETENTION_MS: String(INPUT_ARTIFACT_RETENTION_MS + 1),
      }),
    ).toThrow(/only shorten/);
    expect(() =>
      evaluationRetentionPolicy({
        LANGUAGE_TOOLS_DEV_RESULT_ARTIFACT_RETENTION_MS: String(RESULT_ARTIFACT_RETENTION_MS + 1),
      }),
    ).toThrow(/only shorten/);
    expect(() =>
      evaluationRetentionPolicy({
        LANGUAGE_TOOLS_DEV_CACHE_ARTIFACT_RETENTION_MS: String(CACHE_ARTIFACT_RETENTION_MS + 1),
      }),
    ).toThrow(/only shorten/);
  });
});

describe("cleanupEvaluationRetention", () => {
  it("deletes expired ephemeral inputs, chunk intermediates, durable evidence, cache artifacts, and metadata without touching fresh objects", async () => {
    const fixture = retentionFixture();
    const summary = await cleanupEvaluationRetention(fixture.env, fixture.now);

    expect(summary).toEqual({
      staleJobsFailed: 7,
      inputArtifactsDeleted: 1,
      inputBundleArtifactsDeleted: 1,
      chunkResultArtifactsDeleted: 1,
      resultArtifactsDeleted: 1,
      cacheArtifactsDeleted: 2,
      cacheOrphanCandidates: 2,
      cacheOrphansCurrent: 0,
      cacheOrphansDeleted: 0,
      cacheOrphansUnknown: 2,
      jobRowsDeleted: 7,
      inputArtifactRowsDeleted: 7,
      interactiveMeteringRowsDeleted: 7,
    });
    expect(fixture.deletedKeys).toEqual([
      ["input/evaluations/old.encrypted.json"],
      ["input/artifacts/inb_old.encrypted.json"],
      ["results/evaluations/orphaned/chunks/000000.encrypted.json"],
      ["results/evaluations/old.json"],
      ["cache/v1/tenants/old/segments/old.json", "cache/v1/tenants/old/chunks/pack.json"],
    ]);
    expect(fixture.sql.some((query) => query.includes("DELETE FROM evaluations"))).toBe(true);
    expect(
      fixture.sql.some((query) => query.includes("DELETE FROM evaluation_input_artifacts")),
    ).toBe(true);
    expect(
      fixture.sql.some((query) => query.includes("DELETE FROM interactive_check_metering")),
    ).toBe(true);
    expect(fixture.params.at(-2)).toEqual(["2025-12-25T00:00:00.000Z"]);
    expect(fixture.params.at(-1)).toEqual(["2026-11-25T00:00:00.000Z"]);
  });
});

describe("evaluationEphemeralInputObjectDeletable", () => {
  it("preserves inline input and encrypted chunk artifacts while the evaluation is inflight", () => {
    expect(evaluationEphemeralInputObjectDeletable("queued")).toBe(false);
    expect(evaluationEphemeralInputObjectDeletable("running")).toBe(false);
  });

  it("deletes ephemeral input artifacts for terminal or missing evaluation metadata", () => {
    expect(evaluationEphemeralInputObjectDeletable("succeeded")).toBe(true);
    expect(evaluationEphemeralInputObjectDeletable("failed")).toBe(true);
    expect(evaluationEphemeralInputObjectDeletable("cancelled")).toBe(true);
    expect(evaluationEphemeralInputObjectDeletable(undefined)).toBe(true);
  });
});

describe("evaluationInputArtifactObjectDeletable", () => {
  const nowIso = "2026-12-25T00:00:00.000Z";

  it("deletes expired sealed and orphaned artifacts", () => {
    expect(
      evaluationInputArtifactObjectDeletable(
        {
          artifactKey: "input/artifacts/inb_old.encrypted.json",
          status: "sealed",
          expiresAt: nowIso,
        },
        nowIso,
      ),
    ).toBe(true);
    expect(evaluationInputArtifactObjectDeletable(undefined, nowIso)).toBe(true);
  });

  it("preserves a consumed artifact while its consuming evaluation is inflight", () => {
    for (const evaluationStatus of ["queued", "running"] as const) {
      expect(
        evaluationInputArtifactObjectDeletable(
          {
            artifactKey: "input/artifacts/inb_active.encrypted.json",
            status: "consumed",
            expiresAt: "2026-12-24T00:00:00.000Z",
            consumedEvaluationId: "eval_active",
            evaluationStatus,
          },
          nowIso,
        ),
      ).toBe(false);
    }
  });

  it("deletes consumed artifacts once the consuming evaluation is terminal or missing", () => {
    for (const evaluationStatus of ["succeeded", "failed", "cancelled", undefined] as const) {
      expect(
        evaluationInputArtifactObjectDeletable(
          {
            artifactKey: "input/artifacts/inb_terminal.encrypted.json",
            status: "consumed",
            expiresAt: "2026-12-24T00:00:00.000Z",
            consumedEvaluationId: "eval_terminal",
            ...(evaluationStatus ? { evaluationStatus } : {}),
          },
          nowIso,
        ),
      ).toBe(true);
    }
  });

  it("does not delete a consumed input artifact object during retention while the evaluation is running", async () => {
    const key = "input/artifacts/inb_old.encrypted.json";
    const fixture = retentionFixture([
      {
        artifact_key: key,
        status: "consumed",
        expires_at: "2026-12-24T00:00:00.000Z",
        consumed_evaluation_id: "eval_active",
        evaluation_status: "running",
      },
    ]);

    const summary = await cleanupEvaluationRetention(fixture.env, fixture.now);

    expect(summary.inputBundleArtifactsDeleted).toBe(0);
    expect(fixture.deletedKeys).not.toContainEqual([key]);
  });
});
