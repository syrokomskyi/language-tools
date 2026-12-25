import {
  CAPABILITY_REVISION,
  EVALUATION_LIMITS,
  SYNC_CHECK_LIMITS,
  evaluationResultResponseSchema,
  type EvaluationCreateRequest,
} from "@warpgogol/language-tools";
import type { LanguageToolBackendProbe } from "./durable-object.js";
import { authenticateServiceConsumer } from "./lib/access.js";
import { readBoundedJsonText } from "./lib/bounded-body.js";
import { capabilitiesDocument } from "./lib/capabilities.js";
import { executeCheck, parseCheckRequest } from "./lib/check.js";
import { canonicalJson, sha256Hex } from "./lib/evaluation-crypto.js";
import { prepareEncryptedEvaluationInput } from "./lib/evaluation-chunks.js";
import { parseEvaluationCreateRequest } from "./lib/evaluation-engine.js";
import { cleanupEvaluationRetention } from "./lib/evaluation-retention.js";
import {
  deleteArtifactsByPrefix,
  findEvaluationJobByIdempotency,
  getEvaluationJobById,
  insertEvaluationJob,
  markEvaluationFailed,
  putJsonArtifact,
  readJsonArtifact,
  type EvaluationJobRecord,
} from "./lib/evaluation-store.js";
import { mapWithConcurrency } from "./lib/concurrency.js";
import { landingResponse } from "./lib/landing.js";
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
      cleanupEvaluationRetention(env)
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
    return jsonResponse(capabilitiesDocument());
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

async function createEvaluation(options: {
  request: EvaluationCreateRequest;
  accessConsumerId: string;
  origin: string;
  env: Env;
  ctx: ExecutionContext;
}): Promise<{ status: number; body: unknown }> {
  const tenantScope = `${options.accessConsumerId}\u001f${options.request.tenantNamespace}`;
  const canonicalRequest = canonicalJson(options.request);
  const requestDigest = `sha256:${await sha256Hex(canonicalRequest)}`;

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
  const inputPlaintext = canonicalJson(options.request.inputBundle);
  const inputDigest = `sha256:${await sha256Hex(inputPlaintext)}`;
  const inputPrefix = `input/evaluations/${evaluationId}/`;
  const resultChunkPrefix = `results/evaluations/${evaluationId}/chunks/`;
  const inputArtifactKey = `${inputPrefix}control.encrypted.json`;
  const resultArtifactKey = `results/evaluations/${evaluationId}.json`;
  const preparedInput = await prepareEncryptedEvaluationInput({
    bundle: options.request.inputBundle,
    evaluationId,
    inputDigest,
    inputChunkKeyPrefix: `${inputPrefix}chunks/`,
    resultChunkKeyPrefix: resultChunkPrefix,
    kekMaterial: options.env.LANGUAGE_TOOLS_INPUT_KEK,
  });
  try {
    await mapWithConcurrency(preparedInput.chunks, 8, async (chunk) => {
      await putJsonArtifact(options.env, chunk.descriptor.artifactKey, chunk.envelope);
    });
    await putJsonArtifact(options.env, inputArtifactKey, preparedInput.controlEnvelope);
  } catch (error) {
    await deleteArtifactsByPrefix(options.env, inputPrefix).catch(() => undefined);
    throw error;
  }
  const inputBytes = new TextEncoder().encode(inputPlaintext).byteLength;
  const segmentCount = options.request.inputBundle.corpus.documents.reduce(
    (sum, document) => sum + document.segments.length,
    0,
  );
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
    segmentCount,
    documentCount: options.request.inputBundle.corpus.documents.length,
    workflowInstanceId: evaluationId,
  };

  try {
    await insertEvaluationJob(options.env, job);
  } catch (error) {
    await deleteArtifactsByPrefix(options.env, inputPrefix).catch(() => undefined);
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

function evaluationCreatedBody(job: EvaluationJobRecord, origin: string) {
  return {
    schema: "language-tools/evaluation-created@1" as const,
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
    schema: "language-tools/evaluation-result@1" as const,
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
    contractVersion: "v1" as const,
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
