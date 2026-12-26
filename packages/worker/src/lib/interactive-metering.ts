import {
  CAPABILITY_REVISION,
  CONTRACT_VERSION,
  INTERACTIVE_CHECK_METERING_REVISION,
  type DetailLevel,
} from "@warpgogol/language-tools";
import { ensureEvaluationSchema } from "./evaluation-store.js";

export type InteractiveCheckMeteringStart = {
  checkId: string;
  tenantScope: string;
  tenantNamespace: string;
  createdAt: string;
  detailLevel: DetailLevel;
  segmentCount: number;
  charCount: number;
  checkedSegmentCount: number;
  checkedCharCount: number;
};

export type InteractiveCheckMeteringSuccess = {
  responseBytes: number;
  findingCount: number;
  backendRequestCount: number;
  backendCharCount: number;
  backendMsTotal: number;
  cacheHitCount: number;
  cacheMissCount: number;
  cacheDisabledCount: number;
  cacheWriteFailureCount: number;
  cacheInvalidArtifactCount: number;
  cacheLookupFailureCount: number;
};

export type InteractiveCheckUsageSummary = {
  requests: number;
  succeeded: number;
  failed: number;
  admittedIncomplete: number;
  segments: number;
  chars: number;
  checkedSegments: number;
  checkedChars: number;
  responseBytes: number;
  findings: number;
  backendRequests: number;
  backendChars: number;
  backendMsTotal: number;
  cacheHits: number;
  cacheMisses: number;
  cacheDisabled: number;
  cacheWriteFailures: number;
  cacheInvalidArtifacts: number;
  cacheLookupFailures: number;
};

export async function startInteractiveCheckMetering(
  env: Env,
  input: Omit<InteractiveCheckMeteringStart, "checkId" | "createdAt">,
): Promise<InteractiveCheckMeteringStart> {
  await ensureEvaluationSchema(env);
  const record: InteractiveCheckMeteringStart = {
    checkId: `chk_${crypto.randomUUID()}`,
    createdAt: new Date().toISOString(),
    ...input,
  };
  await env.EVALUATION_DB.prepare(
    `INSERT INTO interactive_check_metering (
      check_id, tenant_scope, tenant_namespace, status, created_at,
      metering_revision, contract_version, capability_revision, detail_level,
      segment_count, char_count, checked_segment_count, checked_char_count
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      record.checkId,
      record.tenantScope,
      record.tenantNamespace,
      "admitted",
      record.createdAt,
      INTERACTIVE_CHECK_METERING_REVISION,
      CONTRACT_VERSION,
      CAPABILITY_REVISION,
      record.detailLevel,
      record.segmentCount,
      record.charCount,
      record.checkedSegmentCount,
      record.checkedCharCount,
    )
    .run();
  return record;
}

export async function completeInteractiveCheckMetering(
  env: Env,
  options: {
    checkId: string;
    outcome: "succeeded" | "failed";
    errorCode?: string;
    success?: InteractiveCheckMeteringSuccess;
  },
): Promise<void> {
  const success = options.outcome === "succeeded" ? options.success : undefined;
  if (options.outcome === "succeeded" && !success) {
    throw new Error("successful interactive metering completion requires success counters");
  }
  const result = await env.EVALUATION_DB.prepare(
    `UPDATE interactive_check_metering
        SET status = ?,
            completed_at = ?,
            response_bytes = ?,
            finding_count = ?,
            backend_request_count = ?,
            backend_char_count = ?,
            backend_ms_total = ?,
            cache_hit_count = ?,
            cache_miss_count = ?,
            cache_disabled_count = ?,
            cache_write_failure_count = ?,
            cache_invalid_artifact_count = ?,
            cache_lookup_failure_count = ?,
            error_code = ?
      WHERE check_id = ?`,
  )
    .bind(
      options.outcome,
      new Date().toISOString(),
      success?.responseBytes ?? null,
      success?.findingCount ?? null,
      success?.backendRequestCount ?? null,
      success?.backendCharCount ?? null,
      success?.backendMsTotal ?? null,
      success?.cacheHitCount ?? null,
      success?.cacheMissCount ?? null,
      success?.cacheDisabledCount ?? null,
      success?.cacheWriteFailureCount ?? null,
      success?.cacheInvalidArtifactCount ?? null,
      success?.cacheLookupFailureCount ?? null,
      options.errorCode ?? null,
      options.checkId,
    )
    .run();
  if (Number(result.meta.changes ?? 0) !== 1) {
    throw new Error("interactive metering completion did not update exactly one row");
  }
}

export async function summarizeInteractiveCheckMetering(
  env: Env,
  options: { tenantScope?: string; sinceIso?: string },
): Promise<InteractiveCheckUsageSummary> {
  await ensureEvaluationSchema(env);
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (options.tenantScope) {
    clauses.push("tenant_scope = ?");
    params.push(options.tenantScope);
  }
  if (options.sinceIso) {
    clauses.push("created_at >= ?");
    params.push(options.sinceIso);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const row = await env.EVALUATION_DB.prepare(
    `SELECT
       COUNT(*) AS requests,
       COALESCE(SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END), 0) AS succeeded,
       COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
       COALESCE(SUM(CASE WHEN status = 'admitted' THEN 1 ELSE 0 END), 0) AS admitted_incomplete,
       COALESCE(SUM(segment_count), 0) AS segments,
       COALESCE(SUM(char_count), 0) AS chars,
       COALESCE(SUM(checked_segment_count), 0) AS checked_segments,
       COALESCE(SUM(checked_char_count), 0) AS checked_chars,
       COALESCE(SUM(response_bytes), 0) AS response_bytes,
       COALESCE(SUM(finding_count), 0) AS findings,
       COALESCE(SUM(backend_request_count), 0) AS backend_requests,
       COALESCE(SUM(backend_char_count), 0) AS backend_chars,
       COALESCE(SUM(backend_ms_total), 0) AS backend_ms_total,
       COALESCE(SUM(cache_hit_count), 0) AS cache_hits,
       COALESCE(SUM(cache_miss_count), 0) AS cache_misses,
       COALESCE(SUM(cache_disabled_count), 0) AS cache_disabled,
       COALESCE(SUM(cache_write_failure_count), 0) AS cache_write_failures,
       COALESCE(SUM(cache_invalid_artifact_count), 0) AS cache_invalid_artifacts,
       COALESCE(SUM(cache_lookup_failure_count), 0) AS cache_lookup_failures
     FROM interactive_check_metering
     ${where}`,
  )
    .bind(...params)
    .first<Record<string, number | string | null>>();
  return {
    requests: Number(row?.requests ?? 0),
    succeeded: Number(row?.succeeded ?? 0),
    failed: Number(row?.failed ?? 0),
    admittedIncomplete: Number(row?.admitted_incomplete ?? 0),
    segments: Number(row?.segments ?? 0),
    chars: Number(row?.chars ?? 0),
    checkedSegments: Number(row?.checked_segments ?? 0),
    checkedChars: Number(row?.checked_chars ?? 0),
    responseBytes: Number(row?.response_bytes ?? 0),
    findings: Number(row?.findings ?? 0),
    backendRequests: Number(row?.backend_requests ?? 0),
    backendChars: Number(row?.backend_chars ?? 0),
    backendMsTotal: Number(row?.backend_ms_total ?? 0),
    cacheHits: Number(row?.cache_hits ?? 0),
    cacheMisses: Number(row?.cache_misses ?? 0),
    cacheDisabled: Number(row?.cache_disabled ?? 0),
    cacheWriteFailures: Number(row?.cache_write_failures ?? 0),
    cacheInvalidArtifacts: Number(row?.cache_invalid_artifacts ?? 0),
    cacheLookupFailures: Number(row?.cache_lookup_failures ?? 0),
  };
}

export async function deleteExpiredInteractiveCheckMeteringRows(
  env: Env,
  meteringCutoffIso: string,
): Promise<number> {
  await ensureEvaluationSchema(env);
  const result = await env.EVALUATION_DB.prepare(
    `DELETE FROM interactive_check_metering WHERE created_at < ?`,
  )
    .bind(meteringCutoffIso)
    .run();
  return Number(result.meta.changes ?? 0);
}
