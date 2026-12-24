import { CAPABILITY_REVISION, SYNC_CHECK_LIMITS } from "@warpgogol/language-tools";
import type { LanguageToolBackendProbe } from "./durable-object.js";
import { authenticateServiceConsumer } from "./lib/access.js";
import { readBoundedJsonText } from "./lib/bounded-body.js";
import { capabilitiesDocument } from "./lib/capabilities.js";
import { executeCheck, parseCheckRequest } from "./lib/check.js";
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
    });
    return jsonResponse(response);
  }

  if (url.pathname === "/v1/evaluations" || url.pathname.startsWith("/v1/evaluations/")) {
    throw serviceError(
      501,
      "not_implemented",
      "Asynchronous evaluations are part of the v1 contract but are not implemented in the platform-kernel slice.",
    );
  }

  throw serviceError(404, "not_found", "The requested Language Tools resource does not exist.");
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
