import { z } from "zod";
import { CAPABILITY_REVISION } from "./constants.js";
import { languageStatusSchema, type CheckResponse } from "./schemas.js";

export const CONFORMANCE_FIXTURE_SCHEMA = "language-tools/conformance-fixture@2";
export const CONFORMANCE_REPORT_SCHEMA = "language-tools/conformance-report@2";
export const CONFORMANCE_DIMENSIONS = [
  "spelling",
  "grammar",
  "punctuation",
  "style",
  "clean",
] as const;
export const PUBLIC_GOLDEN_CORPUS_REVISION = "public-goldens-v1";
export const PUBLIC_GOLDEN_CAPABILITY_REVISION = CAPABILITY_REVISION;

const conformanceProvenanceSchema = z.strictObject({
  kind: z.literal("synthetic"),
  note: z.string().min(1).max(512),
});

const conformanceExpectedFindingSchema = z.strictObject({
  ruleId: z.string().min(1).max(256),
  offset: z.number().int().nonnegative(),
  length: z.number().int().positive(),
  matchedText: z.string().min(1),
});

const conformanceExpectationSchema = z.strictObject({
  coverageStatus: z.enum(["covered", "partially-covered", "uncovered"]),
  capabilityStatus: languageStatusSchema,
  checked: z.boolean(),
  findings: z.array(conformanceExpectedFindingSchema),
});

const conformanceCaseSchema = z.strictObject({
  id: z.string().min(1).max(128),
  lang: z.string().regex(/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/),
  dimension: z.enum(CONFORMANCE_DIMENSIONS),
  provenance: conformanceProvenanceSchema,
  documentId: z.string().min(1).max(256),
  unitRegistryRevision: z.string().min(1).max(256),
  unitId: z.string().min(1).max(256),
  unitKind: z.string().min(1).max(64),
  analysisProfile: z.enum(["prose", "fragment"]),
  text: z.string().min(1),
  expect: conformanceExpectationSchema,
});

export const conformanceCorpusSchema = z.strictObject({
  schema: z.literal(CONFORMANCE_FIXTURE_SCHEMA),
  revision: z.string().min(1).max(128),
  capabilityRevision: z.string().min(1).max(256),
  provenance: conformanceProvenanceSchema,
  cases: z.array(conformanceCaseSchema).min(1),
});

export const conformanceCaseResultSchema = z.strictObject({
  caseId: z.string(),
  lang: z.string(),
  dimension: z.enum(CONFORMANCE_DIMENSIONS),
  status: z.enum(["pass", "fail"]),
  failures: z.array(z.string()),
  findingCount: z.number().int().nonnegative(),
  coverageStatus: z.enum(["covered", "partially-covered", "uncovered"]).optional(),
  capabilityStatus: languageStatusSchema.optional(),
  checked: z.boolean().optional(),
});

export type ConformanceProvenance = z.infer<typeof conformanceProvenanceSchema>;
export type ConformanceExpectedFinding = z.infer<typeof conformanceExpectedFindingSchema>;
export type ConformanceExpectation = z.infer<typeof conformanceExpectationSchema>;
export type ConformanceCase = z.infer<typeof conformanceCaseSchema>;
export type ConformanceCorpus = z.infer<typeof conformanceCorpusSchema>;
export type ConformanceCaseResult = z.infer<typeof conformanceCaseResultSchema>;
export type ConformanceDimension = (typeof CONFORMANCE_DIMENSIONS)[number];

export function publicGoldensEvidence(capabilityRevision: string): "pass" | "not-run" {
  return capabilityRevision === PUBLIC_GOLDEN_CAPABILITY_REVISION ? "pass" : "not-run";
}

export function evaluateConformanceCase(
  testCase: ConformanceCase,
  response: CheckResponse,
  expectedTenantNamespace: string,
): ConformanceCaseResult {
  const failures: string[] = [];
  if (response.tenantNamespace !== expectedTenantNamespace) {
    failures.push(
      `tenant namespace mismatch: expected ${expectedTenantNamespace}, got ${response.tenantNamespace}`,
    );
  }
  if (response.documentId !== testCase.documentId) {
    failures.push(
      `document id mismatch: expected ${testCase.documentId}, got ${response.documentId}`,
    );
  }
  if (response.unitRegistryRevision !== testCase.unitRegistryRevision) {
    failures.push(
      `unit registry revision mismatch: expected ${testCase.unitRegistryRevision}, got ${response.unitRegistryRevision}`,
    );
  }
  if (response.coverage.status !== testCase.expect.coverageStatus) {
    failures.push(
      `coverage status mismatch: expected ${testCase.expect.coverageStatus}, got ${response.coverage.status}`,
    );
  }

  const fact = response.coverage.facts.find((entry) => entry.unitId === testCase.unitId);
  if (!fact) {
    failures.push(`missing coverage fact for unit ${testCase.unitId}`);
  } else {
    if (fact.lang !== testCase.lang) {
      failures.push(`coverage language mismatch: expected ${testCase.lang}, got ${fact.lang}`);
    }
    if (fact.status !== testCase.expect.capabilityStatus) {
      failures.push(
        `capability status mismatch: expected ${testCase.expect.capabilityStatus}, got ${fact.status}`,
      );
    }
    if (fact.checked !== testCase.expect.checked) {
      failures.push(`checked mismatch: expected ${testCase.expect.checked}, got ${fact.checked}`);
    }
  }

  const actualFindings = response.results
    .filter((result) => result.unitId === testCase.unitId)
    .flatMap((result) => result.findings);

  for (const expected of testCase.expect.findings) {
    const match = actualFindings.find(
      (finding) =>
        finding.rule?.id === expected.ruleId &&
        finding.offset === expected.offset &&
        finding.length === expected.length &&
        finding.matchedText === expected.matchedText,
    );
    if (!match) {
      failures.push(
        `missing expected finding ${expected.ruleId} at offset ${expected.offset} length ${expected.length}`,
      );
    }
  }

  if (testCase.expect.findings.length === 0 && actualFindings.length > 0) {
    failures.push(
      `expected clean unit but received ${actualFindings.length} finding(s): ${actualFindings
        .map((finding) => finding.rule?.id ?? "<unknown>")
        .join(", ")}`,
    );
  }

  const expectedRuleIds = new Set(testCase.expect.findings.map((finding) => finding.ruleId));
  const unexpectedFindings = actualFindings.filter(
    (finding) => !expectedRuleIds.has(finding.rule?.id ?? ""),
  );
  if (unexpectedFindings.length > 0) {
    failures.push(
      `unexpected finding(s): ${unexpectedFindings
        .map((finding) => finding.rule?.id ?? "<unknown>")
        .join(", ")}`,
    );
  }

  return {
    caseId: testCase.id,
    lang: testCase.lang,
    dimension: testCase.dimension,
    status: failures.length === 0 ? "pass" : "fail",
    failures,
    findingCount: actualFindings.length,
    coverageStatus: response.coverage.status,
    capabilityStatus: fact?.status,
    checked: fact?.checked,
  };
}
