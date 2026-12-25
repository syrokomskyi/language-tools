import {
  CAPABILITY_REVISION,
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
import {
  backendLanguageCode,
  languageToolRequestBody,
  normalizeLanguageToolResponse,
  shapeFindingForDetailLevel,
} from "./languagetool.js";
import type { LanguageToolProxyResult } from "../durable-object.js";
import { disposeRpcValue, withTimeout } from "./rpc.js";
import { serviceError } from "./service-error.js";

const BACKEND_POOL_INSTANCE = "instance-0";
const WORKER_ANALYSIS_CONCURRENCY = 2;
const BACKEND_RPC_TIMEOUT_MS = 150_000;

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
}): Promise<CheckResponse> {
  const detailLevel = options.request.detailLevel ?? "minimal";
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

  const analyzed = await mapWithConcurrency(
    analyzable,
    WORKER_ANALYSIS_CONCURRENCY,
    async (item) => {
      return analyzeSegment({
        ...item,
        documentId: options.request.documentId,
        tenantScope,
        detailLevel,
        ctx: options.ctx,
      });
    },
  );

  const resultsByIndex = new Map<number, CheckResult>();
  analyzed.forEach((result, index) => {
    const item = analyzable[index];
    resultsByIndex.set(item.resultIndex, result);
  });

  const results = options.request.segments
    .map((_, index) => resultsByIndex.get(index))
    .filter((result): result is CheckResult => result !== undefined);

  const checkedCount = coverageFacts.filter((fact) => fact.checked).length;
  return {
    schema: "language-tools/check-response@1",
    tenantNamespace: options.request.tenantNamespace,
    documentId: options.request.documentId,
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
}

export async function analyzeSegment(options: {
  segment: CheckRequest["segments"][number];
  effectiveLang: string;
  backendCode: NonNullable<ReturnType<typeof backendLanguageCode>>;
  documentId: string;
  tenantScope: string;
  detailLevel: DetailLevel;
  ctx: ExecutionContext;
}): Promise<CheckResult> {
  const totalStarted = performance.now();
  const backendStarted = performance.now();
  const payload = await callLanguageTool(options);
  const backendMs = performance.now() - backendStarted;
  const findings = await normalizeLanguageToolResponse({
    payload,
    text: options.segment.text,
    tenantScope: options.tenantScope,
    documentId: options.documentId,
    segmentId: options.segment.segmentId,
  });
  const shapedFindings = findings.map((finding: Finding) =>
    shapeFindingForDetailLevel(finding, options.detailLevel),
  );
  const totalMs = performance.now() - totalStarted;

  return {
    segmentId: options.segment.segmentId,
    lang: options.effectiveLang,
    capabilityRevision: CAPABILITY_REVISION,
    cache: {
      status: "disabled",
    },
    findings: shapedFindings,
    ...(options.detailLevel === "diagnostic"
      ? {
          diagnostics: {
            timings: {
              backendMs,
              totalMs,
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

async function callLanguageTool(options: {
  segment: CheckRequest["segments"][number];
  backendCode: NonNullable<ReturnType<typeof backendLanguageCode>>;
  ctx: ExecutionContext;
}): Promise<unknown> {
  const backend = options.ctx.exports.LanguageToolBackend.getByName(BACKEND_POOL_INSTANCE);
  let proxied: LanguageToolProxyResult;
  try {
    proxied = await withTimeout<LanguageToolProxyResult>(
      backend.proxyLanguageToolCheck(
        languageToolRequestBody(options.segment.text, options.backendCode),
      ),
      BACKEND_RPC_TIMEOUT_MS,
    );
  } catch {
    disposeRpcValue(backend);
    throw serviceError(503, "backend_unavailable", "Language backend request failed.", true, {
      backend: "languagetool",
    });
  }

  try {
    if (!proxied.ok && proxied.code === "backend_concurrency_saturated") {
      throw serviceError(
        429,
        "rate_limited",
        "Language backend concurrency limit is currently saturated.",
        true,
        {
          backend: "languagetool",
        },
      );
    }

    if (!proxied.ok) {
      throw serviceError(503, "backend_unavailable", "Language backend request failed.", true, {
        backend: "languagetool",
      });
    }

    if (proxied.status !== 200) {
      throw serviceError(
        503,
        "backend_unavailable",
        "Language backend did not complete analysis.",
        true,
        {
          backend: "languagetool",
          backendStatus: proxied.status,
        },
      );
    }

    try {
      return JSON.parse(proxied.body);
    } catch {
      throw serviceError(
        503,
        "backend_unavailable",
        "Language backend returned invalid JSON.",
        true,
        {
          backend: "languagetool",
        },
      );
    }
  } finally {
    disposeRpcValue(proxied);
    disposeRpcValue(backend);
  }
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

export async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function run(): Promise<void> {
    for (;;) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) {
        return;
      }
      results[index] = await worker(items[index]);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => run()));
  return results;
}
