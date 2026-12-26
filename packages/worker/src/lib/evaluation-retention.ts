import {
  INTERACTIVE_CHECK_METERING_RETENTION_MS,
  type EvaluationStatus,
} from "@warpgogol/language-tools";
import { cleanupOrphanCacheArtifacts } from "./cache-lifecycle.js";
import { CACHE_ORPHAN_GRACE_MS } from "./cache-lifecycle.js";
import { deleteExpiredInteractiveCheckMeteringRows } from "./interactive-metering.js";
import {
  deleteExpiredEvaluationInputArtifactRows,
  ensureEvaluationSchema,
  listEvaluationInputArtifactRetentionStates,
  listEvaluationJobStatuses,
  listStaleActiveEvaluationJobs,
  markEvaluationInputArtifactsDeletedByKeys,
  type EvaluationInputArtifactRetentionState,
} from "./evaluation-store.js";

const DAY_MS = 24 * 60 * 60 * 1_000;
export const INPUT_ARTIFACT_RETENTION_MS = DAY_MS;
export const RESULT_ARTIFACT_RETENTION_MS = 365 * DAY_MS;
export const CACHE_ARTIFACT_RETENTION_MS = 365 * DAY_MS;
export const CACHE_ORPHAN_GRACE_MS_DEFAULT = CACHE_ORPHAN_GRACE_MS;

export type EvaluationRetentionPolicy = {
  inputArtifactMs: number;
  resultArtifactMs: number;
  cacheArtifactMs: number;
  cacheOrphanGraceMs: number;
};

export function evaluationRetentionPolicy(env: {
  LANGUAGE_TOOLS_DEV_INPUT_ARTIFACT_RETENTION_MS?: string;
  LANGUAGE_TOOLS_DEV_RESULT_ARTIFACT_RETENTION_MS?: string;
  LANGUAGE_TOOLS_DEV_CACHE_ARTIFACT_RETENTION_MS?: string;
  LANGUAGE_TOOLS_DEV_CACHE_ORPHAN_GRACE_MS?: string;
}): EvaluationRetentionPolicy {
  return {
    inputArtifactMs: shortenedDevRetentionMs(
      env.LANGUAGE_TOOLS_DEV_INPUT_ARTIFACT_RETENTION_MS,
      INPUT_ARTIFACT_RETENTION_MS,
      "LANGUAGE_TOOLS_DEV_INPUT_ARTIFACT_RETENTION_MS",
    ),
    resultArtifactMs: shortenedDevRetentionMs(
      env.LANGUAGE_TOOLS_DEV_RESULT_ARTIFACT_RETENTION_MS,
      RESULT_ARTIFACT_RETENTION_MS,
      "LANGUAGE_TOOLS_DEV_RESULT_ARTIFACT_RETENTION_MS",
    ),
    cacheArtifactMs: shortenedDevRetentionMs(
      env.LANGUAGE_TOOLS_DEV_CACHE_ARTIFACT_RETENTION_MS,
      CACHE_ARTIFACT_RETENTION_MS,
      "LANGUAGE_TOOLS_DEV_CACHE_ARTIFACT_RETENTION_MS",
    ),
    cacheOrphanGraceMs: shortenedDevRetentionMs(
      env.LANGUAGE_TOOLS_DEV_CACHE_ORPHAN_GRACE_MS,
      CACHE_ORPHAN_GRACE_MS_DEFAULT,
      "LANGUAGE_TOOLS_DEV_CACHE_ORPHAN_GRACE_MS",
    ),
  };
}

function shortenedDevRetentionMs(
  value: string | undefined,
  defaultMs: number,
  name: string,
): number {
  if (value === undefined || value === "") {
    return defaultMs;
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer number of milliseconds.`);
  }
  if (parsed > defaultMs) {
    throw new Error(`${name} may only shorten the default retention window in non-production.`);
  }
  return parsed;
}

export type EvaluationRetentionCleanupSummary = {
  staleJobsFailed: number;
  inputArtifactsDeleted: number;
  inputBundleArtifactsDeleted: number;
  chunkResultArtifactsDeleted: number;
  resultArtifactsDeleted: number;
  cacheArtifactsDeleted: number;
  cacheOrphanCandidates: number;
  cacheOrphansCurrent: number;
  cacheOrphansDeleted: number;
  cacheOrphansUnknown: number;
  jobRowsDeleted: number;
  inputArtifactRowsDeleted: number;
  interactiveMeteringRowsDeleted: number;
};

export async function cleanupEvaluationRetention(
  env: Env,
  now = new Date(),
  ctx?: ExecutionContext,
): Promise<EvaluationRetentionCleanupSummary> {
  const retention = evaluationRetentionPolicy(env);
  const nowMs = now.getTime();
  const inputCutoffMs = nowMs - retention.inputArtifactMs;
  const resultCutoffMs = nowMs - retention.resultArtifactMs;
  const cacheCutoffMs = nowMs - retention.cacheArtifactMs;
  const metadataCutoffIso = new Date(resultCutoffMs).toISOString();
  const interactiveMeteringCutoffIso = new Date(
    nowMs - INTERACTIVE_CHECK_METERING_RETENTION_MS,
  ).toISOString();

  const staleJobsFailed = await failStaleActiveJobs(
    env,
    new Date(inputCutoffMs).toISOString(),
    now.toISOString(),
    ctx,
  );
  const inputArtifactsDeleted = await deleteExpiredEvaluationInputObjects(env, inputCutoffMs);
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
  const cacheOrphans = await cleanupOrphanCacheArtifacts(env.EVALUATION_ARTIFACTS, {
    graceMs: retention.cacheOrphanGraceMs,
  });
  const jobRowsDeleted = await deleteExpiredJobRows(env, metadataCutoffIso);
  const inputArtifactRowsDeleted = await deleteExpiredEvaluationInputArtifactRows(
    env,
    metadataCutoffIso,
  );
  const interactiveMeteringRowsDeleted = await deleteExpiredInteractiveCheckMeteringRows(
    env,
    interactiveMeteringCutoffIso,
  );

  return {
    staleJobsFailed,
    inputArtifactsDeleted,
    inputBundleArtifactsDeleted,
    chunkResultArtifactsDeleted,
    resultArtifactsDeleted,
    cacheArtifactsDeleted,
    cacheOrphanCandidates: cacheOrphans.candidateObjects,
    cacheOrphansCurrent: cacheOrphans.classifiedCurrent,
    cacheOrphansDeleted: cacheOrphans.deletedObjects,
    cacheOrphansUnknown: cacheOrphans.classifiedUnknown,
    jobRowsDeleted,
    inputArtifactRowsDeleted,
    interactiveMeteringRowsDeleted,
  };
}

async function deleteExpiredEvaluationInputObjects(env: Env, cutoffMs: number): Promise<number> {
  let deleted = 0;
  let cursor: string | undefined;
  do {
    const listed = await env.EVALUATION_ARTIFACTS.list({
      prefix: "input/evaluations/",
      cursor,
      limit: 1_000,
    });
    const keys = listed.objects
      .filter((object) => object.uploaded.getTime() < cutoffMs)
      .map((object) => object.key);
    if (keys.length > 0) {
      const evaluationIds = [
        ...new Set(
          keys
            .map((key) => evaluationIdFromInputObjectKey(key))
            .filter((value): value is string => value !== undefined),
        ),
      ];
      const statuses = await listEvaluationJobStatuses(env, evaluationIds);
      const deletableKeys = keys.filter((key) =>
        evaluationEphemeralInputObjectDeletable(
          statuses.get(evaluationIdFromInputObjectKey(key) ?? ""),
        ),
      );
      if (deletableKeys.length > 0) {
        await env.EVALUATION_ARTIFACTS.delete(deletableKeys);
        deleted += deletableKeys.length;
      }
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
  return deleted;
}

function evaluationIdFromInputObjectKey(key: string): string | undefined {
  return /^input\/evaluations\/([^/]+)\//.exec(key)?.[1];
}

export function evaluationEphemeralInputObjectDeletable(
  status: EvaluationStatus | undefined,
): boolean {
  return status !== "queued" && status !== "running";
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
      const states = await listEvaluationInputArtifactRetentionStates(env, keys);
      const deletableKeys = keys.filter((key) =>
        evaluationInputArtifactObjectDeletable(states.get(key), deletedAtIso),
      );
      if (deletableKeys.length > 0) {
        await env.EVALUATION_ARTIFACTS.delete(deletableKeys);
        await markEvaluationInputArtifactsDeletedByKeys({
          env,
          artifactKeys: deletableKeys,
          deletedAt: deletedAtIso,
        });
        deleted += deletableKeys.length;
      }
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
  return deleted;
}

export function evaluationInputArtifactObjectDeletable(
  state: EvaluationInputArtifactRetentionState | undefined,
  nowIso: string,
): boolean {
  if (!state) {
    return true;
  }
  if (state.status === "sealed") {
    return state.expiresAt <= nowIso;
  }
  if (state.status === "deleted") {
    return true;
  }
  return state.evaluationStatus !== "queued" && state.evaluationStatus !== "running";
}

async function failStaleActiveJobs(
  env: Env,
  activeCutoffIso: string,
  completedAtIso: string,
  ctx?: ExecutionContext,
): Promise<number> {
  await ensureEvaluationSchema(env);
  const staleJobs = await listStaleActiveEvaluationJobs(env, activeCutoffIso);
  if (ctx) {
    for (const job of staleJobs) {
      await (async () => {
        const instance = await ctx.exports.EvaluationWorkflow.get(job.workflowInstanceId);
        await instance.terminate();
      })().catch(() => undefined);
    }
  }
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
