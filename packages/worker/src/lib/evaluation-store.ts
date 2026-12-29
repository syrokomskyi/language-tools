import {
  EVALUATION_ADMISSION_LIMITS,
  PRODUCTION_CONTROL_LIMITS,
  type EvaluationStatus,
} from "@warpgogol/language-tools";

export type InsertEvaluationJobResult =
  | { inserted: true }
  | {
      inserted: false;
      scope: "tenant" | "global" | "tenant-hour" | "tenant-day";
      limit:
        | "maxInflightEvaluationsPerTenant"
        | "maxInflightEvaluationsGlobal"
        | "maxEvaluationsPerTenantPerHour"
        | "maxEvaluationsPerTenantPerDay";
      max: number;
      tenantInflight: number;
      globalInflight: number;
      tenantEvaluationsLastHour: number;
      tenantEvaluationsLastDay: number;
    };

export type StaleActiveEvaluationJob = {
  evaluationId: string;
  workflowInstanceId: string;
};

export type EvaluationJobRecord = {
  evaluationId: string;
  tenantScope: string;
  tenantNamespace: string;
  status: EvaluationStatus;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  detailLevel: "minimal" | "standard" | "diagnostic";
  inputDigest: string;
  requestDigest?: string;
  idempotencyKey?: string;
  inputArtifactKey: string;
  resultArtifactKey: string;
  evidenceRef?: string;
  verdictJson?: string;
  errorCode?: string;
  errorMessage?: string;
  inputBytes: number;
  evaluatedUnitCount: number;
  excludedUnitCount: number;
  documentCount: number;
  workflowInstanceId: string;
};

export type EvaluationInputArtifactStatus = "sealed" | "consumed" | "deleted";

export type EvaluationInputArtifactRetentionState = {
  artifactKey: string;
  status: EvaluationInputArtifactStatus;
  expiresAt: string;
  consumedEvaluationId?: string;
  evaluationStatus?: EvaluationStatus;
};

export type EvaluationInputArtifactRecord = {
  artifactId: string;
  tenantScope: string;
  tenantNamespace: string;
  status: EvaluationInputArtifactStatus;
  createdAt: string;
  expiresAt: string;
  deletedAt?: string;
  bundleDigest: string;
  corpusDigest: string;
  policyDigest: string;
  baselineDigest: string;
  requestDigest?: string;
  idempotencyKey?: string;
  artifactKey: string;
  inputBytes: number;
  evaluatedUnitCount: number;
  excludedUnitCount: number;
  documentCount: number;
  charCount: number;
  consumedEvaluationId?: string;
};

type EvaluationInputArtifactRow = {
  artifact_id: string;
  tenant_scope: string;
  tenant_namespace: string;
  status: EvaluationInputArtifactStatus;
  created_at: string;
  expires_at: string;
  deleted_at: string | null;
  bundle_digest: string;
  corpus_digest: string;
  policy_digest: string;
  baseline_digest: string;
  request_digest: string | null;
  idempotency_key: string | null;
  artifact_key: string;
  input_bytes: number;
  evaluated_unit_count: number;
  excluded_unit_count: number;
  document_count: number;
  char_count: number;
  consumed_evaluation_id: string | null;
};

type EvaluationInputArtifactRetentionRow = {
  artifact_key: string;
  status: EvaluationInputArtifactStatus;
  expires_at: string;
  consumed_evaluation_id: string | null;
  evaluation_status: EvaluationStatus | null;
};

type EvaluationRow = {
  evaluation_id: string;
  tenant_scope: string;
  tenant_namespace: string;
  status: EvaluationStatus;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  detail_level: "minimal" | "standard" | "diagnostic";
  input_digest: string;
  request_digest: string | null;
  idempotency_key: string | null;
  input_artifact_key: string;
  result_artifact_key: string;
  evidence_ref: string | null;
  verdict_json: string | null;
  error_code: string | null;
  error_message: string | null;
  input_bytes: number;
  evaluated_unit_count: number;
  excluded_unit_count: number;
  document_count: number;
  workflow_instance_id: string;
};

export const REQUIRED_EVALUATION_MIGRATIONS = [
  "0001_initial_evaluation_schema.sql",
  "0002_interactive_check_metering.sql",
  "0003_semantic_unit_counts.sql",
] as const;

const evaluationSchemaReadyByDatabase = new WeakMap<object, Promise<void>>();

export function ensureEvaluationSchema(env: Env): Promise<void> {
  const database = env.EVALUATION_DB as object;
  let ready = evaluationSchemaReadyByDatabase.get(database);
  if (!ready) {
    ready = assertEvaluationSchemaMigrated(env).catch((error) => {
      evaluationSchemaReadyByDatabase.delete(database);
      throw error;
    });
    evaluationSchemaReadyByDatabase.set(database, ready);
  }
  return ready;
}

async function assertEvaluationSchemaMigrated(env: Env): Promise<void> {
  const placeholders = REQUIRED_EVALUATION_MIGRATIONS.map(() => "?").join(", ");
  let rows: { results: { name: string }[] };
  try {
    rows = await env.EVALUATION_DB.prepare(
      `SELECT name FROM d1_migrations WHERE name IN (${placeholders})`,
    )
      .bind(...REQUIRED_EVALUATION_MIGRATIONS)
      .all<{ name: string }>();
  } catch (cause) {
    throw new Error(
      "Evaluation D1 database is not migrated. Apply the versioned D1 migrations before using the evaluation store.",
      { cause },
    );
  }

  const applied = new Set(rows.results.map((row) => row.name));
  const missing = REQUIRED_EVALUATION_MIGRATIONS.filter((name) => !applied.has(name));
  if (missing.length > 0) {
    throw new Error(
      `Evaluation D1 database is missing required migration(s): ${missing.join(", ")}. Apply the versioned D1 migrations before using the evaluation store.`,
    );
  }
}

export async function insertEvaluationJob(
  env: Env,
  job: EvaluationJobRecord,
): Promise<InsertEvaluationJobResult> {
  await ensureEvaluationSchema(env);
  const createdAtMs = Date.parse(job.createdAt);
  if (!Number.isFinite(createdAtMs)) {
    throw new Error("Evaluation createdAt must be an ISO timestamp.");
  }
  const hourCutoffIso = new Date(createdAtMs - 60 * 60 * 1_000).toISOString();
  const dayCutoffIso = new Date(createdAtMs - 24 * 60 * 60 * 1_000).toISOString();
  const result = await env.EVALUATION_DB.prepare(
    `INSERT INTO evaluations (
      evaluation_id, tenant_scope, tenant_namespace, status, created_at, detail_level,
      input_digest, request_digest, idempotency_key, input_artifact_key, result_artifact_key,
      input_bytes, evaluated_unit_count, excluded_unit_count, document_count, workflow_instance_id
    )
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    WHERE (SELECT COUNT(*)
             FROM evaluations
            WHERE tenant_scope = ? AND status IN ('queued', 'running')) < ?
      AND (SELECT COUNT(*)
             FROM evaluations
            WHERE status IN ('queued', 'running')) < ?
      AND (SELECT COUNT(*)
             FROM evaluations
            WHERE tenant_scope = ? AND created_at >= ?) < ?
      AND (SELECT COUNT(*)
             FROM evaluations
            WHERE tenant_scope = ? AND created_at >= ?) < ?`,
  )
    .bind(
      job.evaluationId,
      job.tenantScope,
      job.tenantNamespace,
      job.status,
      job.createdAt,
      job.detailLevel,
      job.inputDigest,
      job.requestDigest ?? null,
      job.idempotencyKey ?? null,
      job.inputArtifactKey,
      job.resultArtifactKey,
      job.inputBytes,
      job.evaluatedUnitCount,
      job.excludedUnitCount,
      job.documentCount,
      job.workflowInstanceId,
      job.tenantScope,
      EVALUATION_ADMISSION_LIMITS.maxInflightEvaluationsPerTenant,
      EVALUATION_ADMISSION_LIMITS.maxInflightEvaluationsGlobal,
      job.tenantScope,
      hourCutoffIso,
      PRODUCTION_CONTROL_LIMITS.maxEvaluationsPerTenantPerHour,
      job.tenantScope,
      dayCutoffIso,
      PRODUCTION_CONTROL_LIMITS.maxEvaluationsPerTenantPerDay,
    )
    .run();
  if (Number(result.meta.changes ?? 0) === 1) {
    return { inserted: true };
  }

  const counts = await countEvaluationAdmissionState(env, job.tenantScope, createdAtMs);
  const rejection = evaluationAdmissionRejection(counts);
  return {
    inserted: false,
    ...rejection,
    tenantInflight: counts.tenantInflight,
    globalInflight: counts.globalInflight,
    tenantEvaluationsLastHour: counts.tenantEvaluationsLastHour,
    tenantEvaluationsLastDay: counts.tenantEvaluationsLastDay,
  };
}

export type EvaluationAdmissionCounts = {
  tenantInflight: number;
  globalInflight: number;
  tenantEvaluationsLastHour: number;
  tenantEvaluationsLastDay: number;
};

export async function countEvaluationAdmissionState(
  env: Env,
  tenantScope: string,
  nowMs = Date.now(),
): Promise<EvaluationAdmissionCounts> {
  await ensureEvaluationSchema(env);
  const hourCutoffIso = new Date(nowMs - 60 * 60 * 1_000).toISOString();
  const dayCutoffIso = new Date(nowMs - 24 * 60 * 60 * 1_000).toISOString();
  const row = await env.EVALUATION_DB.prepare(
    `SELECT
       COALESCE(SUM(CASE WHEN tenant_scope = ? AND status IN ('queued', 'running') THEN 1 ELSE 0 END), 0) AS tenant_inflight,
       COALESCE(SUM(CASE WHEN status IN ('queued', 'running') THEN 1 ELSE 0 END), 0) AS global_inflight,
       COALESCE(SUM(CASE WHEN tenant_scope = ? AND created_at >= ? THEN 1 ELSE 0 END), 0) AS tenant_last_hour,
       COALESCE(SUM(CASE WHEN tenant_scope = ? AND created_at >= ? THEN 1 ELSE 0 END), 0) AS tenant_last_day
     FROM evaluations`,
  )
    .bind(tenantScope, tenantScope, hourCutoffIso, tenantScope, dayCutoffIso)
    .first<{
      tenant_inflight: number | string;
      global_inflight: number | string;
      tenant_last_hour: number | string;
      tenant_last_day: number | string;
    }>();
  return {
    tenantInflight: Number(row?.tenant_inflight ?? 0),
    globalInflight: Number(row?.global_inflight ?? 0),
    tenantEvaluationsLastHour: Number(row?.tenant_last_hour ?? 0),
    tenantEvaluationsLastDay: Number(row?.tenant_last_day ?? 0),
  };
}

type EvaluationAdmissionRejection = {
  scope: "tenant" | "global" | "tenant-hour" | "tenant-day";
  limit:
    | "maxInflightEvaluationsPerTenant"
    | "maxInflightEvaluationsGlobal"
    | "maxEvaluationsPerTenantPerHour"
    | "maxEvaluationsPerTenantPerDay";
  max: number;
};

function evaluationAdmissionRejection(
  counts: EvaluationAdmissionCounts,
): EvaluationAdmissionRejection {
  if (counts.tenantInflight >= EVALUATION_ADMISSION_LIMITS.maxInflightEvaluationsPerTenant) {
    return {
      scope: "tenant",
      limit: "maxInflightEvaluationsPerTenant",
      max: EVALUATION_ADMISSION_LIMITS.maxInflightEvaluationsPerTenant,
    };
  }
  if (counts.globalInflight >= EVALUATION_ADMISSION_LIMITS.maxInflightEvaluationsGlobal) {
    return {
      scope: "global",
      limit: "maxInflightEvaluationsGlobal",
      max: EVALUATION_ADMISSION_LIMITS.maxInflightEvaluationsGlobal,
    };
  }
  if (counts.tenantEvaluationsLastDay >= PRODUCTION_CONTROL_LIMITS.maxEvaluationsPerTenantPerDay) {
    return {
      scope: "tenant-day",
      limit: "maxEvaluationsPerTenantPerDay",
      max: PRODUCTION_CONTROL_LIMITS.maxEvaluationsPerTenantPerDay,
    };
  }
  if (
    counts.tenantEvaluationsLastHour >= PRODUCTION_CONTROL_LIMITS.maxEvaluationsPerTenantPerHour
  ) {
    return {
      scope: "tenant-hour",
      limit: "maxEvaluationsPerTenantPerHour",
      max: PRODUCTION_CONTROL_LIMITS.maxEvaluationsPerTenantPerHour,
    };
  }
  return {
    scope: "tenant-day",
    limit: "maxEvaluationsPerTenantPerDay",
    max: PRODUCTION_CONTROL_LIMITS.maxEvaluationsPerTenantPerDay,
  };
}

export async function countInflightEvaluations(
  env: Env,
  tenantScope: string,
): Promise<{ tenantInflight: number; globalInflight: number }> {
  const counts = await countEvaluationAdmissionState(env, tenantScope);
  return {
    tenantInflight: counts.tenantInflight,
    globalInflight: counts.globalInflight,
  };
}

export async function getEvaluationJob(
  env: Env,
  tenantScope: string,
  evaluationId: string,
): Promise<EvaluationJobRecord | undefined> {
  await ensureEvaluationSchema(env);
  const row = await env.EVALUATION_DB.prepare(
    `SELECT * FROM evaluations WHERE tenant_scope = ? AND evaluation_id = ?`,
  )
    .bind(tenantScope, evaluationId)
    .first<EvaluationRow>();
  return row ? rowToJob(row) : undefined;
}

export async function getEvaluationJobById(
  env: Env,
  evaluationId: string,
): Promise<EvaluationJobRecord | undefined> {
  await ensureEvaluationSchema(env);
  const row = await env.EVALUATION_DB.prepare(`SELECT * FROM evaluations WHERE evaluation_id = ?`)
    .bind(evaluationId)
    .first<EvaluationRow>();
  return row ? rowToJob(row) : undefined;
}

export async function listEvaluationJobStatuses(
  env: Env,
  evaluationIds: string[],
): Promise<Map<string, EvaluationStatus>> {
  const statuses = new Map<string, EvaluationStatus>();
  if (evaluationIds.length === 0) {
    return statuses;
  }
  await ensureEvaluationSchema(env);
  for (let offset = 0; offset < evaluationIds.length; offset += 100) {
    const batch = evaluationIds.slice(offset, offset + 100);
    const placeholders = batch.map(() => "?").join(", ");
    const rows = await env.EVALUATION_DB.prepare(
      `SELECT evaluation_id, status FROM evaluations WHERE evaluation_id IN (${placeholders})`,
    )
      .bind(...batch)
      .all<{ evaluation_id: string; status: EvaluationStatus }>();
    for (const row of rows.results) {
      statuses.set(row.evaluation_id, row.status);
    }
  }
  return statuses;
}

export async function listStaleActiveEvaluationJobs(
  env: Env,
  activeCutoffIso: string,
): Promise<StaleActiveEvaluationJob[]> {
  await ensureEvaluationSchema(env);
  const rows = await env.EVALUATION_DB.prepare(
    `SELECT evaluation_id, workflow_instance_id
       FROM evaluations
      WHERE status IN ('queued', 'running') AND created_at < ?`,
  )
    .bind(activeCutoffIso)
    .all<{ evaluation_id: string; workflow_instance_id: string }>();
  return rows.results.map((row) => ({
    evaluationId: row.evaluation_id,
    workflowInstanceId: row.workflow_instance_id,
  }));
}

export async function findEvaluationJobByIdempotency(
  env: Env,
  tenantScope: string,
  idempotencyKey: string,
): Promise<EvaluationJobRecord | undefined> {
  await ensureEvaluationSchema(env);
  const row = await env.EVALUATION_DB.prepare(
    `SELECT * FROM evaluations WHERE tenant_scope = ? AND idempotency_key = ? ORDER BY created_at DESC LIMIT 1`,
  )
    .bind(tenantScope, idempotencyKey)
    .first<EvaluationRow>();
  return row ? rowToJob(row) : undefined;
}

export async function markEvaluationRunning(env: Env, evaluationId: string): Promise<void> {
  await ensureEvaluationSchema(env);
  await env.EVALUATION_DB.prepare(
    `UPDATE evaluations SET status = 'running', started_at = ? WHERE evaluation_id = ? AND status = 'queued'`,
  )
    .bind(new Date().toISOString(), evaluationId)
    .run();
}

export async function markEvaluationSucceeded(options: {
  env: Env;
  evaluationId: string;
  evidenceRef: string;
  verdictJson: string;
}): Promise<void> {
  await ensureEvaluationSchema(options.env);
  await options.env.EVALUATION_DB.prepare(
    `UPDATE evaluations
       SET status = 'succeeded', completed_at = ?, evidence_ref = ?, verdict_json = ?, error_code = NULL, error_message = NULL
       WHERE evaluation_id = ? AND status IN ('queued', 'running')`,
  )
    .bind(new Date().toISOString(), options.evidenceRef, options.verdictJson, options.evaluationId)
    .run();
}

export async function markEvaluationFailed(options: {
  env: Env;
  evaluationId: string;
  errorCode: string;
  errorMessage: string;
}): Promise<void> {
  await ensureEvaluationSchema(options.env);
  await options.env.EVALUATION_DB.prepare(
    `UPDATE evaluations
       SET status = 'failed', completed_at = ?, error_code = ?, error_message = ?
       WHERE evaluation_id = ? AND status IN ('queued', 'running')`,
  )
    .bind(
      new Date().toISOString(),
      options.errorCode,
      options.errorMessage.slice(0, 512),
      options.evaluationId,
    )
    .run();
}

export async function insertEvaluationInputArtifact(
  env: Env,
  artifact: EvaluationInputArtifactRecord,
): Promise<void> {
  await ensureEvaluationSchema(env);
  await env.EVALUATION_DB.prepare(
    `INSERT INTO evaluation_input_artifacts (
      artifact_id, tenant_scope, tenant_namespace, status, created_at, expires_at,
      bundle_digest, corpus_digest, policy_digest, baseline_digest, request_digest,
      idempotency_key, artifact_key, input_bytes, evaluated_unit_count, excluded_unit_count, document_count, char_count
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      artifact.artifactId,
      artifact.tenantScope,
      artifact.tenantNamespace,
      artifact.status,
      artifact.createdAt,
      artifact.expiresAt,
      artifact.bundleDigest,
      artifact.corpusDigest,
      artifact.policyDigest,
      artifact.baselineDigest,
      artifact.requestDigest ?? null,
      artifact.idempotencyKey ?? null,
      artifact.artifactKey,
      artifact.inputBytes,
      artifact.evaluatedUnitCount,
      artifact.excludedUnitCount,
      artifact.documentCount,
      artifact.charCount,
    )
    .run();
}

export async function getEvaluationInputArtifact(
  env: Env,
  tenantScope: string,
  artifactId: string,
): Promise<EvaluationInputArtifactRecord | undefined> {
  await ensureEvaluationSchema(env);
  const row = await env.EVALUATION_DB.prepare(
    `SELECT * FROM evaluation_input_artifacts WHERE tenant_scope = ? AND artifact_id = ?`,
  )
    .bind(tenantScope, artifactId)
    .first<EvaluationInputArtifactRow>();
  return row ? rowToInputArtifact(row) : undefined;
}

export async function findEvaluationInputArtifactByIdempotency(
  env: Env,
  tenantScope: string,
  idempotencyKey: string,
): Promise<EvaluationInputArtifactRecord | undefined> {
  await ensureEvaluationSchema(env);
  const row = await env.EVALUATION_DB.prepare(
    `SELECT * FROM evaluation_input_artifacts
       WHERE tenant_scope = ? AND idempotency_key = ?
       ORDER BY created_at DESC LIMIT 1`,
  )
    .bind(tenantScope, idempotencyKey)
    .first<EvaluationInputArtifactRow>();
  return row ? rowToInputArtifact(row) : undefined;
}

export async function reserveEvaluationInputArtifact(options: {
  env: Env;
  tenantScope: string;
  artifactId: string;
  bundleDigest: string;
  evaluationId: string;
  nowIso: string;
}): Promise<boolean> {
  await ensureEvaluationSchema(options.env);
  const result = await options.env.EVALUATION_DB.prepare(
    `UPDATE evaluation_input_artifacts
       SET status = 'consumed', consumed_evaluation_id = ?
       WHERE artifact_id = ?
         AND tenant_scope = ?
         AND bundle_digest = ?
         AND status = 'sealed'
         AND expires_at > ?`,
  )
    .bind(
      options.evaluationId,
      options.artifactId,
      options.tenantScope,
      options.bundleDigest,
      options.nowIso,
    )
    .run();
  return Number(result.meta.changes ?? 0) === 1;
}

export async function releaseEvaluationInputArtifactReservation(options: {
  env: Env;
  tenantScope: string;
  artifactId: string;
  evaluationId: string;
}): Promise<void> {
  await ensureEvaluationSchema(options.env);
  await options.env.EVALUATION_DB.prepare(
    `UPDATE evaluation_input_artifacts
       SET status = 'sealed', consumed_evaluation_id = NULL
       WHERE artifact_id = ?
         AND tenant_scope = ?
         AND status = 'consumed'
         AND consumed_evaluation_id = ?`,
  )
    .bind(options.artifactId, options.tenantScope, options.evaluationId)
    .run();
}

export async function markEvaluationInputArtifactDeleted(options: {
  env: Env;
  artifactId: string;
  deletedAt: string;
}): Promise<void> {
  await ensureEvaluationSchema(options.env);
  await options.env.EVALUATION_DB.prepare(
    `UPDATE evaluation_input_artifacts
       SET status = CASE WHEN status = 'sealed' THEN 'deleted' ELSE status END,
           deleted_at = ?
       WHERE artifact_id = ? AND status != 'deleted'`,
  )
    .bind(options.deletedAt, options.artifactId)
    .run();
}

export async function markEvaluationInputArtifactsDeletedByKeys(options: {
  env: Env;
  artifactKeys: string[];
  deletedAt: string;
}): Promise<number> {
  if (options.artifactKeys.length === 0) {
    return 0;
  }
  await ensureEvaluationSchema(options.env);
  let changed = 0;
  for (let offset = 0; offset < options.artifactKeys.length; offset += 100) {
    const batch = options.artifactKeys.slice(offset, offset + 100);
    const placeholders = batch.map(() => "?").join(", ");
    const result = await options.env.EVALUATION_DB.prepare(
      `UPDATE evaluation_input_artifacts
         SET status = CASE WHEN status = 'sealed' THEN 'deleted' ELSE status END,
             deleted_at = ?
         WHERE artifact_key IN (${placeholders}) AND status != 'deleted'`,
    )
      .bind(options.deletedAt, ...batch)
      .run();
    changed += Number(result.meta.changes ?? 0);
  }
  return changed;
}

export async function listEvaluationInputArtifactRetentionStates(
  env: Env,
  artifactKeys: string[],
): Promise<Map<string, EvaluationInputArtifactRetentionState>> {
  const states = new Map<string, EvaluationInputArtifactRetentionState>();
  if (artifactKeys.length === 0) {
    return states;
  }
  await ensureEvaluationSchema(env);
  for (let offset = 0; offset < artifactKeys.length; offset += 100) {
    const batch = artifactKeys.slice(offset, offset + 100);
    const placeholders = batch.map(() => "?").join(", ");
    const rows = await env.EVALUATION_DB.prepare(
      `SELECT artifact.artifact_key,
              artifact.status,
              artifact.expires_at,
              artifact.consumed_evaluation_id,
              evaluation.status AS evaluation_status
         FROM evaluation_input_artifacts artifact
         LEFT JOIN evaluations evaluation
           ON evaluation.evaluation_id = artifact.consumed_evaluation_id
        WHERE artifact.artifact_key IN (${placeholders})`,
    )
      .bind(...batch)
      .all<EvaluationInputArtifactRetentionRow>();
    for (const row of rows.results) {
      states.set(row.artifact_key, {
        artifactKey: row.artifact_key,
        status: row.status,
        expiresAt: row.expires_at,
        ...(row.consumed_evaluation_id ? { consumedEvaluationId: row.consumed_evaluation_id } : {}),
        ...(row.evaluation_status ? { evaluationStatus: row.evaluation_status } : {}),
      });
    }
  }
  return states;
}

export async function deleteExpiredEvaluationInputArtifactRows(
  env: Env,
  metadataCutoffIso: string,
): Promise<number> {
  await ensureEvaluationSchema(env);
  const result = await env.EVALUATION_DB.prepare(
    `DELETE FROM evaluation_input_artifacts WHERE created_at < ?`,
  )
    .bind(metadataCutoffIso)
    .run();
  return Number(result.meta.changes ?? 0);
}

export async function putJsonArtifact(
  env: Env,
  key: string,
  value: unknown,
): Promise<{ bytes: number; sha256: string }> {
  const text = JSON.stringify(value);
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const sha256 = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  await env.EVALUATION_ARTIFACTS.put(key, bytes, {
    httpMetadata: {
      contentType: "application/json; charset=utf-8",
    },
    customMetadata: {
      sha256,
      schema: artifactSchema(value),
    },
  });
  return { bytes: bytes.byteLength, sha256 };
}

export async function readJsonArtifact(env: Env, key: string): Promise<unknown | undefined> {
  const object = await env.EVALUATION_ARTIFACTS.get(key);
  if (!object) {
    return undefined;
  }
  return object.json();
}

export async function deleteArtifact(env: Env, key: string): Promise<void> {
  await env.EVALUATION_ARTIFACTS.delete(key);
}

export async function deleteArtifactsByPrefix(env: Env, prefix: string): Promise<number> {
  let deleted = 0;
  let cursor: string | undefined;
  do {
    const listed = await env.EVALUATION_ARTIFACTS.list({
      prefix,
      cursor,
      limit: 1_000,
    });
    const keys = listed.objects.map((object) => object.key);
    if (keys.length > 0) {
      await env.EVALUATION_ARTIFACTS.delete(keys);
      deleted += keys.length;
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
  return deleted;
}

function artifactSchema(value: unknown): string {
  if (value && typeof value === "object" && "schema" in value) {
    const schema = (value as { schema?: unknown }).schema;
    return typeof schema === "string" ? schema.slice(0, 256) : "unknown";
  }
  return "unknown";
}

function rowToInputArtifact(row: EvaluationInputArtifactRow): EvaluationInputArtifactRecord {
  return {
    artifactId: row.artifact_id,
    tenantScope: row.tenant_scope,
    tenantNamespace: row.tenant_namespace,
    status: row.status,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    ...(row.deleted_at ? { deletedAt: row.deleted_at } : {}),
    bundleDigest: row.bundle_digest,
    corpusDigest: row.corpus_digest,
    policyDigest: row.policy_digest,
    baselineDigest: row.baseline_digest,
    ...(row.request_digest ? { requestDigest: row.request_digest } : {}),
    ...(row.idempotency_key ? { idempotencyKey: row.idempotency_key } : {}),
    artifactKey: row.artifact_key,
    inputBytes: row.input_bytes,
    evaluatedUnitCount: row.evaluated_unit_count,
    excludedUnitCount: row.excluded_unit_count,
    documentCount: row.document_count,
    charCount: row.char_count,
    ...(row.consumed_evaluation_id ? { consumedEvaluationId: row.consumed_evaluation_id } : {}),
  };
}

function rowToJob(row: EvaluationRow): EvaluationJobRecord {
  return {
    evaluationId: row.evaluation_id,
    tenantScope: row.tenant_scope,
    tenantNamespace: row.tenant_namespace,
    status: row.status,
    createdAt: row.created_at,
    ...(row.started_at ? { startedAt: row.started_at } : {}),
    ...(row.completed_at ? { completedAt: row.completed_at } : {}),
    detailLevel: row.detail_level,
    inputDigest: row.input_digest,
    ...(row.request_digest ? { requestDigest: row.request_digest } : {}),
    ...(row.idempotency_key ? { idempotencyKey: row.idempotency_key } : {}),
    inputArtifactKey: row.input_artifact_key,
    resultArtifactKey: row.result_artifact_key,
    ...(row.evidence_ref ? { evidenceRef: row.evidence_ref } : {}),
    ...(row.verdict_json ? { verdictJson: row.verdict_json } : {}),
    ...(row.error_code ? { errorCode: row.error_code } : {}),
    ...(row.error_message ? { errorMessage: row.error_message } : {}),
    inputBytes: row.input_bytes,
    evaluatedUnitCount: row.evaluated_unit_count,
    excludedUnitCount: row.excluded_unit_count,
    documentCount: row.document_count,
    workflowInstanceId: row.workflow_instance_id,
  };
}
