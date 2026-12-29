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
import { analyzeUnitBatch, BACKEND_POOL_INSTANCE } from "./segment-analysis.js";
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
    unit: CheckRequest["units"][number];
    effectiveLang: string;
    backendCode: NonNullable<ReturnType<typeof backendLanguageCode>>;
    resultIndex: number;
  }> = [];

  options.request.units.forEach((unit, resultIndex) => {
    const effectiveLang = unit.lang ?? options.request.lang;
    if (!effectiveLang) {
      throw serviceError(400, "invalid_request", "Every unit requires an effective language.", false, {
        unitId: unit.unitId,
      });
    }

    const status = capabilityStatusForLanguage(effectiveLang);
    const backendCode = backendLanguageCode(effectiveLang);
    const checked = status !== "unsupported" && backendCode !== undefined;
    coverageFacts.push({
      unitId: unit.unitId,
      lang: effectiveLang,
      unitKind: unit.unitKind,
      analysisProfile: unit.analysisProfile,
      status,
      checked,
      ...(checked
        ? {}
        : {
            reason: "no evidence-backed checker is enabled for this language",
          }),
    });

    if (checked && backendCode) {
      analyzable.push({ unit, effectiveLang, backendCode, resultIndex });
    }
  });

  let metering: InteractiveCheckMeteringStart | undefined;
  if (env) {
    try {
      metering = await startInteractiveCheckMetering(env, {
        tenantScope,
        tenantNamespace: options.request.tenantNamespace,
        detailLevel,
        unitCount: options.request.units.length,
        charCount: options.request.units.reduce((sum, unit) => sum + unit.text.length, 0),
        checkedUnitCount: analyzable.length,
        checkedCharCount: analyzable.reduce((sum, item) => sum + item.unit.text.length, 0),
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
    const analyzed = await analyzeUnitBatch({
      items: analyzable.map((item) => ({
        documentId: options.request.documentId,
        unit: item.unit,
        effectiveLang: item.effectiveLang,
        backendCode: item.backendCode,
      })),
      tenantScope,
      ctx: options.ctx,
      concurrency: WORKER_ANALYSIS_CONCURRENCY,
      cacheConcurrency: WORKER_CACHE_LOOKUP_CONCURRENCY,
      ...(env ? { env } : {}),
    });

    const resultsByIndex = new Map<number, CheckResult>();
    analyzed.forEach((output, index) => {
      const item = analyzable[index];
      if (!item) {
        throw new Error("unit analysis result index is missing");
      }
      resultsByIndex.set(item.resultIndex, shapeCheckResult(output, detailLevel));
    });

    const results = options.request.units
      .map((_, index) => resultsByIndex.get(index))
      .filter((result): result is CheckResult => result !== undefined);

    const checkedCount = coverageFacts.filter((fact) => fact.checked).length;
    const response: CheckResponse = {
      schema: "language-tools/check-response@2",
      tenantNamespace: options.request.tenantNamespace,
      documentId: options.request.documentId,
      unitRegistryRevision: options.request.unitRegistryRevision,
      detailLevel,
      coverage: {
        status:
          checkedCount === coverageFacts.length
            ? "covered"
            : checkedCount === 0
              ? "uncovered"
              : "partially-covered",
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
          .reduce((sum, output) => sum + output.input.unit.text.length, 0),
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
  output: Awaited<ReturnType<typeof analyzeUnitBatch>>[number],
  detailLevel: DetailLevel,
): CheckResult {
  const shapedFindings = output.findings.map((finding: Finding) =>
    shapeFindingForDetailLevel(finding, detailLevel),
  );
  return {
    unitId: output.input.unit.unitId,
    lang: output.input.effectiveLang,
    unitKind: output.input.unit.unitKind,
    analysisProfile: output.input.unit.analysisProfile,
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
  if (request.units.length > SYNC_CHECK_LIMITS.maxUnits) {
    throw serviceError(413, "unit_limit_exceeded", "Too many units in one synchronous check.", false, {
      limit: "maxUnits",
      max: SYNC_CHECK_LIMITS.maxUnits,
      actual: request.units.length,
    });
  }

  let totalChars = 0;
  for (const unit of request.units) {
    if (unit.text.length > SYNC_CHECK_LIMITS.maxUnitChars) {
      throw serviceError(413, "payload_too_large", "A unit exceeds the typed text length limit.", false, {
        limit: "maxUnitChars",
        max: SYNC_CHECK_LIMITS.maxUnitChars,
        actual: unit.text.length,
        unitId: unit.unitId,
      });
    }
    totalChars += unit.text.length;
  }

  if (totalChars > SYNC_CHECK_LIMITS.maxTotalChars) {
    throw serviceError(413, "payload_too_large", "Synchronous check text volume exceeds the typed limit.", false, {
      limit: "maxTotalChars",
      max: SYNC_CHECK_LIMITS.maxTotalChars,
      actual: totalChars,
    });
  }
}
