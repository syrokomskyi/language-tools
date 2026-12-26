import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  deleteExpiredInteractiveCheckMeteringRows,
  completeInteractiveCheckMetering,
  startInteractiveCheckMetering,
  summarizeInteractiveCheckMetering,
} from "../src/lib/interactive-metering.js";
import {
  applyEvaluationMigrationFixture,
  memoryD1,
  type SqliteMigrationDatabase,
} from "./evaluation-migration-utils.js";

function databaseAndEnv() {
  const db = new DatabaseSync(":memory:") as unknown as SqliteMigrationDatabase;
  applyEvaluationMigrationFixture(db);
  return {
    db,
    env: { EVALUATION_DB: memoryD1(db) } as unknown as Env,
  };
}

function meteringInput(tenantScope = "token\u001finteractive") {
  return {
    tenantScope,
    tenantNamespace: "interactive",
    detailLevel: "diagnostic" as const,
    segmentCount: 3,
    charCount: 90,
    checkedSegmentCount: 2,
    checkedCharCount: 60,
  };
}

describe("interactive check metering store", () => {
  it("inserts admitted rows, completes success counters, and summarizes tenant usage", async () => {
    const { env } = databaseAndEnv();
    const started = await startInteractiveCheckMetering(env, meteringInput());

    await completeInteractiveCheckMetering(env, {
      checkId: started.checkId,
      outcome: "succeeded",
      success: {
        responseBytes: 512,
        findingCount: 2,
        backendRequestCount: 1,
        backendCharCount: 30,
        backendMsTotal: 12.5,
        cacheHitCount: 1,
        cacheMissCount: 1,
        cacheDisabledCount: 0,
        cacheWriteFailureCount: 0,
        cacheInvalidArtifactCount: 0,
        cacheLookupFailureCount: 0,
      },
    });
    await startInteractiveCheckMetering(env, meteringInput("token\u001fother"));

    await expect(
      summarizeInteractiveCheckMetering(env, { tenantScope: "token\u001finteractive" }),
    ).resolves.toEqual({
      requests: 1,
      succeeded: 1,
      failed: 0,
      admittedIncomplete: 0,
      segments: 3,
      chars: 90,
      checkedSegments: 2,
      checkedChars: 60,
      responseBytes: 512,
      findings: 2,
      backendRequests: 1,
      backendChars: 30,
      backendMsTotal: 12.5,
      cacheHits: 1,
      cacheMisses: 1,
      cacheDisabled: 0,
      cacheWriteFailures: 0,
      cacheInvalidArtifacts: 0,
      cacheLookupFailures: 0,
    });
  });

  it("records failed outcomes without success counters or error messages", async () => {
    const { db, env } = databaseAndEnv();
    const started = await startInteractiveCheckMetering(env, meteringInput());

    await completeInteractiveCheckMetering(env, {
      checkId: started.checkId,
      outcome: "failed",
      errorCode: "backend_unavailable",
    });

    const row = db
      .prepare("SELECT * FROM interactive_check_metering WHERE check_id = ?")
      .get(started.checkId) as Record<string, unknown>;
    expect(row.status).toBe("failed");
    expect(row.error_code).toBe("backend_unavailable");
    expect(row.response_bytes).toBeNull();
    expect(row.backend_request_count).toBeNull();
    await expect(summarizeInteractiveCheckMetering(env, {})).resolves.toMatchObject({
      requests: 1,
      succeeded: 0,
      failed: 1,
      admittedIncomplete: 0,
      backendRequests: 0,
    });
  });

  it("deletes only metering rows older than the metering retention cutoff", async () => {
    const { db, env } = databaseAndEnv();
    const oldStarted = await startInteractiveCheckMetering(env, meteringInput());
    const freshStarted = await startInteractiveCheckMetering(env, meteringInput());
    db.exec(
      `UPDATE interactive_check_metering SET created_at = '2026-11-24T00:00:00.000Z' WHERE check_id = '${oldStarted.checkId}'`,
    );
    db.exec(
      `UPDATE interactive_check_metering SET created_at = '2026-11-25T00:00:00.000Z' WHERE check_id = '${freshStarted.checkId}'`,
    );

    await expect(
      deleteExpiredInteractiveCheckMeteringRows(env, "2026-11-25T00:00:00.000Z"),
    ).resolves.toBe(1);
    const rows = db.prepare("SELECT check_id FROM interactive_check_metering").all() as Array<{
      check_id: string;
    }>;
    expect(rows).toEqual([{ check_id: freshStarted.checkId }]);
  });
});
