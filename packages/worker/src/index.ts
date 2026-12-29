import {
  CAPABILITY_REVISION,
  EVALUATION_LIMITS,
  RESULT_BYTE_LIMITS,
  PRODUCTION_CONTROL_POLICY_REVISION,
  SYNC_CHECK_LIMITS,
  computeCapabilityCompositionDigest,
  evaluationResultResponseSchema,
  validateAnalysisProfileMatrix,
  type EvaluationCreateRequest,
  type EvaluationInputArtifactCreateRequest,
} from "@warpgogol/language-tools";
import type { LanguageToolBackendProbe } from "./durable-object.js";
import { authenticateServiceConsumer } from "./lib/access.js";
import { readBoundedJsonText } from "./lib/bounded-body.js";
import { capabilitiesDocument } from "./lib/capabilities.js";
import { executeCheck, parseCheckRequest } from "./lib/check.js";
import { canonicalJson, sha256Hex } from "./lib/evaluation-crypto.js";
import { encryptEvaluationInputBundle } from "./lib/evaluation-chunks.js";
import {
  parseEvaluationCreateRequest,
  parseEvaluationInputArtifactCreateRequest,
  summarizeEvaluationInputBundle,
} from "./lib/evaluation-engine.js";
import {
  cleanupEvaluationRetention,
  evaluationRetentionPolicy,
} from "./lib/evaluation-retention.js";
import {
  deleteArtifact,
  deleteArtifactsByPrefix,
  findEvaluationInputArtifactByIdempotency,
  findEvaluationJobByIdempotency,
  getEvaluationInputArtifact,
  getEvaluationJobById,
  insertEvaluationInputArtifact,
  insertEvaluationJob,
  markEvaluationFailed,
  markEvaluationInputArtifactDeleted,
  putJsonArtifact,
  readJsonArtifact,
  releaseEvaluationInputArtifactReservation,
  reserveEvaluationInputArtifact,
  type EvaluationInputArtifactRecord,
  type EvaluationJobRecord,
} from "./lib/evaluation-store.js";
import { landingResponse } from "./lib/landing.js";
import { enforceJsonByteLimit } from "./lib/output-bytes.js";
import { disposeRpcValue, withTimeout } from "./lib/rpc.js";
import {
  errorResponse,
  internalErrorResponse,
  jsonResponse,
  serviceError,
  ServiceError,
} from "./lib/service-error.js";

export { LanguageToolBackend } from "./durable-object.js";
export { EvaluationWorkflow } from "./workflow.js";

// Matrix inventory-digest validation is the worker startup gate: a deployed
// isolate whose audited inventory diverges from the matrix backendAudit digest
// rejects module evaluation here, before capabilities or analysis can be
// served, rather than surfacing as a first-request runtime failure.
await validateAnalysisProfileMatrix();

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const traceId = crypto.randomUUID();
    try {
      return await routeRequest(request, env, ctx, traceId);
    } catch (error) {
      if (error instanceof ServiceError) {
        return errorResponse(error, traceId);
      }
      console.error("Unhandled Language Tools request failure", { traceId });
      return internalErrorResponse(traceId);
    }
  },

  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      cleanupEvaluationRetention(env, new Date(), ctx)
        .then((summary) => {
          console.log("Evaluation retention cleanup completed", summary);
        })
        .catch(() => {
          console.error("Evaluation retention cleanup failed");
        }),
    );
  },
} satisfies ExportedHandler<Env>;

async function routeRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  _traceId: string,
): Promise<Response> {
  const url = new URL(request.url);

  if (url.pathname === "/" && request.method === "GET") {
    return landingResponse();
  }

  if (!url.pathname.startsWith("/v1/")) {
    throw serviceError(404, "not_found", "The requested Language Tools resource does not exist.");
  }

  const consumer = await authenticateServiceConsumer(request, env, ctx);

  if (url.pathname === "/v1/health") {
    requireMethod(request, "GET");
    return jsonResponse(await healthDocument(env, ctx));
  }

  if (url.pathname === "/v1/capabilities") {
    requireMethod(request, "GET");
    return jsonResponse(await capabilitiesDocument());
  }

  if (url.pathname === "/v1/check") {
    requireMethod(request, "POST");
    if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
      throw serviceError(
        415,
        "unsupported_media_type",
        "POST /v1/check requires application/json.",
      );
    }
    const bodyText = await readBoundedJsonText(request, SYNC_CHECK_LIMITS.maxPayloadBytes);
    const checkRequest = parseCheckRequest(bodyText);
    const response = await executeCheck({
      request: checkRequest,
      accessConsumerId: consumer.accessConsumerId,
      ctx,
      env,
    });
    return jsonResponse(response);
  }

  if (url.pathname === "/v1/evaluation-input-artifacts") {
    requireMethod(request, "POST");
    if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
      throw serviceError(
        415,
        "unsupported_media_type",
        "POST /v1/evaluation-input-artifacts requires application/json.",
      );
    }
    const bodyText = await readBoundedJsonText(request, EVALUATION_LIMITS.maxPayloadBytes);
    const artifactRequest = parseEvaluationInputArtifactCreateRequest(bodyText);
    const created = await createEvaluationInputArtifact({
      request: artifactRequest,
      accessConsumerId: consumer.accessConsumerId,
      env,
    });
    return jsonResponse(created.body, created.status);
  }

  if (url.pathname === "/v1/evaluations") {
    requireMethod(request, "POST");
    if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
      throw serviceError(
        415,
        "unsupported_media_type",
        "POST /v1/evaluations requires application/json.",
      );
    }
    const bodyText = await readBoundedJsonText(request, EVALUATION_LIMITS.maxPayloadBytes);
    const evaluationRequest = parseEvaluationCreateRequest(bodyText);
    const created = await createEvaluation({
      request: evaluationRequest,
      accessConsumerId: consumer.accessConsumerId,
      origin: new URL(request.url).origin,
      env,
      ctx,
    });
    return jsonResponse(created.body, created.status);
  }

  if (url.pathname.startsWith("/v1/evaluations/")) {
    requireMethod(request, "GET");
    const evaluationId = decodeURIComponent(url.pathname.slice("/v1/evaluations/".length));
    if (!evaluationId || evaluationId.includes("/")) {
      throw serviceError(404, "not_found", "The requested evaluation does not exist.");
    }
    const response = await evaluationResult({
      evaluationId,
      accessConsumerId: consumer.accessConsumerId,
      env,
    });
    return jsonResponse(response);
  }

  throw serviceError(404, "not_found", "The requested Language Tools resource does not exist.");
}

async function createEvaluationInputArtifact(options: {
  request: EvaluationInputArtifactCreateRequest;
  accessConsumerId: string;
  env: Env;
}): Promise<{ status: number; body: unknown }> {
  const tenantScope = `${options.accessConsumerId}\u001f${options.request.tenantNamespace}`;
  const summary = await summarizeEvaluationInputBundle(options.request.inputBundle);
  const requestDigest = `sha256:${await sha256Hex(
    canonicalJson({
      schema: options.request.schema,
      tenantNamespace: options.request.tenantNamespace,
      inputBundleDigest: summary.digests.bundle,
      client: options.request.client,
      idempotencyKey: options.request.idempotencyKey,
    }),
  )}`;

  if (options.request.idempotencyKey) {
    const existing = await findEvaluationInputArtifactByIdempotency(
      options.env,
      tenantScope,
      options.request.idempotencyKey,
    );
    if (existing) {
      if (existing.requestDigest !== requestDigest) {
        throw serviceError(
          409,
          "idempotency_conflict",
          "The idempotency key was already used with a different evaluation input artifact request.",
          false,
        );
      }
      return {
        status: 200,
        body: evaluationInputArtifactCreatedBody(existing),
      };
    }
  }

  const artifactId = `inb_${crypto.randomUUID()}`;
  const nowMs = Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(
    nowMs + evaluationRetentionPolicy(options.env).inputArtifactMs,
  ).toISOString();
  const artifactKey = `input/artifacts/${artifactId}.encrypted.json`;
  const envelope = await encryptEvaluationInputBundle({
    bundle: options.request.inputBundle,
    artifactId,
    bundleDigest: summary.digests.bundle,
    kekMaterial: options.env.LANGUAGE_TOOLS_INPUT_KEK,
  });
  await putJsonArtifact(options.env, artifactKey, envelope);
  const artifact: EvaluationInputArtifactRecord = {
    artifactId,
    tenantScope,
    tenantNamespace: options.request.tenantNamespace,
    status: "sealed",
    createdAt,
    expiresAt,
    bundleDigest: summary.digests.bundle,
    corpusDigest: summary.digests.corpus,
    policyDigest: summary.digests.policy,
    baselineDigest: summary.digests.baseline,
    requestDigest,
    ...(options.request.idempotencyKey ? { idempotencyKey: options.request.idempotencyKey } : {}),
    artifactKey,
    inputBytes: summary.inputBytes,
    evaluatedUnitCount: summary.counts.evaluatedUnits,
    excludedUnitCount: summary.counts.excludedUnits,
    documentCount: summary.counts.documents,
    charCount: summary.counts.chars,
  };

  try {
    await insertEvaluationInputArtifact(options.env, artifact);
  } catch (error) {
    await deleteArtifact(options.env, artifactKey).catch(() => undefined);
    if (options.request.idempotencyKey) {
      const existing = await findEvaluationInputArtifactByIdempotency(
        options.env,
        tenantScope,
        options.request.idempotencyKey,
      );
      if (existing) {
        if (existing.requestDigest === requestDigest) {
          return {
            status: 200,
            body: evaluationInputArtifactCreatedBody(existing),
          };
        }
        throw serviceError(
          409,
          "idempotency_conflict",
          "The idempotency key was already used with a different evaluation input artifact request.",
          false,
        );
      }
    }
    throw error;
  }

  return {
    status: 201,
    body: evaluationInputArtifactCreatedBody(artifact),
  };
}

function evaluationInputArtifactCreatedBody(artifact: EvaluationInputArtifactRecord) {
  return {
    schema: "language-tools/evaluation-input-artifact-created@2" as const,
    artifactId: artifact.artifactId,
    tenantNamespace: artifact.tenantNamespace,
    createdAt: artifact.createdAt,
    expiresAt: artifact.expiresAt,
    inputBundleRef: {
      artifactId: artifact.artifactId,
      bundleDigest: artifact.bundleDigest,
    },
    inputDigests: {
      bundle: artifact.bundleDigest,
      corpus: artifact.corpusDigest,
      policy: artifact.policyDigest,
      baseline: artifact.baselineDigest,
    },
    counts: {
      documents: artifact.documentCount,
      evaluatedUnits: artifact.evaluatedUnitCount,
      excludedUnits: artifact.excludedUnitCount,
      chars: artifact.charCount,
    },
    inputBytes: artifact.inputBytes,
  };
}

async function createEvaluation(options: {
  request: EvaluationCreateRequest;
  accessConsumerId: string;
  origin: string;
  env: Env;
  ctx: ExecutionContext;
}): Promise<{ status: number; body: unknown }> {
  const tenantScope = `${options.accessConsumerId}\u001f${options.request.tenantNamespace}`;
  const inlineSummary = options.request.inputBundle
    ? await summarizeEvaluationInputBundle(options.request.inputBundle)
    : undefined;
  const inputDigest = inlineSummary?.digests.bundle ?? options.request.inputBundleRef?.bundleDigest;
  if (!inputDigest) {
    throw serviceError(
      400,
      "invalid_request",
      "Exactly one of inputBundle or inputBundleRef is required.",
      false,
    );
  }
  const requestDigest = `sha256:${await sha256Hex(
    canonicalJson({
      schema: options.request.schema,
      tenantNamespace: options.request.tenantNamespace,
      detailLevel: options.request.detailLevel,
      inputBundleDigest: inputDigest,
      capabilityCompositionDigest: await computeCapabilityCompositionDigest(),
      client: options.request.client,
      idempotencyKey: options.request.idempotencyKey,
    }),
  )}`;

  if (options.request.idempotencyKey) {
    const existing = await findEvaluationJobByIdempotency(
      options.env,
      tenantScope,
      options.request.idempotencyKey,
    );
    if (existing) {
      if (existing.requestDigest !== requestDigest) {
        throw serviceError(
          409,
          "idempotency_conflict",
          "The idempotency key was already used with a different evaluation request.",
          false,
        );
      }
      return {
        status: 200,
        body: evaluationCreatedBody(existing, options.origin),
      };
    }
  }

  const evaluationId = `eval_${crypto.randomUUID()}`;
  const inputPrefix = `input/evaluations/${evaluationId}/`;
  const resultChunkPrefix = `results/evaluations/${evaluationId}/chunks/`;
  const resultArtifactKey = `results/evaluations/${evaluationId}.json`;
  let inputArtifactKey: string;
  let inputBytes: number;
  let evaluatedUnitCount: number;
  let excludedUnitCount: number;
  let documentCount: number;
  let artifactRecord: EvaluationInputArtifactRecord | undefined;

  if (options.request.inputBundleRef) {
    artifactRecord = await reserveInputArtifactForEvaluation({
      env: options.env,
      tenantScope,
      reference: options.request.inputBundleRef,
      evaluationId,
    });
    inputArtifactKey = artifactRecord.artifactKey;
    inputBytes = artifactRecord.inputBytes;
    evaluatedUnitCount = artifactRecord.evaluatedUnitCount;
    excludedUnitCount = artifactRecord.excludedUnitCount;
    documentCount = artifactRecord.documentCount;
  } else if (options.request.inputBundle && inlineSummary) {
    inputArtifactKey = `${inputPrefix}bundle.encrypted.json`;
    inputBytes = inlineSummary.inputBytes;
    evaluatedUnitCount = inlineSummary.counts.evaluatedUnits;
    excludedUnitCount = inlineSummary.counts.excludedUnits;
    documentCount = inlineSummary.counts.documents;
    const envelope = await encryptEvaluationInputBundle({
      bundle: options.request.inputBundle,
      artifactId: evaluationId,
      bundleDigest: inputDigest,
      kekMaterial: options.env.LANGUAGE_TOOLS_INPUT_KEK,
    });
    try {
      await putJsonArtifact(options.env, inputArtifactKey, envelope);
    } catch (error) {
      await deleteArtifactsByPrefix(options.env, inputPrefix).catch(() => undefined);
      throw error;
    }
  } else {
    throw serviceError(
      400,
      "invalid_request",
      "Exactly one of inputBundle or inputBundleRef is required.",
      false,
    );
  }

  const job: EvaluationJobRecord = {
    evaluationId,
    tenantScope,
    tenantNamespace: options.request.tenantNamespace,
    status: "queued",
    createdAt: new Date().toISOString(),
    detailLevel: options.request.detailLevel ?? "minimal",
    inputDigest,
    requestDigest,
    ...(options.request.idempotencyKey ? { idempotencyKey: options.request.idempotencyKey } : {}),
    inputArtifactKey,
    resultArtifactKey,
    inputBytes,
    evaluatedUnitCount,
    excludedUnitCount,
    documentCount,
    workflowInstanceId: evaluationId,
  };

  try {
    const insertion = await insertEvaluationJob(options.env, job);
    if (!insertion.inserted) {
      throw serviceError(
        429,
        "rate_limited",
        insertion.scope === "tenant-hour" || insertion.scope === "tenant-day"
          ? "Evaluation frequency limit is currently saturated; retry after the rolling window resets."
          : "Evaluation admission limit is currently saturated; retry after an active evaluation completes.",
        true,
        {
          scope: insertion.scope,
          limit: insertion.limit,
          max: insertion.max,
          inflightStatuses: ["queued", "running"],
          tenantInflight: insertion.tenantInflight,
          globalInflight: insertion.globalInflight,
          tenantEvaluationsLastHour: insertion.tenantEvaluationsLastHour,
          tenantEvaluationsLastDay: insertion.tenantEvaluationsLastDay,
          policyRevision: PRODUCTION_CONTROL_POLICY_REVISION,
        },
      );
    }
  } catch (error) {
    if (artifactRecord) {
      await releaseEvaluationInputArtifactReservation({
        env: options.env,
        tenantScope,
        artifactId: artifactRecord.artifactId,
        evaluationId,
      }).catch(() => undefined);
    } else {
      await deleteArtifactsByPrefix(options.env, inputPrefix).catch(() => undefined);
    }
    if (options.request.idempotencyKey) {
      const existing = await findEvaluationJobByIdempotency(
        options.env,
        tenantScope,
        options.request.idempotencyKey,
      );
      if (existing) {
        if (existing.requestDigest === requestDigest) {
          return {
            status: 200,
            body: evaluationCreatedBody(existing, options.origin),
          };
        }
        throw serviceError(
          409,
          "idempotency_conflict",
          "The idempotency key was already used with a different evaluation request.",
          false,
        );
      }
    }
    throw error;
  }

  try {
    await options.ctx.exports.EvaluationWorkflow.create({
      id: evaluationId,
      params: {
        evaluationId,
      },
      retention: {
        successRetention: "3 days",
        errorRetention: "7 days",
      },
    });
  } catch (error) {
    await markEvaluationFailed({
      env: options.env,
      evaluationId,
      errorCode: "workflow_unavailable",
      errorMessage: "Evaluation workflow could not be started.",
    }).catch(() => undefined);
    await deleteArtifactsByPrefix(options.env, inputPrefix).catch(() => undefined);
    if (artifactRecord) {
      await deleteArtifact(options.env, artifactRecord.artifactKey).catch(() => undefined);
      await markEvaluationInputArtifactDeleted({
        env: options.env,
        artifactId: artifactRecord.artifactId,
        deletedAt: new Date().toISOString(),
      }).catch(() => undefined);
    }
    throw serviceError(
      503,
      "workflow_unavailable",
      "Evaluation workflow could not be started.",
      true,
      {
        cause: error instanceof Error ? error.name : "unknown",
      },
    );
  }

  return {
    status: 202,
    body: evaluationCreatedBody(job, options.origin),
  };
}

async function reserveInputArtifactForEvaluation(options: {
  env: Env;
  tenantScope: string;
  reference: { artifactId: string; bundleDigest: string };
  evaluationId: string;
}): Promise<EvaluationInputArtifactRecord> {
  const artifact = await getEvaluationInputArtifact(
    options.env,
    options.tenantScope,
    options.reference.artifactId,
  );
  if (!artifact) {
    throw serviceError(
      404,
      "input_artifact_not_found",
      "The referenced evaluation input artifact does not exist.",
      false,
    );
  }
  if (artifact.bundleDigest !== options.reference.bundleDigest) {
    throw serviceError(
      409,
      "input_bundle_digest_mismatch",
      "The referenced evaluation input artifact digest does not match the stored artifact.",
      false,
    );
  }
  const nowIso = new Date().toISOString();
  if (artifact.status === "consumed") {
    throw serviceError(
      409,
      "input_artifact_already_consumed",
      "The referenced evaluation input artifact was already consumed by another evaluation.",
      false,
    );
  }
  if (artifact.status === "deleted") {
    throw serviceError(
      410,
      "input_artifact_unavailable",
      "The referenced evaluation input artifact is no longer available.",
      false,
    );
  }
  if (artifact.expiresAt <= nowIso) {
    throw serviceError(
      410,
      "input_artifact_expired",
      "The referenced evaluation input artifact has expired.",
      false,
    );
  }
  const reserved = await reserveEvaluationInputArtifact({
    env: options.env,
    tenantScope: options.tenantScope,
    artifactId: options.reference.artifactId,
    bundleDigest: options.reference.bundleDigest,
    evaluationId: options.evaluationId,
    nowIso,
  });
  if (!reserved) {
    throw serviceError(
      409,
      "input_artifact_already_consumed",
      "The referenced evaluation input artifact was already consumed by another evaluation.",
      false,
    );
  }
  return artifact;
}

function evaluationCreatedBody(job: EvaluationJobRecord, origin: string) {
  return {
    schema: "language-tools/evaluation-created@2" as const,
    evaluationId: job.evaluationId,
    status: job.status,
    statusUrl: `${origin}/v1/evaluations/${encodeURIComponent(job.evaluationId)}`,
    inputDigests: {
      bundle: job.inputDigest,
    },
  };
}

async function evaluationResult(options: {
  evaluationId: string;
  accessConsumerId: string;
  env: Env;
}): Promise<unknown> {
  const job = await getEvaluationJobById(options.env, options.evaluationId);
  if (!job || job.tenantScope !== `${options.accessConsumerId}\u001f${job.tenantNamespace}`) {
    throw serviceError(404, "not_found", "The requested evaluation does not exist.");
  }

  let mechanicalVerdict;
  if (job.verdictJson) {
    try {
      mechanicalVerdict = JSON.parse(job.verdictJson);
    } catch {
      throw serviceError(500, "internal_error", "Stored evaluation verdict is invalid.", true);
    }
  }

  let evidence;
  if (job.status === "succeeded") {
    evidence = await readJsonArtifact(options.env, job.resultArtifactKey);
    if (!evidence) {
      throw serviceError(
        500,
        "internal_error",
        "Stored evaluation evidence artifact is missing.",
        true,
      );
    }
  }

  const response = {
    schema: "language-tools/evaluation-result@2" as const,
    evaluationId: job.evaluationId,
    tenantNamespace: job.tenantNamespace,
    status: job.status,
    createdAt: job.createdAt,
    ...(job.startedAt ? { startedAt: job.startedAt } : {}),
    ...(job.completedAt ? { completedAt: job.completedAt } : {}),
    inputDigests: {
      bundle: job.inputDigest,
    },
    ...(job.evidenceRef ? { evidenceRef: job.evidenceRef } : {}),
    ...(mechanicalVerdict ? { mechanicalVerdict } : {}),
    ...(job.errorCode
      ? {
          error: {
            code: job.errorCode,
            message: job.errorMessage ?? "Evaluation failed.",
            retryable: true,
          },
        }
      : {}),
    ...(evidence ? { evidence } : {}),
  };
  const parsed = evaluationResultResponseSchema.safeParse(response);
  if (!parsed.success) {
    throw serviceError(500, "internal_error", "Stored evaluation result is invalid.", true);
  }
  enforceJsonByteLimit({
    value: parsed.data,
    maxBytes: RESULT_BYTE_LIMITS.maxEvaluationResultBytes,
    limit: "maxEvaluationResultBytes",
    message: "Evaluation result exceeds the typed response byte limit.",
  });
  return parsed.data;
}

async function healthDocument(env: Env, ctx: ExecutionContext) {
  let backendMode: "standby" | "starting" | "warm" | "unknown" = "unknown";
  let backendStatus: "ok" | "degraded" | "error" = "ok";

  try {
    const backend = ctx.exports.LanguageToolBackend.getByName("instance-0");
    const probe = await withTimeout<LanguageToolBackendProbe>(backend.probe(), 2_000);
    try {
      backendMode = probe.starting ? "starting" : probe.running ? "warm" : "standby";
      if (probe.running && (!probe.reachable || !probe.provenanceMatches)) {
        backendStatus = "degraded";
      }
    } finally {
      disposeRpcValue(probe);
      disposeRpcValue(backend);
    }
  } catch {
    backendStatus = "degraded";
  }

  return {
    schema: "language-tools/health@1" as const,
    status: backendStatus === "ok" ? ("ok" as const) : ("degraded" as const),
    service: "language-tools" as const,
    contractVersion: "v2" as const,
    productRevision: env.CF_VERSION_METADATA?.id ?? "unknown",
    backend: {
      status: backendStatus,
      mode: backendMode,
      capabilityRevision: CAPABILITY_REVISION,
    },
  };
}

function requireMethod(request: Request, method: string): void {
  if (request.method !== method) {
    throw serviceError(405, "method_not_allowed", `This endpoint requires ${method}.`, false, {
      allowedMethod: method,
    });
  }
}
