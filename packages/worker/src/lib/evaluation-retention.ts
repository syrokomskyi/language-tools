import {
  deleteExpiredEvaluationInputArtifactRows,
  ensureEvaluationSchema,
  markEvaluationInputArtifactsDeletedByKeys,
} from "./evaluation-store.js";

const DAY_MS = 24 * 60 * 60 * 1_000;
export const INPUT_ARTIFACT_RETENTION_MS = DAY_MS;
export const RESULT_ARTIFACT_RETENTION_MS = 365 * DAY_MS;
export const CACHE_ARTIFACT_RETENTION_MS = 365 * DAY_MS;

export type EvaluationRetentionCleanupSummary = {
  staleJobsFailed: number;
  inputArtifactsDeleted: number;
  inputBundleArtifactsDeleted: number;
  chunkResultArtifactsDeleted: number;
  resultArtifactsDeleted: number;
  cacheArtifactsDeleted: number;
  jobRowsDeleted: number;
  inputArtifactRowsDeleted: number;
};

export async function cleanupEvaluationRetention(
  env: Env,
  now = new Date(),
): Promise<EvaluationRetentionCleanupSummary> {
  const nowMs = now.getTime();
  const inputCutoffMs = nowMs - INPUT_ARTIFACT_RETENTION_MS;
  const resultCutoffMs = nowMs - RESULT_ARTIFACT_RETENTION_MS;
  const cacheCutoffMs = nowMs - CACHE_ARTIFACT_RETENTION_MS;
  const metadataCutoffIso = new Date(resultCutoffMs).toISOString();

  const staleJobsFailed = await failStaleActiveJobs(
    env,
    new Date(inputCutoffMs).toISOString(),
    now.toISOString(),
  );
  const inputArtifactsDeleted = await deleteExpiredObjects(
    env,
    "input/evaluations/",
    inputCutoffMs,
  );
  const inputBundleArtifactsDeleted = await deleteExpiredInputBundleArtifacts(
    env,
    inputCutoffMs,
    now.toISOString(),
  );
  const chunkResultArtifactsDeleted = await deleteExpiredObjects(
    env,
    "results/evaluations/",
    inputCutoffMs,
    (key) => key.includes("/chunks/"),
  );
  const resultArtifactsDeleted = await deleteExpiredObjects(
    env,
    "results/evaluations/",
    resultCutoffMs,
    (key) => !key.includes("/chunks/"),
  );
  const cacheArtifactsDeleted = await deleteExpiredObjects(env, "cache/", cacheCutoffMs);
  const jobRowsDeleted = await deleteExpiredJobRows(env, metadataCutoffIso);
  const inputArtifactRowsDeleted = await deleteExpiredEvaluationInputArtifactRows(
    env,
    metadataCutoffIso,
  );

  return {
    staleJobsFailed,
    inputArtifactsDeleted,
    inputBundleArtifactsDeleted,
    chunkResultArtifactsDeleted,
    resultArtifactsDeleted,
    cacheArtifactsDeleted,
    jobRowsDeleted,
    inputArtifactRowsDeleted,
  };
}

async function deleteExpiredInputBundleArtifacts(
  env: Env,
  cutoffMs: number,
  deletedAtIso: string,
): Promise<number> {
  let deleted = 0;
  let cursor: string | undefined;
  do {
    const listed = await env.EVALUATION_ARTIFACTS.list({
      prefix: "input/artifacts/",
      cursor,
      limit: 1_000,
    });
    const keys = listed.objects
      .filter((object) => object.uploaded.getTime() < cutoffMs)
      .map((object) => object.key);
    if (keys.length > 0) {
      await env.EVALUATION_ARTIFACTS.delete(keys);
      await markEvaluationInputArtifactsDeletedByKeys({
        env,
        artifactKeys: keys,
        deletedAt: deletedAtIso,
      });
      deleted += keys.length;
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
  return deleted;
}

async function failStaleActiveJobs(
  env: Env,
  activeCutoffIso: string,
  completedAtIso: string,
): Promise<number> {
  await ensureEvaluationSchema(env);
  const result = await env.EVALUATION_DB.prepare(
    `UPDATE evaluations
       SET status = 'failed',
           completed_at = ?,
           error_code = 'evaluation_timeout',
           error_message = 'Evaluation did not complete within the bounded active-processing window.'
       WHERE status IN ('queued', 'running') AND created_at < ?`,
  )
    .bind(completedAtIso, activeCutoffIso)
    .run();
  return Number(result.meta.changes ?? 0);
}

async function deleteExpiredJobRows(env: Env, metadataCutoffIso: string): Promise<number> {
  await ensureEvaluationSchema(env);
  const result = await env.EVALUATION_DB.prepare(
    `DELETE FROM evaluations
     WHERE (completed_at IS NOT NULL AND completed_at < ?)
        OR (completed_at IS NULL AND created_at < ?)`,
  )
    .bind(metadataCutoffIso, metadataCutoffIso)
    .run();
  return Number(result.meta.changes ?? 0);
}

async function deleteExpiredObjects(
  env: Env,
  prefix: string,
  cutoffMs: number,
  keyMatches: (key: string) => boolean = () => true,
): Promise<number> {
  let deleted = 0;
  let cursor: string | undefined;

  do {
    const listed = await env.EVALUATION_ARTIFACTS.list({
      prefix,
      cursor,
      limit: 1_000,
    });
    const keys = listed.objects
      .filter((object) => object.uploaded.getTime() < cutoffMs && keyMatches(object.key))
      .map((object) => object.key);
    if (keys.length > 0) {
      await env.EVALUATION_ARTIFACTS.delete(keys);
      deleted += keys.length;
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);

  return deleted;
}
