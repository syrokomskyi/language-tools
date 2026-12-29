import {
  ANALYSIS_PROFILE_MATRIX_REVISION,
  CAPABILITY_REVISION,
  EVALUATION_LIMITS,
  RESULT_BYTE_LIMITS,
  aggregateExcludedUnitsAccounting,
  computeCapabilityCompositionDigest,
  evaluationCreateRequestSchema,
  evaluationInputArtifactCreateRequestSchema,
  inputBundleCounts,
  summarizeEvaluationInputBundle,
  type EditorialPolicy,
  type EditorialPolicyScope,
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
  createEvaluationInputChunks,
  evaluationInputControlSchema,
  type EvaluationChunkResult,
  type EvaluationInputChunk,
  type EvaluationInputControl,
} from "./evaluation-chunks.js";
import { canonicalJson, sha256Hex } from "./evaluation-crypto.js";
import { analyzeUnitBatch } from "./segment-analysis.js";
import { enforceJsonByteLimit } from "./output-bytes.js";
import { serviceError } from "./service-error.js";

const EVALUATION_ANALYSIS_CONCURRENCY = 2;
const EVALUATION_CACHE_LOOKUP_CONCURRENCY = 6;
const DIAGNOSTIC_CACHE_ARTIFACT_ID_LIMIT = 16;

export { inputBundleCounts, summarizeEvaluationInputBundle };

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

  let unitCount = 0;
  let totalChars = 0;
  for (const document of documents) {
    for (const unit of document.units) {
      unitCount += 1;
      totalChars += unit.text.length;
      if (unit.text.length > EVALUATION_LIMITS.maxUnitChars) {
        throw serviceError(
          413,
          "payload_too_large",
          "An evaluation unit exceeds the typed text length limit.",
          false,
          {
            limit: "maxUnitChars",
            max: EVALUATION_LIMITS.maxUnitChars,
            actual: unit.text.length,
            unitId: unit.unitId,
          },
        );
      }
    }
  }

  if (unitCount > EVALUATION_LIMITS.maxUnits) {
    throw serviceError(413, "payload_too_large", "Too many units in one evaluation.", false, {
      limit: "maxUnits",
      max: EVALUATION_LIMITS.maxUnits,
      actual: unitCount,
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
        "Coverage policy may contain only one rule per language in v2.",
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
    unit: EvaluationInputChunk["documents"][number]["units"][number];
    effectiveLang: string;
    backendCode: NonNullable<ReturnType<typeof backendLanguageCode>>;
  }> = [];

  for (const document of options.chunk.documents) {
    for (const unit of document.units) {
      const effectiveLang = unit.lang ?? document.lang;
      if (!effectiveLang) {
        throw new Error("evaluation unit is missing an effective language");
      }
      const status = capabilityStatusForLanguage(effectiveLang);
      const backendCode = backendLanguageCode(effectiveLang);
      const checked = status !== "unsupported" && backendCode !== undefined;
      coverageFacts.push({
        documentId: document.documentId,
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
      evaluateCoveragePolicy({
        policy: options.policy,
        documentId: document.documentId,
        unitId: unit.unitId,
        unitKind: unit.unitKind,
        analysisProfile: unit.analysisProfile,
        lang: effectiveLang,
        capabilityStatus: status,
        checked,
        violations: coverageViolations,
      });
      if (checked && backendCode) {
        analyzable.push({ document, unit, effectiveLang, backendCode });
      }
    }
  }

  const analyzed = await analyzeUnitBatch({
    items: analyzable.map((item) => ({
      documentId: item.document.documentId,
      unit: item.unit,
      effectiveLang: item.effectiveLang,
      backendCode: item.backendCode,
    })),
    tenantScope: options.tenantScope,
    ctx: options.ctx,
    concurrency: EVALUATION_ANALYSIS_CONCURRENCY,
    cacheConcurrency: EVALUATION_CACHE_LOOKUP_CONCURRENCY,
    backendSaturation: "retry",
    cachePack: { enabled: true },
    ...(options.env ? { env: options.env } : {}),
  });

  const findings: EvaluationFinding[] = [];
  let suppressedFindings = 0;
  analyzed.forEach((output, index) => {
    const item = analyzable[index];
    if (!item) {
      throw new Error("evaluation unit analysis result index is missing");
    }
    for (const finding of output.findings) {
      if (
        isSuppressedByEditorialPolicy({
          policy: options.policy,
          documentId: item.document.documentId,
          unit: item.unit,
          lang: item.effectiveLang,
          finding,
        })
      ) {
        suppressedFindings += 1;
        continue;
      }
      findings.push({
        documentId: item.document.documentId,
        unitId: item.unit.unitId,
        lang: item.effectiveLang,
        unitKind: item.unit.unitKind,
        analysisProfile: item.unit.analysisProfile,
        finding,
      });
    }
  });

  return {
    schema: "language-tools/evaluation-chunk-result@2",
    chunkIndex: options.chunk.chunkIndex,
    coverageFacts,
    coverageViolations,
    findings,
    suppressedFindings,
    cache: summarizeChunkCache(analyzed, options.env !== undefined),
  };
}

// @ai-invariant[INV-unit-evidence-01]: Evaluation evidence identifies evaluated inventory by semantic unitId, carries producer registry provenance and active matrix provenance, and derives evaluated/excluded counts only from plaintext-free control accounting. (checked-by: test:packages/worker/test/evaluation-engine.test.ts, test:packages/worker/test/segment-analysis.test.ts)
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

  const evidence: EvaluationEvidence = {
    schema: "language-tools/evaluation-evidence@2",
    evaluationId: options.evaluationId,
    tenantNamespace: options.tenantNamespace,
    detailLevel: options.detailLevel,
    inputDigests: {
      bundle: options.inputDigest,
      corpus: options.control.inputDigests.corpus,
      policy: options.control.inputDigests.policy,
      baseline: options.control.inputDigests.baseline,
    },
    counts: options.control.counts,
    excludedUnits: options.control.excludedUnits,
    unitRegistryRevisions: options.control.unitRegistryRevisions,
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
      capabilityCompositionDigest: await computeCapabilityCompositionDigest(),
      analysisProfileMatrix: {
        revision: ANALYSIS_PROFILE_MATRIX_REVISION,
      },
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
  enforceJsonByteLimit({
    value: evidence,
    maxBytes: RESULT_BYTE_LIMITS.maxEvaluationEvidenceBytes,
    limit: "maxEvaluationEvidenceBytes",
    message: "Evaluation evidence exceeds the typed artifact byte limit.",
  });
  return evidence;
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
  const chunks = createEvaluationInputChunks(options.bundle);
  const chunkResults: EvaluationChunkResult[] = [];
  for (const chunk of chunks) {
    chunkResults.push(
      await analyzeEvaluationChunk({
        tenantScope: `${options.accessConsumerId}\u001f${options.tenantNamespace}`,
        policy: options.bundle.policy,
        chunk,
        ctx: options.ctx,
        ...(options.env ? { env: options.env } : {}),
      }),
    );
  }
  const control = await controlForDirectBundle(options.bundle, options.inputDigest, chunks);
  return buildEvaluationEvidence({
    evaluationId: options.evaluationId,
    tenantNamespace: options.tenantNamespace,
    detailLevel: options.detailLevel,
    inputDigest: options.inputDigest,
    control,
    chunkResults,
    productRevision: options.productRevision,
  });
}

async function controlForDirectBundle(
  bundle: InputBundle,
  inputDigest: string,
  chunks: EvaluationInputChunk[],
): Promise<EvaluationInputControl> {
  const summary = await summarizeEvaluationInputBundle(bundle);
  const excludedUnits = await aggregateExcludedUnitsAccounting(bundle.corpus.documents);
  const chunkDescriptors = await Promise.all(
    chunks.map(async (chunk) => ({
      index: chunk.chunkIndex,
      artifactKey: "in-memory",
      resultArtifactKey: "in-memory",
      digest: `sha256:${await sha256Hex(canonicalJson(chunk))}`,
      documentCount: chunk.documents.length,
      unitCount: chunk.documents.reduce((sum, document) => sum + document.units.length, 0),
      charCount: chunk.documents.reduce(
        (sum, document) => sum + document.units.reduce((inner, unit) => inner + unit.text.length, 0),
        0,
      ),
    })),
  );
  return evaluationInputControlSchema.parse({
    schema: "language-tools/evaluation-input-control@2",
    bundleRevision: bundle.bundleRevision,
    tenantNamespace: bundle.tenantNamespace,
    createdAt: bundle.createdAt,
    corpusSchema: bundle.corpus.schema,
    policy: bundle.policy,
    baseline: bundle.baseline,
    editorial: bundle.editorial,
    inputDigests: {
      bundle: inputDigest,
      corpus: summary.digests.corpus,
      policy: summary.digests.policy,
      baseline: summary.digests.baseline,
    },
    counts: inputBundleCounts(bundle),
    excludedUnits,
    unitRegistryRevisions: bundle.corpus.documents.map((document) => ({
      documentId: document.documentId,
      unitRegistryRevision: document.unitRegistryRevision,
    })),
    chunks: chunkDescriptors,
  });
}

function summarizeChunkCache(
  analyzed: Awaited<ReturnType<typeof analyzeUnitBatch>>,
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
  unitId: string;
  unitKind: string;
  analysisProfile: "prose" | "fragment";
  lang: string;
  capabilityStatus: EvaluationCoverageFact["status"];
  checked: boolean;
  violations: EvaluationEvidence["coverage"]["violations"];
}): void {
  const base = {
    documentId: options.documentId,
    unitId: options.unitId,
    unitKind: options.unitKind,
    analysisProfile: options.analysisProfile,
    lang: options.lang,
    capabilityStatus: options.capabilityStatus,
    checked: options.checked,
  };
  const rule = options.policy.coverage.find((entry) => entry.lang === options.lang);
  if (!rule) {
    options.violations.push({
      ...base,
      coverageRule: "missing-policy",
      reason: "coverage policy does not contain an explicit rule for this language",
    });
    return;
  }

  if (rule.rule === "require-verified" && options.capabilityStatus !== "verified") {
    options.violations.push({
      ...base,
      coverageRule: rule.rule,
      reason: "language capability is not evidence-verified",
    });
    return;
  }

  if (
    rule.rule === "allow-spell-only" &&
    !["verified", "supported", "spell-only"].includes(options.capabilityStatus)
  ) {
    options.violations.push({
      ...base,
      coverageRule: rule.rule,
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
      ...base,
      coverageRule: rule.rule,
      reason: "allow-uncovered allowance has expired",
    });
  }
}

function isSuppressedByEditorialPolicy(options: {
  policy: EditorialPolicy;
  documentId: string;
  unit: EvaluationInputChunk["documents"][number]["units"][number];
  lang: string;
  finding: EvaluationFinding["finding"];
}): boolean {
  const scopeInput = {
    documentId: options.documentId,
    unitId: options.unit.unitId,
    unitKind: options.unit.unitKind,
    analysisProfile: options.unit.analysisProfile,
    lang: options.lang,
    ruleId: options.finding.rule.id,
  };
  // Exact-term matching compares the untruncated backend match reconstructed
  // from the unit text and its UTF-16 span; the public matchedText display
  // prefix is never a policy input.
  const exactMatchedText = options.unit.text.slice(
    options.finding.offset,
    options.finding.offset + options.finding.length,
  );
  return (
    options.policy.disabledRules.some(
      (entry) => entry.ruleId === options.finding.rule.id && scopeMatches(entry.scope, scopeInput),
    ) ||
    options.policy.allowTerms.some(
      (entry) =>
        entry.term === exactMatchedText && scopeMatches(entry.scope, scopeInput),
    )
  );
}

function scopeMatches(
  scope: EditorialPolicyScope | undefined,
  input: {
    documentId: string;
    unitId: string;
    unitKind: string;
    analysisProfile: "prose" | "fragment";
    lang: string;
    ruleId: string;
  },
): boolean {
  if (!scope) {
    return true;
  }
  if (scope.lang !== undefined && scope.lang !== input.lang) {
    return false;
  }
  if (scope.ruleId !== undefined && scope.ruleId !== input.ruleId) {
    return false;
  }
  if (scope.unitKind !== undefined && scope.unitKind !== input.unitKind) {
    return false;
  }
  if (scope.analysisProfile !== undefined && scope.analysisProfile !== input.analysisProfile) {
    return false;
  }
  if (scope.documentId !== undefined && scope.documentId !== input.documentId) {
    return false;
  }
  if (scope.unitId !== undefined && scope.unitId !== input.unitId) {
    return false;
  }
  return true;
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
