import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { insertEvaluationJob, type EvaluationJobRecord } from "../src/lib/evaluation-store.js";
import {
  applyEvaluationMigrationFixture,
  memoryD1,
  type SqliteMigrationDatabase,
} from "./evaluation-migration-utils.js";

function job(options: {
  evaluationId: string;
  tenantScope: string;
  status?: "queued" | "running" | "succeeded";
  createdAt?: string;
}): EvaluationJobRecord {
  return {
    evaluationId: options.evaluationId,
    tenantScope: options.tenantScope,
    tenantNamespace: "warpgogol",
    status: options.status ?? "queued",
    createdAt: options.createdAt ?? new Date().toISOString(),
    detailLevel: "minimal",
    inputDigest: `sha256:${"a".repeat(64)}`,
    inputArtifactKey: `input/evaluations/${options.evaluationId}/bundle.encrypted.json`,
    resultArtifactKey: `results/evaluations/${options.evaluationId}.json`,
    inputBytes: 128,
    evaluatedUnitCount: 1,
    excludedUnitCount: 0,
    documentCount: 1,
    workflowInstanceId: options.evaluationId,
  };
}

describe("evaluation admission insert", () => {
  it("atomically enforces per-tenant and global inflight evaluation caps", async () => {
    const db = new DatabaseSync(":memory:") as unknown as SqliteMigrationDatabase;
    const env = { EVALUATION_DB: memoryD1(db) } as unknown as Env;

    applyEvaluationMigrationFixture(db);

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

  it("atomically enforces rolling tenant evaluation frequency caps", async () => {
    const db = new DatabaseSync(":memory:") as unknown as SqliteMigrationDatabase;
    const env = { EVALUATION_DB: memoryD1(db) } as unknown as Env;
    applyEvaluationMigrationFixture(db);

    const now = new Date("2026-12-25T12:00:00.000Z");
    const fourHoursAgo = new Date(now.getTime() - 4 * 60 * 60 * 1_000).toISOString();
    const twoHoursAgo = new Date(now.getTime() - 2 * 60 * 60 * 1_000).toISOString();
    for (let index = 0; index < 4; index += 1) {
      await expect(
        insertEvaluationJob(
          env,
          job({
            evaluationId: `eval_hour_${index}`,
            tenantScope: "token\u001ffrequency",
            status: "succeeded",
            createdAt: now.toISOString(),
          }),
        ),
      ).resolves.toEqual({ inserted: true });
    }

    const hourLimited = await insertEvaluationJob(
      env,
      job({
        evaluationId: "eval_hour_4",
        tenantScope: "token\u001ffrequency",
        createdAt: now.toISOString(),
      }),
    );
    expect(hourLimited).toMatchObject({
      inserted: false,
      scope: "tenant-hour",
      limit: "maxEvaluationsPerTenantPerHour",
      max: 4,
      tenantInflight: 0,
      globalInflight: 0,
      tenantEvaluationsLastHour: 4,
      tenantEvaluationsLastDay: 4,
    });

    db.exec(
      `UPDATE evaluations SET created_at = '${fourHoursAgo}' WHERE evaluation_id IN ('eval_hour_0', 'eval_hour_1', 'eval_hour_2', 'eval_hour_3')`,
    );

    for (let index = 4; index < 8; index += 1) {
      await expect(
        insertEvaluationJob(
          env,
          job({
            evaluationId: `eval_day_${index}`,
            tenantScope: "token\u001ffrequency",
            status: "succeeded",
            createdAt: twoHoursAgo,
          }),
        ),
      ).resolves.toEqual({ inserted: true });
    }

    for (let index = 8; index < 12; index += 1) {
      await expect(
        insertEvaluationJob(
          env,
          job({
            evaluationId: `eval_day_${index}`,
            tenantScope: "token\u001ffrequency",
            status: "succeeded",
            createdAt: now.toISOString(),
          }),
        ),
      ).resolves.toEqual({ inserted: true });
    }

    const dayLimited = await insertEvaluationJob(
      env,
      job({
        evaluationId: "eval_day_12",
        tenantScope: "token\u001ffrequency",
        createdAt: now.toISOString(),
      }),
    );
    expect(dayLimited).toMatchObject({
      inserted: false,
      scope: "tenant-day",
      limit: "maxEvaluationsPerTenantPerDay",
      max: 12,
      tenantInflight: 0,
      globalInflight: 0,
      tenantEvaluationsLastHour: 4,
      tenantEvaluationsLastDay: 12,
    });

    db.exec(
      `UPDATE evaluations SET created_at = '${new Date(now.getTime() - 25 * 60 * 60 * 1_000).toISOString()}' WHERE tenant_scope = 'token\u001ffrequency'`,
    );

    await expect(
      insertEvaluationJob(
        env,
        job({
          evaluationId: "eval_day_12_retry",
          tenantScope: "token\u001ffrequency",
          createdAt: now.toISOString(),
        }),
      ),
    ).resolves.toEqual({ inserted: true });
  });
});
