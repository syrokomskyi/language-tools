import {
  CAPABILITY_REVISION,
  RESULT_BYTE_LIMITS,
  SYNC_CHECK_LIMITS,
  checkRequestSchema,
  type CheckRequest,
  type CheckResponse,
  type CheckResult,
  type CoverageFact,
  type DetailLevel,
  type Finding,
} from "@warpgogol/language-tools";
import { capabilityStatusForLanguage } from "./capabilities.js";
import { mapWithConcurrency } from "./concurrency.js";
import { backendLanguageCode, shapeFindingForDetailLevel } from "./languagetool.js";
import {
  analyzeSegmentBatch,
  BACKEND_POOL_INSTANCE,
  analysisCachePolicyDigest,
} from "./segment-analysis.js";
import {
  completeInteractiveCheckMetering,
  startInteractiveCheckMetering,
  type InteractiveCheckMeteringStart,
} from "./interactive-metering.js";
import { enforceJsonByteLimit } from "./output-bytes.js";
import { ServiceError, serviceError } from "./service-error.js";

const WORKER_ANALYSIS_CONCURRENCY = 2;
const WORKER_CACHE_LOOKUP_CONCURRENCY = 6;

export { mapWithConcurrency } from "./concurrency.js";

export function parseCheckRequest(bodyText: string): CheckRequest {
  if (!bodyText) {
    throw serviceError(400, "invalid_request", "Request body must be a JSON object.", false);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(bodyText);
  } catch {
    throw serviceError(400, "invalid_request", "Request body must be valid JSON.", false);
  }

  const parsed = checkRequestSchema.safeParse(payload);
  if (!parsed.success) {
    throw serviceError(
      400,
      "invalid_request",
      "Check request does not match the typed contract.",
      false,
      {
        issues: parsed.error.issues.slice(0, 10).map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
    );
  }

  enforceCheckLimits(parsed.data);
  return parsed.data;
}

export async function executeCheck(options: {
  request: CheckRequest;
  accessConsumerId: string;
  ctx: ExecutionContext;
  env?: Env;
}): Promise<CheckResponse> {
  const detailLevel = options.request.detailLevel ?? "minimal";
  const env = options.env;
  const tenantScope = `${options.accessConsumerId}\u001f${options.request.tenantNamespace}`;
  const coverageFacts: CoverageFact[] = [];
  const analyzable: Array<{
    segment: CheckRequest["segments"][number];
    effectiveLang: string;
    backendCode: NonNullable<ReturnType<typeof backendLanguageCode>>;
    resultIndex: number;
  }> = [];

  options.request.segments.forEach((segment, resultIndex) => {
    const effectiveLang = segment.lang ?? options.request.lang;
    if (!effectiveLang) {
      throw serviceError(
        400,
        "invalid_request",
        "Every segment requires an effective language.",
        false,
        {
          segmentId: segment.segmentId,
        },
      );
    }

    const status = capabilityStatusForLanguage(effectiveLang);
    const backendCode = backendLanguageCode(effectiveLang);
    const checked = status !== "unsupported" && backendCode !== undefined;
    coverageFacts.push({
      segmentId: segment.segmentId,
      lang: effectiveLang,
      status,
      checked,
      ...(checked
        ? {}
        : {
            reason: "no evidence-backed checker is enabled for this language",
          }),
    });

    if (checked && backendCode) {
      analyzable.push({ segment, effectiveLang, backendCode, resultIndex });
    }
  });

  let metering: InteractiveCheckMeteringStart | undefined;
  if (env) {
    try {
      metering = await startInteractiveCheckMetering(env, {
        tenantScope,
        tenantNamespace: options.request.tenantNamespace,
        detailLevel,
        segmentCount: options.request.segments.length,
        charCount: options.request.segments.reduce((sum, segment) => sum + segment.text.length, 0),
        checkedSegmentCount: analyzable.length,
        checkedCharCount: analyzable.reduce((sum, item) => sum + item.segment.text.length, 0),
      });
    } catch {
      throw serviceError(
        503,
        "metering_unavailable",
        "Interactive check metering is currently unavailable; retry later.",
        true,
      );
    }
  }

  try {
    const analyzed = await analyzeSegmentBatch({
      items: analyzable.map((item) => ({
        documentId: options.request.documentId,
        segment: item.segment,
        effectiveLang: item.effectiveLang,
        backendCode: item.backendCode,
      })),
      tenantScope,
      ctx: options.ctx,
      concurrency: WORKER_ANALYSIS_CONCURRENCY,
      cacheConcurrency: WORKER_CACHE_LOOKUP_CONCURRENCY,
      ...(env ? { env, cachePolicyDigest: await analysisCachePolicyDigest() } : {}),
    });

    const resultsByIndex = new Map<number, CheckResult>();
    analyzed.forEach((output, index) => {
      const item = analyzable[index];
      resultsByIndex.set(item.resultIndex, shapeCheckResult(output, detailLevel));
    });

    const results = options.request.segments
      .map((_, index) => resultsByIndex.get(index))
      .filter((result): result is CheckResult => result !== undefined);

    const checkedCount = coverageFacts.filter((fact) => fact.checked).length;
    const response = {
      schema: "language-tools/check-response@1" as const,
      tenantNamespace: options.request.tenantNamespace,
      documentId: options.request.documentId,
      detailLevel,
      coverage: {
        status:
          checkedCount === coverageFacts.length
            ? ("covered" as const)
            : checkedCount === 0
              ? ("uncovered" as const)
              : ("partially-covered" as const),
        facts: coverageFacts,
      },
      results,
    };

    const responseBytes = enforceJsonByteLimit({
      value: response,
      maxBytes: RESULT_BYTE_LIMITS.maxCheckResponseBytes,
      limit: "maxCheckResponseBytes",
      message: "Synchronous check result exceeds the typed response byte limit.",
    });

    if (metering && env) {
      const success = {
        responseBytes,
        findingCount: analyzed.reduce((sum, output) => sum + output.findings.length, 0),
        backendRequestCount: analyzed.filter((output) => output.cache.status !== "hit").length,
        backendCharCount: analyzed
          .filter((output) => output.cache.status !== "hit")
          .reduce((sum, output) => sum + output.input.segment.text.length, 0),
        backendMsTotal: analyzed.reduce((sum, output) => sum + output.timings.backendMs, 0),
        cacheHitCount: analyzed.filter((output) => output.cache.status === "hit").length,
        cacheMissCount: analyzed.filter((output) => output.cache.status === "miss").length,
        cacheDisabledCount: analyzed.filter((output) => output.cache.status === "disabled").length,
        cacheWriteFailureCount: analyzed.filter((output) => output.cache.writeFailed).length,
        cacheInvalidArtifactCount: analyzed.filter((output) => output.cache.invalidArtifact).length,
        cacheLookupFailureCount: analyzed.filter((output) => output.cache.lookupFailed).length,
      };
      try {
        await completeInteractiveCheckMetering(env, {
          checkId: metering.checkId,
          outcome: "succeeded",
          success,
        });
      } catch {
        throw serviceError(
          503,
          "metering_unavailable",
          "Interactive check metering completion is currently unavailable; retry later.",
          true,
        );
      }
    }

    return response;
  } catch (error) {
    if (metering && env) {
      await completeInteractiveCheckMetering(env, {
        checkId: metering.checkId,
        outcome: "failed",
        errorCode: error instanceof ServiceError ? error.code : "internal_error",
      }).catch(() => undefined);
    }
    throw error;
  }
}

function shapeCheckResult(
  output: Awaited<ReturnType<typeof analyzeSegmentBatch>>[number],
  detailLevel: DetailLevel,
): CheckResult {
  const shapedFindings = output.findings.map((finding: Finding) =>
    shapeFindingForDetailLevel(finding, detailLevel),
  );
  return {
    segmentId: output.input.segment.segmentId,
    lang: output.input.effectiveLang,
    capabilityRevision: CAPABILITY_REVISION,
    cache: {
      status: output.cache.status,
      ...(output.cache.artifactId && detailLevel === "diagnostic"
        ? { artifactId: output.cache.artifactId }
        : {}),
    },
    findings: shapedFindings,
    ...(detailLevel === "diagnostic"
      ? {
          diagnostics: {
            timings: {
              backendMs: output.timings.backendMs,
              totalMs: output.timings.totalMs,
            },
            backend: {
              instance: BACKEND_POOL_INSTANCE,
              pool: "fixed-single-instance",
            },
          },
        }
      : {}),
  };
}

function enforceCheckLimits(request: CheckRequest): void {
  if (request.segments.length > SYNC_CHECK_LIMITS.maxSegments) {
    throw serviceError(
      413,
      "segment_limit_exceeded",
      "Too many segments in one synchronous check.",
      false,
      {
        limit: "maxSegments",
        max: SYNC_CHECK_LIMITS.maxSegments,
        actual: request.segments.length,
      },
    );
  }

  let totalChars = 0;
  for (const segment of request.segments) {
    if (segment.text.length > SYNC_CHECK_LIMITS.maxSegmentChars) {
      throw serviceError(
        413,
        "payload_too_large",
        "A segment exceeds the typed text length limit.",
        false,
        {
          limit: "maxSegmentChars",
          max: SYNC_CHECK_LIMITS.maxSegmentChars,
          actual: segment.text.length,
          segmentId: segment.segmentId,
        },
      );
    }
    totalChars += segment.text.length;
  }

  if (totalChars > SYNC_CHECK_LIMITS.maxTotalChars) {
    throw serviceError(
      413,
      "payload_too_large",
      "Synchronous check text volume exceeds the typed limit.",
      false,
      {
        limit: "maxTotalChars",
        max: SYNC_CHECK_LIMITS.maxTotalChars,
        actual: totalChars,
      },
    );
  }
}
