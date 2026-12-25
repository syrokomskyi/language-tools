import {
  CAPABILITY_REVISION,
  EVALUATION_LIMITS,
  evaluationCreateRequestSchema,
  inputBundleSchema,
  type CoverageFact,
  type EvaluationCreateRequest,
  type EvaluationEvidence,
  type EvaluationFinding,
  type InputBundle,
} from "@warpgogol/language-tools";
import { capabilityStatusForLanguage } from "./capabilities.js";
import { analyzeSegment, mapWithConcurrency } from "./check.js";
import { backendLanguageCode, shapeFindingForDetailLevel } from "./languagetool.js";
import { canonicalJson, sha256Hex } from "./evaluation-crypto.js";
import { serviceError } from "./service-error.js";

const EVALUATION_ANALYSIS_CONCURRENCY = 2;
const MAX_ALLOW_UNCOVERED_MS = 90 * 24 * 60 * 60 * 1000;

export function parseEvaluationCreateRequest(bodyText: string): EvaluationCreateRequest {
  if (!bodyText) {
    throw serviceError(400, "invalid_request", "Request body must be a JSON object.", false);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(bodyText);
  } catch {
    throw serviceError(400, "invalid_request", "Request body must be valid JSON.", false);
  }

  const parsed = evaluationCreateRequestSchema.safeParse(payload);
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

  enforceEvaluationLimits(parsed.data);
  return parsed.data;
}

export function enforceEvaluationLimits(request: EvaluationCreateRequest): void {
  const documents = request.inputBundle.corpus.documents;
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

  enforceCoveragePolicyLimits(request.inputBundle);
}

export function parseStoredInputBundle(plaintext: string): InputBundle {
  let payload: unknown;
  try {
    payload = JSON.parse(plaintext);
  } catch {
    throw new Error("decrypted input bundle is not valid JSON");
  }
  const parsed = inputBundleSchema.safeParse(payload);
  if (!parsed.success) {
    throw new Error("decrypted input bundle does not match the typed contract");
  }
  enforceCoveragePolicyLimits(parsed.data);
  return parsed.data;
}

function enforceCoveragePolicyLimits(bundle: InputBundle): void {
  const createdAtMs = Date.parse(bundle.createdAt);
  const coverageLanguages = new Set<string>();
  bundle.policy.coverage.forEach((rule, index) => {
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
    if (rule.rule === "allow-uncovered" && rule.expiresAt && Number.isFinite(createdAtMs)) {
      const expiresAtMs = Date.parse(rule.expiresAt);
      if (Number.isFinite(expiresAtMs) && expiresAtMs - createdAtMs > MAX_ALLOW_UNCOVERED_MS) {
        throw serviceError(
          400,
          "invalid_request",
          "allow-uncovered coverage may not exceed 90 days per issuance.",
          false,
          { lang: rule.lang, coverageRuleIndex: index },
        );
      }
    }
  });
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
}): Promise<EvaluationEvidence> {
  const tenantScope = `${options.accessConsumerId}\u001f${options.tenantNamespace}`;
  const coverageFacts: CoverageFact[] = [];
  const coverageViolations: EvaluationEvidence["coverage"]["violations"] = [];
  const analyzable: Array<{
    document: InputBundle["corpus"]["documents"][number];
    segment: InputBundle["corpus"]["documents"][number]["segments"][number];
    effectiveLang: string;
    backendCode: NonNullable<ReturnType<typeof backendLanguageCode>>;
  }> = [];

  for (const document of options.bundle.corpus.documents) {
    for (const segment of document.segments) {
      const effectiveLang = segment.lang ?? document.lang;
      if (!effectiveLang) {
        throw new Error("evaluation segment is missing an effective language");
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
      evaluateCoveragePolicy({
        bundle: options.bundle,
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

  const analyzed = await mapWithConcurrency(
    analyzable,
    EVALUATION_ANALYSIS_CONCURRENCY,
    async (item) => {
      const result = await analyzeSegment({
        segment: item.segment,
        effectiveLang: item.effectiveLang,
        backendCode: item.backendCode,
        documentId: item.document.documentId,
        tenantScope,
        detailLevel: "standard",
        ctx: options.ctx,
      });
      return { item, result };
    },
  );

  const findings: EvaluationFinding[] = [];
  let suppressedFindings = 0;
  for (const { item, result } of analyzed) {
    for (const finding of result.findings) {
      if (
        isSuppressedByEditorialPolicy({
          bundle: options.bundle,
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
        finding: shapeFindingForDetailLevel(finding, options.detailLevel),
      });
    }
  }

  if (findings.length > EVALUATION_LIMITS.maxFindings) {
    throw new Error("evaluation finding volume exceeds the typed evidence limit");
  }

  const baselineDiff = diffBaseline(options.bundle, findings);
  const checkedCount = coverageFacts.filter((fact) => fact.checked).length;
  const verdictStatus =
    baselineDiff.new.length === 0 && coverageViolations.length === 0 ? "pass" : "fail-closed";
  const [corpusDigest, policyDigest, baselineDigest] = await Promise.all([
    sha256Hex(canonicalJson(options.bundle.corpus)),
    sha256Hex(canonicalJson(options.bundle.policy)),
    sha256Hex(canonicalJson(options.bundle.baseline)),
  ]);

  return {
    schema: "language-tools/evaluation-evidence@1",
    evaluationId: options.evaluationId,
    tenantNamespace: options.tenantNamespace,
    detailLevel: options.detailLevel,
    inputDigests: {
      bundle: options.inputDigest,
      corpus: `sha256:${corpusDigest}`,
      policy: `sha256:${policyDigest}`,
      baseline: `sha256:${baselineDigest}`,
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
    cache: {
      status: "disabled",
      hits: 0,
      misses: 0,
    },
    provenance: {
      backend: "languagetool",
      capabilityRevision: CAPABILITY_REVISION,
      productRevision: options.productRevision,
      bundleRevision: options.bundle.bundleRevision,
      corpusSchema: options.bundle.corpus.schema,
      policySchema: options.bundle.policy.schema,
      baselineSchema: options.bundle.baseline.schema,
      editorialRevision: options.bundle.editorial.revision,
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

function evaluateCoveragePolicy(options: {
  bundle: InputBundle;
  documentId: string;
  segmentId: string;
  lang: string;
  capabilityStatus: CoverageFact["status"];
  checked: boolean;
  violations: EvaluationEvidence["coverage"]["violations"];
}): void {
  const rule = options.bundle.policy.coverage.find((entry) => entry.lang === options.lang);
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
  bundle: InputBundle;
  documentId: string;
  segment: InputBundle["corpus"]["documents"][number]["segments"][number];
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
    options.bundle.policy.disabledRules.some(
      (entry) => entry.ruleId === options.finding.rule.id && scopeMatches(entry.scope, scopeInput),
    ) ||
    options.bundle.policy.allowTerms.some(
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
  bundle: InputBundle,
  findings: EvaluationFinding[],
): { new: string[]; matched: string[]; stale: string[] } {
  const baselineFingerprints = new Set(bundle.baseline.entries.map((entry) => entry.fingerprint));
  const findingFingerprints = new Set(findings.map((entry) => entry.finding.fingerprint));
  return {
    new: [...findingFingerprints].filter((fingerprint) => !baselineFingerprints.has(fingerprint)),
    matched: [...findingFingerprints].filter((fingerprint) =>
      baselineFingerprints.has(fingerprint),
    ),
    stale: [...baselineFingerprints].filter((fingerprint) => !findingFingerprints.has(fingerprint)),
  };
}
