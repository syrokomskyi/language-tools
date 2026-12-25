import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { insertEvaluationJob, type EvaluationJobRecord } from "../src/lib/evaluation-store.js";

type SqliteStatement = {
  run(...params: unknown[]): { changes: number | bigint };
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
};

type SqliteDatabase = {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
};

function memoryD1(db: SqliteDatabase) {
  function prepared(query: string, params: unknown[]) {
    return {
      async run() {
        const result = db.prepare(query).run(...params);
        return { meta: { changes: Number(result.changes) } };
      },
      async first() {
        return db.prepare(query).get(...params);
      },
      async all() {
        return { results: db.prepare(query).all(...params) };
      },
    };
  }

  return {
    prepare(query: string) {
      return {
        bind(...params: unknown[]) {
          return prepared(query, params);
        },
        run: () => prepared(query, []).run(),
        first: () => prepared(query, []).first(),
        all: () => prepared(query, []).all(),
      };
    },
  };
}

function job(options: {
  evaluationId: string;
  tenantScope: string;
  status?: "queued" | "running" | "succeeded";
}): EvaluationJobRecord {
  return {
    evaluationId: options.evaluationId,
    tenantScope: options.tenantScope,
    tenantNamespace: "warpgogol",
    status: options.status ?? "queued",
    createdAt: new Date().toISOString(),
    detailLevel: "minimal",
    inputDigest: `sha256:${"a".repeat(64)}`,
    inputArtifactKey: `input/evaluations/${options.evaluationId}/bundle.encrypted.json`,
    resultArtifactKey: `results/evaluations/${options.evaluationId}.json`,
    inputBytes: 128,
    segmentCount: 1,
    documentCount: 1,
    workflowInstanceId: options.evaluationId,
  };
}

describe("evaluation admission insert", () => {
  it("atomically enforces per-tenant and global inflight evaluation caps", async () => {
    const db = new DatabaseSync(":memory:") as unknown as SqliteDatabase;
    const env = { EVALUATION_DB: memoryD1(db) } as unknown as Env;

    await expect(
      insertEvaluationJob(env, job({ evaluationId: "eval_a1", tenantScope: "token\u001fa" })),
    ).resolves.toEqual({ inserted: true });
    await expect(
      insertEvaluationJob(env, job({ evaluationId: "eval_a2", tenantScope: "token\u001fa" })),
    ).resolves.toEqual({ inserted: true });

    const tenantLimited = await insertEvaluationJob(
      env,
      job({ evaluationId: "eval_a3", tenantScope: "token\u001fa" }),
    );
    expect(tenantLimited).toMatchObject({
      inserted: false,
      scope: "tenant",
      limit: "maxInflightEvaluationsPerTenant",
      max: 2,
      tenantInflight: 2,
      globalInflight: 2,
    });

    await expect(
      insertEvaluationJob(env, job({ evaluationId: "eval_b1", tenantScope: "token\u001fb" })),
    ).resolves.toEqual({ inserted: true });
    await expect(
      insertEvaluationJob(env, job({ evaluationId: "eval_b2", tenantScope: "token\u001fb" })),
    ).resolves.toEqual({ inserted: true });

    const globalLimited = await insertEvaluationJob(
      env,
      job({ evaluationId: "eval_c1", tenantScope: "token\u001fc" }),
    );
    expect(globalLimited).toMatchObject({
      inserted: false,
      scope: "global",
      limit: "maxInflightEvaluationsGlobal",
      max: 4,
      tenantInflight: 0,
      globalInflight: 4,
    });

    db.exec("UPDATE evaluations SET status = 'succeeded' WHERE evaluation_id = 'eval_a1'");
    await expect(
      insertEvaluationJob(env, job({ evaluationId: "eval_c1", tenantScope: "token\u001fc" })),
    ).resolves.toEqual({ inserted: true });
  });
});
