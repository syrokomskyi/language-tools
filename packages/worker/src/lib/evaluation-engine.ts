import {
  CAPABILITY_REVISION,
  EVALUATION_LIMITS,
  evaluationCreateRequestSchema,
  evaluationInputArtifactCreateRequestSchema,
  type EditorialPolicy,
  type EvaluationCoverageFact,
  type EvaluationCreateRequest,
  type EvaluationEvidence,
  type EvaluationFinding,
  type EvaluationInputArtifactCreateRequest,
  type InputBundle,
} from "@warpgogol/language-tools";
import { capabilityStatusForLanguage } from "./capabilities.js";
import { backendLanguageCode, shapeFindingForDetailLevel } from "./languagetool.js";
import {
  evaluationInputControlSchema,
  type EvaluationChunkResult,
  type EvaluationInputChunk,
  type EvaluationInputControl,
} from "./evaluation-chunks.js";
import { canonicalJson, sha256Hex } from "./evaluation-crypto.js";
import { analysisCachePolicyDigest, analyzeSegmentBatch } from "./segment-analysis.js";
import { serviceError } from "./service-error.js";

const EVALUATION_ANALYSIS_CONCURRENCY = 2;
const EVALUATION_CACHE_LOOKUP_CONCURRENCY = 6;
const DIAGNOSTIC_CACHE_ARTIFACT_ID_LIMIT = 16;

export function parseEvaluationCreateRequest(bodyText: string): EvaluationCreateRequest {
  const parsed = evaluationCreateRequestSchema.safeParse(parseJsonBody(bodyText));
  if (!parsed.success) {
    throw serviceError(
      400,
      "invalid_request",
      "Evaluation create request does not match the typed contract.",
      false,
      {
        issues: parsed.error.issues.slice(0, 10).map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
    );
  }

  if (parsed.data.inputBundle) {
    validateEvaluationInputBundle(parsed.data.inputBundle);
  }
  return parsed.data;
}

export function parseEvaluationInputArtifactCreateRequest(
  bodyText: string,
): EvaluationInputArtifactCreateRequest {
  const parsed = evaluationInputArtifactCreateRequestSchema.safeParse(parseJsonBody(bodyText));
  if (!parsed.success) {
    throw serviceError(
      400,
      "invalid_request",
      "Evaluation input artifact request does not match the typed contract.",
      false,
      {
        issues: parsed.error.issues.slice(0, 10).map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
    );
  }

  validateEvaluationInputBundle(parsed.data.inputBundle);
  return parsed.data;
}

function parseJsonBody(bodyText: string): unknown {
  if (!bodyText) {
    throw serviceError(400, "invalid_request", "Request body must be a JSON object.", false);
  }

  try {
    return JSON.parse(bodyText);
  } catch {
    throw serviceError(400, "invalid_request", "Request body must be valid JSON.", false);
  }
}

export async function summarizeEvaluationInputBundle(bundle: InputBundle): Promise<{
  canonicalBundle: string;
  inputBytes: number;
  digests: {
    bundle: string;
    corpus: string;
    policy: string;
    baseline: string;
  };
  counts: {
    documents: number;
    segments: number;
    chars: number;
  };
}> {
  const canonicalBundle = canonicalJson(bundle);
  const [bundleDigest, corpusDigest, policyDigest, baselineDigest] = await Promise.all([
    sha256Hex(canonicalBundle),
    sha256Hex(canonicalJson(bundle.corpus)),
    sha256Hex(canonicalJson(bundle.policy)),
    sha256Hex(canonicalJson(bundle.baseline)),
  ]);
  const counts = inputBundleCounts(bundle);
  return {
    canonicalBundle,
    inputBytes: new TextEncoder().encode(canonicalBundle).byteLength,
    digests: {
      bundle: `sha256:${bundleDigest}`,
      corpus: `sha256:${corpusDigest}`,
      policy: `sha256:${policyDigest}`,
      baseline: `sha256:${baselineDigest}`,
    },
    counts,
  };
}

export function inputBundleCounts(bundle: InputBundle): {
  documents: number;
  segments: number;
  chars: number;
} {
  let segments = 0;
  let chars = 0;
  for (const document of bundle.corpus.documents) {
    segments += document.segments.length;
    for (const segment of document.segments) {
      chars += segment.text.length;
    }
  }
  return {
    documents: bundle.corpus.documents.length,
    segments,
    chars,
  };
}

export function validateEvaluationInputBundle(bundle: InputBundle): void {
  enforceEvaluationLimits(bundle);
  enforceCoveragePolicyRules(bundle);
}

export function enforceEvaluationLimits(bundle: InputBundle): void {
  const documents = bundle.corpus.documents;
  if (documents.length > EVALUATION_LIMITS.maxDocuments) {
    throw serviceError(
      413,
      "payload_too_large",
      "Too many documents in one evaluation input bundle.",
      false,
      {
        limit: "maxDocuments",
        max: EVALUATION_LIMITS.maxDocuments,
        actual: documents.length,
      },
    );
  }

  let segmentCount = 0;
  let totalChars = 0;
  for (const document of documents) {
    for (const segment of document.segments) {
      segmentCount += 1;
      totalChars += segment.text.length;
      if (segment.text.length > EVALUATION_LIMITS.maxSegmentChars) {
        throw serviceError(
          413,
          "payload_too_large",
          "An evaluation segment exceeds the typed text length limit.",
          false,
          {
            limit: "maxSegmentChars",
            max: EVALUATION_LIMITS.maxSegmentChars,
            actual: segment.text.length,
            segmentId: segment.segmentId,
          },
        );
      }
    }
  }

  if (segmentCount > EVALUATION_LIMITS.maxSegments) {
    throw serviceError(413, "payload_too_large", "Too many segments in one evaluation.", false, {
      limit: "maxSegments",
      max: EVALUATION_LIMITS.maxSegments,
      actual: segmentCount,
    });
  }
  if (totalChars > EVALUATION_LIMITS.maxTotalChars) {
    throw serviceError(
      413,
      "payload_too_large",
      "Evaluation text volume exceeds the typed limit.",
      false,
      {
        limit: "maxTotalChars",
        max: EVALUATION_LIMITS.maxTotalChars,
        actual: totalChars,
      },
    );
  }
}

export function enforceCoveragePolicyRules(bundle: InputBundle): void {
  const coverageLanguages = new Set<string>();
  bundle.policy.coverage.forEach((rule) => {
    if (coverageLanguages.has(rule.lang)) {
      throw serviceError(
        400,
        "invalid_request",
        "Coverage policy may contain only one rule per language in v1.",
        false,
        { lang: rule.lang },
      );
    }
    coverageLanguages.add(rule.lang);
  });
}

export async function analyzeEvaluationChunk(options: {
  tenantScope: string;
  policy: EditorialPolicy;
  chunk: EvaluationInputChunk;
  ctx: ExecutionContext;
  env?: Env;
}): Promise<EvaluationChunkResult> {
  const coverageFacts: EvaluationCoverageFact[] = [];
  const coverageViolations: EvaluationChunkResult["coverageViolations"] = [];
  const analyzable: Array<{
    document: EvaluationInputChunk["documents"][number];
    segment: EvaluationInputChunk["documents"][number]["segments"][number];
    effectiveLang: string;
    backendCode: NonNullable<ReturnType<typeof backendLanguageCode>>;
  }> = [];

  for (const document of options.chunk.documents) {
    for (const segment of document.segments) {
      const effectiveLang = segment.lang ?? document.lang;
      if (!effectiveLang) {
        throw new Error("evaluation segment is missing an effective language");
      }
      const status = capabilityStatusForLanguage(effectiveLang);
      const backendCode = backendLanguageCode(effectiveLang);
      const checked = status !== "unsupported" && backendCode !== undefined;
      coverageFacts.push({
        documentId: document.documentId,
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
      evaluateCoveragePolicy({
        policy: options.policy,
        documentId: document.documentId,
        segmentId: segment.segmentId,
        lang: effectiveLang,
        capabilityStatus: status,
        checked,
        violations: coverageViolations,
      });
      if (checked && backendCode) {
        analyzable.push({ document, segment, effectiveLang, backendCode });
      }
    }
  }

  const chunkDigest = await sha256Hex(canonicalJson(options.chunk));
  const analyzed = await analyzeSegmentBatch({
    items: analyzable.map((item) => ({
      documentId: item.document.documentId,
      segment: item.segment,
      effectiveLang: item.effectiveLang,
      backendCode: item.backendCode,
    })),
    tenantScope: options.tenantScope,
    ctx: options.ctx,
    concurrency: EVALUATION_ANALYSIS_CONCURRENCY,
    cacheConcurrency: EVALUATION_CACHE_LOOKUP_CONCURRENCY,
    backendSaturation: "retry",
    cachePack: {
      chunkSchema: options.chunk.schema,
      chunkDigest,
    },
    ...(options.env
      ? { env: options.env, cachePolicyDigest: await analysisCachePolicyDigest() }
      : {}),
  });

  const findings: EvaluationFinding[] = [];
  let suppressedFindings = 0;
  analyzed.forEach((output, index) => {
    const item = analyzable[index];
    for (const finding of output.findings) {
      if (
        isSuppressedByEditorialPolicy({
          policy: options.policy,
          documentId: item.document.documentId,
          segment: item.segment,
          lang: item.effectiveLang,
          finding,
        })
      ) {
        suppressedFindings += 1;
        continue;
      }
      findings.push({
        documentId: item.document.documentId,
        segmentId: item.segment.segmentId,
        lang: item.effectiveLang,
        ...(item.segment.kind ? { kind: item.segment.kind } : {}),
        finding,
      });
    }
  });

  return {
    schema: "language-tools/evaluation-chunk-result@1",
    chunkIndex: options.chunk.chunkIndex,
    coverageFacts,
    coverageViolations,
    findings,
    suppressedFindings,
    cache: summarizeChunkCache(analyzed, options.env !== undefined),
  };
}

export async function buildEvaluationEvidence(options: {
  evaluationId: string;
  tenantNamespace: string;
  detailLevel: "minimal" | "standard" | "diagnostic";
  inputDigest: string;
  control: EvaluationInputControl;
  chunkResults: EvaluationChunkResult[];
  productRevision: string;
}): Promise<EvaluationEvidence> {
  const ordered = [...options.chunkResults].sort(
    (left, right) => left.chunkIndex - right.chunkIndex,
  );
  if (
    ordered.length !== options.control.chunks.length ||
    ordered.some((result, index) => result.chunkIndex !== index)
  ) {
    throw new Error("evaluation chunk result set is incomplete or out of order");
  }

  const coverageFacts = ordered.flatMap((result) => result.coverageFacts);
  const coverageViolations = ordered.flatMap((result) => result.coverageViolations);
  const findings: EvaluationFinding[] = [];
  let suppressedFindings = 0;
  for (const result of ordered) {
    suppressedFindings += result.suppressedFindings;
    for (const entry of result.findings) {
      findings.push({
        ...entry,
        finding: shapeFindingForDetailLevel(entry.finding, options.detailLevel),
      });
    }
  }

  if (findings.length > EVALUATION_LIMITS.maxFindings) {
    throw serviceError(
      413,
      "payload_too_large",
      "Evaluation finding volume exceeds the typed evidence limit.",
      false,
      {
        limit: "maxFindings",
        max: EVALUATION_LIMITS.maxFindings,
        actual: findings.length,
      },
    );
  }

  const baselineDiff = diffBaseline(options.control.baseline, findings);
  const checkedCount = coverageFacts.filter((fact) => fact.checked).length;
  const verdictStatus =
    baselineDiff.new.length === 0 && coverageViolations.length === 0 ? "pass" : "fail-closed";
  const cache = await summarizeEvaluationCache(ordered, options.detailLevel);

  return {
    schema: "language-tools/evaluation-evidence@1",
    evaluationId: options.evaluationId,
    tenantNamespace: options.tenantNamespace,
    detailLevel: options.detailLevel,
    inputDigests: {
      bundle: options.inputDigest,
      corpus: options.control.inputDigests.corpus,
      policy: options.control.inputDigests.policy,
      baseline: options.control.inputDigests.baseline,
    },
    coverage: {
      status:
        checkedCount === coverageFacts.length
          ? "covered"
          : checkedCount === 0
            ? "uncovered"
            : "partially-covered",
      facts: coverageFacts,
      violations: coverageViolations,
    },
    findings,
    baselineDiff: {
      new: baselineDiff.new,
      matched: baselineDiff.matched,
      stale: baselineDiff.stale,
      counts: {
        newFindings: baselineDiff.new.length,
        matchedBaselineEntries: baselineDiff.matched.length,
        staleBaselineEntries: baselineDiff.stale.length,
        suppressedFindings,
      },
    },
    semanticDiff: {
      status: "not-requested",
    },
    cache,
    provenance: {
      backend: "languagetool",
      capabilityRevision: CAPABILITY_REVISION,
      productRevision: options.productRevision,
      bundleRevision: options.control.bundleRevision,
      corpusSchema: options.control.corpusSchema,
      policySchema: options.control.policy.schema,
      baselineSchema: options.control.baseline.schema,
      editorialRevision: options.control.editorial.revision,
    },
    errors: [],
    verdict: {
      status: verdictStatus,
      summary: {
        newFindings: baselineDiff.new.length,
        staleBaselineEntries: baselineDiff.stale.length,
        coverageViolations: coverageViolations.length,
        suppressedFindings,
      },
    },
  };
}

export async function analyzeEvaluationBundle(options: {
  evaluationId: string;
  tenantNamespace: string;
  accessConsumerId: string;
  detailLevel: "minimal" | "standard" | "diagnostic";
  inputDigest: string;
  bundle: InputBundle;
  productRevision: string;
  ctx: ExecutionContext;
  env?: Env;
}): Promise<EvaluationEvidence> {
  const chunk: EvaluationInputChunk = {
    schema: "language-tools/evaluation-input-chunk@1",
    chunkIndex: 0,
    totalChunks: 1,
    documents: options.bundle.corpus.documents,
  };
  const chunkResult = await analyzeEvaluationChunk({
    tenantScope: `${options.accessConsumerId}\u001f${options.tenantNamespace}`,
    policy: options.bundle.policy,
    chunk,
    ctx: options.ctx,
    ...(options.env ? { env: options.env } : {}),
  });
  const control = await controlForSingleChunkBundle(options.bundle, options.inputDigest);
  return buildEvaluationEvidence({
    evaluationId: options.evaluationId,
    tenantNamespace: options.tenantNamespace,
    detailLevel: options.detailLevel,
    inputDigest: options.inputDigest,
    control,
    chunkResults: [chunkResult],
    productRevision: options.productRevision,
  });
}

async function controlForSingleChunkBundle(
  bundle: InputBundle,
  inputDigest: string,
): Promise<EvaluationInputControl> {
  const [corpusDigest, policyDigest, baselineDigest] = await Promise.all([
    sha256Hex(canonicalJson(bundle.corpus)),
    sha256Hex(canonicalJson(bundle.policy)),
    sha256Hex(canonicalJson(bundle.baseline)),
  ]);
  const segmentCount = bundle.corpus.documents.reduce(
    (sum, document) => sum + document.segments.length,
    0,
  );
  const charCount = bundle.corpus.documents.reduce(
    (sum, document) =>
      sum + document.segments.reduce((inner, segment) => inner + segment.text.length, 0),
    0,
  );
  return evaluationInputControlSchema.parse({
    schema: "language-tools/evaluation-input-control@1",
    bundleRevision: bundle.bundleRevision,
    tenantNamespace: bundle.tenantNamespace,
    createdAt: bundle.createdAt,
    corpusSchema: bundle.corpus.schema,
    policy: bundle.policy,
    baseline: bundle.baseline,
    editorial: bundle.editorial,
    inputDigests: {
      bundle: inputDigest,
      corpus: `sha256:${corpusDigest}`,
      policy: `sha256:${policyDigest}`,
      baseline: `sha256:${baselineDigest}`,
    },
    counts: {
      documents: bundle.corpus.documents.length,
      segments: segmentCount,
      chars: charCount,
    },
    chunks: [
      {
        index: 0,
        artifactKey: "in-memory",
        resultArtifactKey: "in-memory",
        digest: `sha256:${"0".repeat(64)}`,
        documentCount: bundle.corpus.documents.length,
        segmentCount,
        charCount,
      },
    ],
  });
}

function summarizeChunkCache(
  analyzed: Awaited<ReturnType<typeof analyzeSegmentBatch>>,
  enabled: boolean,
): EvaluationChunkResult["cache"] {
  const artifactIds = [
    ...new Set(
      analyzed
        .map((output) => output.cache.artifactId)
        .filter((artifactId): artifactId is string => artifactId !== undefined),
    ),
  ].sort();
  return {
    status: enabled ? "enabled" : "disabled",
    hits: analyzed.filter((output) => output.cache.status === "hit").length,
    misses: analyzed.filter((output) => output.cache.status === "miss").length,
    writeFailures: analyzed.filter((output) => output.cache.writeFailed).length,
    invalidArtifacts: analyzed.filter((output) => output.cache.invalidArtifact).length,
    lookupFailures: analyzed.filter((output) => output.cache.lookupFailed).length,
    artifactIds,
  };
}

async function summarizeEvaluationCache(
  ordered: EvaluationChunkResult[],
  detailLevel: "minimal" | "standard" | "diagnostic",
): Promise<EvaluationEvidence["cache"]> {
  const artifactIds = [...new Set(ordered.flatMap((result) => result.cache.artifactIds))].sort();
  const enabled = ordered.some((result) => result.cache.status === "enabled");
  return {
    status: enabled ? "enabled" : "disabled",
    hits: ordered.reduce((sum, result) => sum + result.cache.hits, 0),
    misses: ordered.reduce((sum, result) => sum + result.cache.misses, 0),
    writeFailures: ordered.reduce((sum, result) => sum + result.cache.writeFailures, 0),
    invalidArtifacts: ordered.reduce((sum, result) => sum + result.cache.invalidArtifacts, 0),
    lookupFailures: ordered.reduce((sum, result) => sum + result.cache.lookupFailures, 0),
    ...(enabled ? { artifactDigest: `sha256:${await sha256Hex(canonicalJson(artifactIds))}` } : {}),
    ...(detailLevel === "diagnostic" && enabled
      ? {
          artifactIds: artifactIds.slice(0, DIAGNOSTIC_CACHE_ARTIFACT_ID_LIMIT),
          ...(artifactIds.length > DIAGNOSTIC_CACHE_ARTIFACT_ID_LIMIT
            ? { artifactIdsTruncated: true }
            : {}),
        }
      : {}),
  };
}

function evaluateCoveragePolicy(options: {
  policy: EditorialPolicy;
  documentId: string;
  segmentId: string;
  lang: string;
  capabilityStatus: EvaluationCoverageFact["status"];
  checked: boolean;
  violations: EvaluationEvidence["coverage"]["violations"];
}): void {
  const rule = options.policy.coverage.find((entry) => entry.lang === options.lang);
  if (!rule) {
    options.violations.push({
      segmentId: options.segmentId,
      documentId: options.documentId,
      lang: options.lang,
      coverageRule: "missing-policy",
      capabilityStatus: options.capabilityStatus,
      checked: options.checked,
      reason: "coverage policy does not contain an explicit rule for this language",
    });
    return;
  }

  if (rule.rule === "require-verified" && options.capabilityStatus !== "verified") {
    options.violations.push({
      segmentId: options.segmentId,
      documentId: options.documentId,
      lang: options.lang,
      coverageRule: rule.rule,
      capabilityStatus: options.capabilityStatus,
      checked: options.checked,
      reason: "language capability is not evidence-verified",
    });
    return;
  }

  if (
    rule.rule === "allow-spell-only" &&
    !["verified", "supported", "spell-only"].includes(options.capabilityStatus)
  ) {
    options.violations.push({
      segmentId: options.segmentId,
      documentId: options.documentId,
      lang: options.lang,
      coverageRule: rule.rule,
      capabilityStatus: options.capabilityStatus,
      checked: options.checked,
      reason: "language capability is below the spell-only evidence floor",
    });
    return;
  }

  if (
    rule.rule === "allow-uncovered" &&
    rule.expiresAt &&
    Date.parse(rule.expiresAt) <= Date.now()
  ) {
    options.violations.push({
      segmentId: options.segmentId,
      documentId: options.documentId,
      lang: options.lang,
      coverageRule: rule.rule,
      capabilityStatus: options.capabilityStatus,
      checked: options.checked,
      reason: "allow-uncovered allowance has expired",
    });
  }
}

function isSuppressedByEditorialPolicy(options: {
  policy: EditorialPolicy;
  documentId: string;
  segment: EvaluationInputChunk["documents"][number]["segments"][number];
  lang: string;
  finding: EvaluationFinding["finding"];
}): boolean {
  const scopeInput = {
    documentId: options.documentId,
    kind: options.segment.kind,
    lang: options.lang,
    ruleId: options.finding.rule.id,
  };
  return (
    options.policy.disabledRules.some(
      (entry) => entry.ruleId === options.finding.rule.id && scopeMatches(entry.scope, scopeInput),
    ) ||
    options.policy.allowTerms.some(
      (entry) =>
        entry.term === options.finding.matchedText && scopeMatches(entry.scope, scopeInput),
    )
  );
}

function scopeMatches(
  scope:
    | {
        lang?: string;
        ruleId?: string;
        segmentKind?: string;
        documentGlob?: string;
      }
    | undefined,
  input: {
    documentId: string;
    kind?: string;
    lang: string;
    ruleId: string;
  },
): boolean {
  if (!scope) {
    return true;
  }
  if (scope.lang && scope.lang !== input.lang) {
    return false;
  }
  if (scope.ruleId && scope.ruleId !== input.ruleId) {
    return false;
  }
  if (scope.segmentKind && scope.segmentKind !== input.kind) {
    return false;
  }
  if (scope.documentGlob && !globMatches(scope.documentGlob, input.documentId)) {
    return false;
  }
  return true;
}

function globMatches(pattern: string, value: string): boolean {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(value);
}

function diffBaseline(
  baseline: InputBundle["baseline"],
  findings: EvaluationFinding[],
): { new: string[]; matched: string[]; stale: string[] } {
  const baselineFingerprints = new Set(baseline.entries.map((entry) => entry.fingerprint));
  const findingFingerprints = new Set(findings.map((entry) => entry.finding.fingerprint));
  return {
    new: [...findingFingerprints].filter((fingerprint) => !baselineFingerprints.has(fingerprint)),
    matched: [...findingFingerprints].filter((fingerprint) =>
      baselineFingerprints.has(fingerprint),
    ),
    stale: [...baselineFingerprints].filter((fingerprint) => !findingFingerprints.has(fingerprint)),
  };
}
