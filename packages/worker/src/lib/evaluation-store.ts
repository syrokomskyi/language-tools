import type { EvaluationStatus } from "@warpgogol/language-tools";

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
  segmentCount: number;
  documentCount: number;
  workflowInstanceId: string;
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
  segment_count: number;
  document_count: number;
  workflow_instance_id: string;
};

let evaluationSchemaReady: Promise<void> | undefined;

export function ensureEvaluationSchema(env: Env): Promise<void> {
  evaluationSchemaReady ??= createEvaluationSchema(env).catch((error) => {
    evaluationSchemaReady = undefined;
    throw error;
  });
  return evaluationSchemaReady;
}

async function createEvaluationSchema(env: Env): Promise<void> {
  await env.EVALUATION_DB.prepare(
    `CREATE TABLE IF NOT EXISTS evaluations (
      evaluation_id TEXT PRIMARY KEY,
      tenant_scope TEXT NOT NULL,
      tenant_namespace TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      detail_level TEXT NOT NULL,
      input_digest TEXT NOT NULL,
      request_digest TEXT,
      idempotency_key TEXT,
      input_artifact_key TEXT NOT NULL,
      result_artifact_key TEXT NOT NULL,
      evidence_ref TEXT,
      verdict_json TEXT,
      error_code TEXT,
      error_message TEXT,
      input_bytes INTEGER NOT NULL,
      segment_count INTEGER NOT NULL,
      document_count INTEGER NOT NULL,
      workflow_instance_id TEXT NOT NULL
    )`,
  ).run();
  await env.EVALUATION_DB.prepare(
    `CREATE UNIQUE INDEX IF NOT EXISTS evaluations_tenant_idempotency
       ON evaluations (tenant_scope, idempotency_key)
       WHERE idempotency_key IS NOT NULL`,
  ).run();
  await env.EVALUATION_DB.prepare(
    `CREATE INDEX IF NOT EXISTS evaluations_tenant_created
       ON evaluations (tenant_scope, created_at)`,
  ).run();
}

export async function insertEvaluationJob(env: Env, job: EvaluationJobRecord): Promise<void> {
  await ensureEvaluationSchema(env);
  await env.EVALUATION_DB.prepare(
    `INSERT INTO evaluations (
      evaluation_id, tenant_scope, tenant_namespace, status, created_at, detail_level,
      input_digest, request_digest, idempotency_key, input_artifact_key, result_artifact_key,
      input_bytes, segment_count, document_count, workflow_instance_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      job.segmentCount,
      job.documentCount,
      job.workflowInstanceId,
    )
    .run();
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
    segmentCount: row.segment_count,
    documentCount: row.document_count,
    workflowInstanceId: row.workflow_instance_id,
  };
}
