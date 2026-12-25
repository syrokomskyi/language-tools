import { describe, expect, it } from "vitest";
import {
  cleanupEvaluationRetention,
  INPUT_ARTIFACT_RETENTION_MS,
  RESULT_ARTIFACT_RETENTION_MS,
  CACHE_ARTIFACT_RETENTION_MS,
} from "../src/lib/evaluation-retention.js";

function retentionFixture() {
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
      key: "cache/v1/tenants/new/segments/new.json",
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
      async delete(keys: string[]) {
        deletedKeys.push(keys);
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
            };
          },
          run: () => run(),
        };
      },
    },
  } as unknown as Env;

  return { now, env, deletedKeys, sql, params };
}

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
      cacheArtifactsDeleted: 1,
      jobRowsDeleted: 7,
      inputArtifactRowsDeleted: 7,
    });
    expect(fixture.deletedKeys).toEqual([
      ["input/evaluations/old.encrypted.json"],
      ["input/artifacts/inb_old.encrypted.json"],
      ["results/evaluations/orphaned/chunks/000000.encrypted.json"],
      ["results/evaluations/old.json"],
      ["cache/v1/tenants/old/segments/old.json"],
    ]);
    expect(fixture.sql.some((query) => query.includes("DELETE FROM evaluations"))).toBe(true);
    expect(
      fixture.sql.some((query) => query.includes("DELETE FROM evaluation_input_artifacts")),
    ).toBe(true);
    expect(fixture.params.at(-1)).toEqual(["2025-12-25T00:00:00.000Z"]);
  });
});
