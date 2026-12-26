#!/usr/bin/env node
import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { parse as parseYaml } from "yaml";

const root = fileURLToPath(new URL("..", import.meta.url));
const defaultTokenEnv = `${root}/artifacts/provisioning/dev-service-token.env`;
const DOCUMENTED_NEW_FINDING_CLASSES = {
  UPPERCASE_SENTENCE_START: "segment-atomic-sentence-context",
  COMMA_PARENTHESIS_WHITESPACE: "segment-atomic-punctuation-context",
  ALT_SPELLING: "uk-spelling-standard-diff",
};
const MIGRATION_POLICY_NOTE =
  "measurement proposal only; reference fingerprints are scoped to the measurement Access consumer; " +
  "consumer migration must re-key from service-returned fingerprints and operator acceptance is required before consumer cutover";

const {
  computeFindingFingerprint,
  evaluationCreateRequestSchema,
  evaluationEvidenceSchema,
  evaluationInputArtifactCreateRequestSchema,
  inputBundleSchema,
  migrationExceptionLedgerSchema,
  shadowReconciliationReportSchema,
  sha256Hex,
  summarizeEvaluationInputBundle,
} = await import(new URL("../packages/language-tools/dist/index.js", import.meta.url));

const rawArgs = process.argv.slice(2);
const options = parseArgs(rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs);
const required = [
  "createRequest",
  "evidenceFile",
  "baseline",
  "config",
  "output",
  "artifactRequestOutput",
  "exceptionLedgerOutput",
  "bundleRevision",
  "editorialRevision",
  "coverageExpiresAt",
  "exceptionOwner",
  "exceptionExpiresAt",
  "reviewCadence",
  "systemId",
];
if (required.some((name) => !options[name])) {
  console.error(
    "Usage: node scripts/probe-shadow-migration.mjs " +
      "--create-request <create.json> --evidence-file <evidence.json> --baseline <grammar-baseline.yaml> " +
      "--config <grammar.yaml> --output <report.json> --artifact-request-output <artifact-request.json> " +
      "--exception-ledger-output <exceptions.json> --bundle-revision <rev> --editorial-revision <rev> " +
      "--coverage-expires-at <iso> --exception-owner <owner> --exception-expires-at <iso> " +
      "--review-cadence <every-release|before-cutover|weekly|monthly> --system-id <id> " +
      "[--token-env <path>] [--idempotency-key <key>] [--bundle-created-at <iso>]",
  );
  process.exit(2);
}
if (!["every-release", "before-cutover", "weekly", "monthly"].includes(options.reviewCadence)) {
  throw new Error("--review-cadence must be every-release, before-cutover, weekly, or monthly");
}

const createRequestPath = resolve(options.createRequest);
const evidencePath = resolve(options.evidenceFile);
const baselinePath = resolve(options.baseline);
const configPath = resolve(options.config);
const outputPath = resolve(options.output);
const artifactRequestOutputPath = resolve(options.artifactRequestOutput);
const exceptionLedgerOutputPath = resolve(options.exceptionLedgerOutput);

const createRequestBytes = await readFile(createRequestPath);
const evidenceBytes = await readFile(evidencePath);
const baselineBytes = await readFile(baselinePath);
const configBytes = await readFile(configPath);

const createRequest = evaluationCreateRequestSchema.parse(
  JSON.parse(createRequestBytes.toString("utf8")),
);
if (!createRequest.inputBundle) {
  throw new Error(
    "shadow migration probe requires an evaluation create request with inline inputBundle",
  );
}
const evidence = evaluationEvidenceSchema.parse(JSON.parse(evidenceBytes.toString("utf8")));
const legacyBaseline = parseYaml(baselineBytes.toString("utf8"));
const legacyConfig = parseYaml(configBytes.toString("utf8"));

validateLegacyBaseline(legacyBaseline);
validateLegacyConfig(legacyConfig);

if (evidence.tenantNamespace !== createRequest.tenantNamespace) {
  throw new Error(
    `tenant namespace mismatch: create ${createRequest.tenantNamespace}, evidence ${evidence.tenantNamespace}`,
  );
}
if (evidence.detailLevel !== createRequest.detailLevel) {
  throw new Error(
    `detail level mismatch: create ${createRequest.detailLevel}, evidence ${evidence.detailLevel}`,
  );
}

const originalSummary = await summarizeEvaluationInputBundle(createRequest.inputBundle);
if (originalSummary.digests.bundle !== evidence.inputDigests.bundle) {
  throw new Error(
    "create request input bundle digest does not match the evidence input digest; refusing cross-artifact reconciliation",
  );
}

const accessConsumerId = await readAccessConsumerId(resolve(options.tokenEnv ?? defaultTokenEnv));
const tenantScope = `${accessConsumerId}\u001f${createRequest.tenantNamespace}`;
const accessConsumerDigest = `sha256:${await sha256Hex(accessConsumerId)}`;
const evidenceArtifactDigest = `sha256:${await sha256Hex(evidenceBytes)}`;
const baselineArtifactDigest = `sha256:${await sha256Hex(baselineBytes)}`;
const configArtifactDigest = `sha256:${await sha256Hex(configBytes)}`;
const migrationEvidenceRefs = [
  evidenceArtifactDigest,
  baselineArtifactDigest,
  configArtifactDigest,
  artifactDigest(createRequestBytes),
];
const generatedAt = new Date().toISOString();
const bundleCreatedAt = options.bundleCreatedAt ?? generatedAt;

const corpusModel = buildCorpusModel(createRequest.inputBundle);
const findingRecords = await buildFindingRecords({
  evidence,
  corpusModel,
  tenantScope,
});
const fingerprintValidationFailures = findingRecords.filter(
  (record) => record.originalFingerprint !== record.item.finding.fingerprint,
).length;
if (fingerprintValidationFailures > 0) {
  throw new Error(
    `${fingerprintValidationFailures} evidence fingerprint(s) do not reproduce from the typed contract inputs`,
  );
}

const legacyModel = buildLegacyModel({
  baseline: legacyBaseline,
  config: legacyConfig,
  findingRecords,
});
const reconciliation = reconcileLegacyBaseline({
  legacyModel,
  corpusModel,
  evidenceBytes,
  baselineBytes,
  migrationEvidenceRefs,
  generatedAt,
  exceptionOwner: options.exceptionOwner,
  exceptionExpiresAt: options.exceptionExpiresAt,
  reviewCadence: options.reviewCadence,
});

const adaptedBundle = buildAdaptedInputBundle({
  sourceBundle: createRequest.inputBundle,
  corpusModel,
  legacyConfig,
  reconciliation,
  bundleRevision: options.bundleRevision,
  editorialRevision: options.editorialRevision,
  coverageExpiresAt: options.coverageExpiresAt,
  generatedAt: bundleCreatedAt,
});
const parsedAdaptedBundle = inputBundleSchema.parse(adaptedBundle);
assertCorpusProjectionPreserved(createRequest.inputBundle, parsedAdaptedBundle);
const adaptedSummary = await summarizeEvaluationInputBundle(parsedAdaptedBundle);

const artifactRequest = evaluationInputArtifactCreateRequestSchema.parse({
  schema: "language-tools/evaluation-input-artifact-create@1",
  tenantNamespace: createRequest.tenantNamespace,
  inputBundle: parsedAdaptedBundle,
  client: {
    name: "language-tools-shadow-migration-probe",
    version: "0.1.0",
  },
  ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
});
const artifactRequestText = `${JSON.stringify(artifactRequest, null, 2)}\n`;
const artifactRequestBytes = Buffer.byteLength(artifactRequestText, "utf8");
const artifactRequestDigest = digestHex(artifactRequestText);

const inputRefs = [
  artifactFacts("shadow-input-request", createRequestPath, createRequestBytes),
  artifactFacts("evaluation-evidence", evidencePath, evidenceBytes),
  artifactFacts("legacy-baseline", baselinePath, baselineBytes),
  artifactFacts("legacy-config", configPath, configBytes),
  {
    role: "adapted-artifact-request",
    path: artifactRequestOutputPath,
    bytes: artifactRequestBytes,
    sha256: artifactRequestDigest,
  },
];
const exceptionLedger = migrationExceptionLedgerSchema.parse({
  schema: "language-tools/migration-exception-ledger@1",
  generatedAt,
  subject: {
    tenantNamespace: createRequest.tenantNamespace,
    accessConsumerDigest,
    systemId: options.systemId,
    bundleRevision: options.bundleRevision,
    evaluationId: evidence.evaluationId,
  },
  inputs: inputRefs,
  policy: {
    status: "measurement-proposal",
    note: MIGRATION_POLICY_NOTE,
  },
  exceptions: reconciliation.exceptions,
});

const diffEntries = buildDiffEntries({
  findingRecords,
  reconciliation,
  legacyModel,
  legacyConfig,
  corpusModel,
  evidence,
});
const countsByClass = countBy(diffEntries, (entry) => entry.class);
const countsByClassification = countBy(diffEntries, (entry) => entry.classification);
const verdict = buildVerdict({
  diffEntries,
  exceptionCount: reconciliation.exceptions.length,
});

const report = shadowReconciliationReportSchema.parse({
  schema: "language-tools/shadow-reconciliation-report@1",
  generatedAt,
  subject: {
    tenantNamespace: createRequest.tenantNamespace,
    accessConsumerDigest,
    systemId: options.systemId,
    bundleRevision: options.bundleRevision,
    evaluationId: evidence.evaluationId,
  },
  inputs: inputRefs,
  summary: {
    totalEntries: diffEntries.length,
    countsByClass: objectToCountArray(countsByClass, "class"),
    countsByClassification: objectToCountArray(countsByClassification, "classification"),
    policySuppressedFindings: findingRecords.filter((record) => record.ignoredByPolicy).length,
    coverageDeltaCount: countsByClass["coverage-delta"] ?? 0,
    baseline: {
      inputEntries: legacyBaseline.entries.length,
      uniqueExactKeys: reconciliation.uniqueExactKeys,
      duplicateExactEntries: legacyBaseline.entries.length - reconciliation.uniqueExactKeys,
      rekeyedLegacyKeys: reconciliation.rekeyedLegacyKeys.size,
      rekeyedBaselineEntries: reconciliation.rekeyedFingerprints.size,
      exceptionCount: reconciliation.exceptions.length,
    },
    exceptionReasons: objectToCountArray(
      countBy(reconciliation.exceptions, (exception) => exception.reasonClass),
      "reasonClass",
    ),
    identity: corpusModel.identityStats,
    adaptedInput: {
      digests: adaptedSummary.digests,
      counts: adaptedSummary.counts,
      inputBytes: adaptedSummary.inputBytes,
    },
    policy: {
      allowTerms: parsedAdaptedBundle.policy.allowTerms.length,
      disabledRules: parsedAdaptedBundle.policy.disabledRules.length,
      coverageRules: parsedAdaptedBundle.policy.coverage.length,
    },
    verification: {
      sourceBundleDigestMatchesEvidence: true,
      corpusProjectionMatchesSource: true,
      findingsReproduced: findingRecords.length,
      fingerprintValidationFailures,
    },
  },
  entries: diffEntries,
  notes: [
    "Reference fingerprints are scoped to the measurement Access consumer; a real consumer must re-key from fingerprints returned by its own shadow evaluation.",
    "The adapted artifact request is reference migration evidence, not production migration or consumer-cutover authorization.",
  ],
  verdict,
});

await mkdir(dirname(outputPath), { recursive: true });
await mkdir(dirname(artifactRequestOutputPath), { recursive: true });
await mkdir(dirname(exceptionLedgerOutputPath), { recursive: true });
await writeFile(artifactRequestOutputPath, artifactRequestText, "utf8");
await chmod(artifactRequestOutputPath, 0o600);
await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
await chmod(outputPath, 0o600);
await writeFile(exceptionLedgerOutputPath, `${JSON.stringify(exceptionLedger, null, 2)}\n`, "utf8");
await chmod(exceptionLedgerOutputPath, 0o600);

if (verdict.status === "fail") {
  process.exitCode = 1;
}

console.log(
  JSON.stringify(
    {
      outputPath,
      artifactRequestOutputPath,
      exceptionLedgerOutputPath,
      verdict,
      identity: corpusModel.identityStats,
      adaptedInput: {
        digests: adaptedSummary.digests,
        counts: adaptedSummary.counts,
        inputBytes: adaptedSummary.inputBytes,
      },
      baseline: report.summary.baseline,
      countsByClass: report.summary.countsByClass,
      countsByClassification: report.summary.countsByClassification,
      exceptionReasons: countBy(reconciliation.exceptions, (exception) => exception.reasonClass),
      fingerprintValidation: {
        findings: findingRecords.length,
        failures: fingerprintValidationFailures,
      },
    },
    null,
    2,
  ),
);

function parseArgs(args) {
  const values = new Map();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith("--")) {
      continue;
    }
    const name = arg.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    const next = args[index + 1];
    if (next === undefined || next.startsWith("--")) {
      throw new Error(`--${name} requires a value`);
    }
    values.set(name, next);
    index += 1;
  }
  return Object.fromEntries(values);
}

async function readAccessConsumerId(path) {
  const text = await readFile(path, "utf8");
  const values = Object.fromEntries(
    text
      .split("\n")
      .filter((line) => line && !line.startsWith("#"))
      .map((line) => {
        const index = line.indexOf("=");
        return [line.slice(0, index), line.slice(index + 1)];
      }),
  );
  if (!values.CF_ACCESS_CLIENT_ID) {
    throw new Error(`CF_ACCESS_CLIENT_ID is missing in ${path}`);
  }
  return values.CF_ACCESS_CLIENT_ID;
}

function validateLegacyBaseline(value) {
  if (value?.schema !== "werkstatt/grammar-baseline@1" || !Array.isArray(value.entries)) {
    throw new Error("legacy baseline is not werkstatt/grammar-baseline@1");
  }
  value.entries.forEach((entry, index) => {
    for (const field of ["route", "lang", "path", "ruleId", "match", "message"]) {
      if (typeof entry?.[field] !== "string") {
        throw new Error(`legacy baseline entry ${index} is missing string field ${field}`);
      }
    }
    for (const field of ["route", "lang", "path", "ruleId", "match"]) {
      if (entry[field].includes("\0")) {
        throw new Error(
          `legacy baseline entry ${index} field ${field} contains the NUL key delimiter`,
        );
      }
    }
  });
}

function validateLegacyConfig(value) {
  if (value?.schema !== "werkstatt/grammar-config@1") {
    throw new Error("legacy config is not werkstatt/grammar-config@1");
  }
  if (value.languages === null || typeof value.languages !== "object") {
    throw new Error("legacy config languages must be a map");
  }
  if (!Array.isArray(value.ignoreWords ?? [])) {
    throw new Error("legacy config ignoreWords must be an array when present");
  }
}

function buildCorpusModel(bundle) {
  const segmentByCompositeId = new Map();
  const adaptedDocuments = [];
  const identityIssues = [];
  let maxDocumentIdLength = 0;
  let maxSegmentPathLength = 0;
  let segmentCount = 0;

  for (const document of bundle.corpus.documents) {
    maxDocumentIdLength = Math.max(maxDocumentIdLength, document.documentId.length);
    if (document.documentId.includes("\0")) {
      identityIssues.push(`${document.documentId} contains the NUL composite-id delimiter`);
    }
    const seenPaths = new Set();
    const adaptedSegments = [];
    for (const segment of document.segments) {
      segmentCount += 1;
      const path = segment.locator?.label;
      if (!path) {
        identityIssues.push(`${document.documentId}/${segment.segmentId} has no locator label`);
        continue;
      }
      if (segment.segmentId.includes("\0") || path.includes("\0")) {
        identityIssues.push(
          `${document.documentId}/${segment.segmentId} contains the NUL key delimiter`,
        );
      }
      maxSegmentPathLength = Math.max(maxSegmentPathLength, path.length);
      if (path.length > 256) {
        identityIssues.push(`${document.documentId}/${segment.segmentId} path exceeds 256 chars`);
      }
      if (seenPaths.has(path)) {
        identityIssues.push(`${document.documentId}/${path} is not unique within the document`);
      }
      seenPaths.add(path);
      const compositeId = `${document.documentId}\0${segment.segmentId}`;
      if (segmentByCompositeId.has(compositeId)) {
        identityIssues.push(`${document.documentId}/${segment.segmentId} is duplicated`);
      }
      const record = {
        document,
        segment,
        path,
        adaptedDocumentId: document.documentId,
        adaptedSegmentId: path,
      };
      segmentByCompositeId.set(compositeId, record);
      const { locator: _locator, ...withoutLocator } = segment;
      adaptedSegments.push({
        ...withoutLocator,
        segmentId: path,
      });
    }
    adaptedDocuments.push({
      ...document,
      segments: adaptedSegments,
    });
  }

  if (identityIssues.length > 0) {
    throw new Error(`route/path identity is not migration-safe: ${identityIssues.length} issue(s)`);
  }

  return {
    segmentByCompositeId,
    adaptedDocuments,
    identityStats: {
      strategy: "documentId=route;segmentId=legacy-element-path",
      documents: bundle.corpus.documents.length,
      segments: segmentCount,
      maxDocumentIdLength,
      maxSegmentPathLength,
      identityIssues: identityIssues.length,
    },
  };
}

async function buildFindingRecords(options) {
  const records = [];
  for (const item of options.evidence.findings ?? []) {
    const compositeId = `${item.documentId}\0${item.segmentId}`;
    const corpusSegment = options.corpusModel.segmentByCompositeId.get(compositeId);
    if (!corpusSegment) {
      throw new Error(
        `finding does not map to corpus segment: ${item.documentId}/${item.segmentId}`,
      );
    }
    const finding = item.finding;
    const exactMatchedText = corpusSegment.segment.text.slice(
      finding.offset,
      finding.offset + finding.length,
    );
    if (exactMatchedText !== finding.matchedText) {
      throw new Error(
        `finding offset/length/matched-text mismatch: ${item.documentId}/${item.segmentId}`,
      );
    }
    const matchedTextHash = await sha256Hex(finding.matchedText);
    const common = {
      tenantScope: options.tenantScope,
      documentId: item.documentId,
      offsetStart: finding.offset,
      offsetEnd: finding.offset + finding.length,
      ruleId: finding.rule.id,
      matchedTextHash,
    };
    const originalFingerprint = await computeFindingFingerprint({
      ...common,
      segmentId: item.segmentId,
    });
    const adaptedFingerprint = await computeFindingFingerprint({
      ...common,
      segmentId: corpusSegment.adaptedSegmentId,
    });
    if (
      item.lang.includes("\0") ||
      finding.rule.id.includes("\0") ||
      finding.matchedText.includes("\0")
    ) {
      throw new Error(
        `finding key material contains the NUL key delimiter: ${item.documentId}/${item.segmentId}`,
      );
    }
    const exactKey = legacyKey({
      route: item.documentId,
      lang: item.lang,
      path: corpusSegment.path,
      ruleId: finding.rule.id,
      match: finding.matchedText,
    });
    records.push({
      item,
      corpusSegment,
      exactKey,
      positionalKey: positionalLegacyKey(exactKey),
      exactKeyDigest: digestHex(exactKey),
      originalFingerprint,
      adaptedFingerprint,
      ignoredByPolicy: false,
    });
  }
  return records;
}

function buildLegacyModel(options) {
  const ignoredWords = new Set(options.config.ignoreWords ?? []);
  for (const record of options.findingRecords) {
    record.ignoredByPolicy = ignoredWords.has(record.item.finding.matchedText);
  }

  const activeRecords = options.findingRecords.filter((record) => !record.ignoredByPolicy);
  const exactFindings = new Map();
  const positionalFindings = new Map();
  for (const record of activeRecords) {
    pushMapArray(exactFindings, record.exactKey, record);
    pushMapArray(positionalFindings, record.positionalKey, record);
  }

  const uniqueEntries = new Map();
  const positionalBaselineExactKeys = new Map();
  for (const [index, entry] of options.baseline.entries.entries()) {
    const key = legacyKey(entry);
    if (!uniqueEntries.has(key)) {
      uniqueEntries.set(key, { entry, firstIndex: index, duplicates: 0 });
    } else {
      uniqueEntries.get(key).duplicates += 1;
    }
    const positionalKey = legacyKey(entry, true);
    if (!positionalBaselineExactKeys.has(positionalKey)) {
      positionalBaselineExactKeys.set(positionalKey, new Set());
    }
    positionalBaselineExactKeys.get(positionalKey).add(key);
  }

  return {
    ignoredWords,
    uniqueEntries,
    positionalBaselineExactKeys,
    exactFindings,
    positionalFindings,
  };
}

function reconcileLegacyBaseline(options) {
  const exceptions = [];
  const rekeyedFingerprints = new Map();
  const rekeyedLegacyKeys = new Set();
  const methodByFingerprint = new Map();

  for (const [exactKey, grouped] of options.legacyModel.uniqueEntries) {
    const entry = grouped.entry;
    const positionalKey = legacyKey(entry, true);
    const exactMatches = options.legacyModel.exactFindings.get(exactKey) ?? [];
    if (exactMatches.length > 0) {
      rekeyMatches({
        matches: exactMatches,
        method: "exact",
        rekeyedFingerprints,
        methodByFingerprint,
      });
      rekeyedLegacyKeys.add(exactKey);
      continue;
    }

    const positionalMatches = options.legacyModel.positionalFindings.get(positionalKey) ?? [];
    if (positionalMatches.length > 0) {
      const distinctFindingExactKeys = new Set(positionalMatches.map((record) => record.exactKey));
      const baselineExactKeys = options.legacyModel.positionalBaselineExactKeys.get(positionalKey);
      const baselineCollision = (baselineExactKeys?.size ?? 0) > 1;
      if (!baselineCollision && distinctFindingExactKeys.size === 1) {
        rekeyMatches({
          matches: positionalMatches,
          method: "positional",
          rekeyedFingerprints,
          methodByFingerprint,
        });
        rekeyedLegacyKeys.add(exactKey);
      } else {
        exceptions.push(
          migrationException({
            entry,
            exactKey,
            reasonClass: baselineCollision
              ? "positional-baseline-collision"
              : "positional-identity-ambiguous",
            reason: baselineCollision
              ? "The positional fallback key collapses multiple distinct legacy baseline identities; exact operator review is required."
              : "The positional fallback key maps to multiple distinct finding identities; exact operator review is required.",
            options,
          }),
        );
      }
      continue;
    }

    exceptions.push(unmatchedBaselineException({ entry, exactKey, options }));
  }

  return {
    exceptions,
    rekeyedFingerprints,
    rekeyedLegacyKeys,
    methodByFingerprint,
    uniqueExactKeys: options.legacyModel.uniqueEntries.size,
  };
}

function rekeyMatches(options) {
  for (const record of options.matches) {
    const fingerprint = record.adaptedFingerprint;
    if (!options.rekeyedFingerprints.has(fingerprint)) {
      options.rekeyedFingerprints.set(fingerprint, {
        fingerprint,
        note: `rekeyed from werkstatt/grammar-baseline@1 using ${options.method} legacy identity`,
      });
    }
    if (!options.methodByFingerprint.has(fingerprint) || options.method === "exact") {
      options.methodByFingerprint.set(fingerprint, options.method);
    }
  }
}

function unmatchedBaselineException(options) {
  const { entry, exactKey } = options;
  let reasonClass;
  let reason;
  if (options.options.legacyModel.ignoredWords.has(entry.match)) {
    reasonClass = "legacy-ignoreword-covered";
    reason =
      "The legacy baseline key is covered by the migrated exact-match allow-term policy and is redundant baseline debt.";
  } else {
    const candidates = candidateSegmentsForEntry(entry, options.options.corpusModel);
    if (candidates.length === 0) {
      reasonClass = "segment-not-found";
      reason =
        "No current corpus segment corresponds to the legacy route/path identity, even with positional fallback.";
    } else {
      const occurrences = countMatchOccurrences(candidates, entry.match);
      if (occurrences === 0) {
        reasonClass = "matched-text-absent";
        reason =
          "The matched text no longer occurs in the corresponding current corpus segment identity.";
      } else {
        reasonClass = "backend-no-longer-reports";
        reason =
          "The matched text still occurs in the corresponding current corpus segment identity, but the LanguageTool 6.8 segment-atomic shadow evaluation did not report the legacy finding.";
      }
    }
  }
  return migrationException({ entry, exactKey, reasonClass, reason, options: options.options });
}

function candidateSegmentsForEntry(entry, corpusModel) {
  const candidates = [];
  const positionalEntryPath = stripPositional(entry.path);
  for (const record of corpusModel.segmentByCompositeId.values()) {
    if (record.document.documentId !== entry.route) {
      continue;
    }
    if (record.path === entry.path || stripPositional(record.path) === positionalEntryPath) {
      candidates.push(record);
    }
  }
  return candidates;
}

function countMatchOccurrences(candidates, match) {
  let occurrences = 0;
  for (const candidate of candidates) {
    let index = 0;
    while (index <= candidate.segment.text.length) {
      const found = candidate.segment.text.indexOf(match, index);
      if (found === -1) {
        break;
      }
      occurrences += 1;
      index = found + 1;
    }
  }
  return occurrences;
}

function migrationException(options) {
  const sourceDigest = digestHex(options.exactKey);
  return {
    exceptionId: `mex_${sourceDigest.slice("sha256:".length, "sha256:".length + 32)}`,
    status: "proposed",
    source: {
      kind: "legacy-baseline-entry",
      digest: sourceDigest,
    },
    reasonClass: options.reasonClass,
    reason: options.reason,
    owner: options.options.exceptionOwner,
    createdAt: options.options.generatedAt,
    expiresAt: options.options.exceptionExpiresAt,
    reviewCadence: options.options.reviewCadence,
    evidenceRefs: options.options.migrationEvidenceRefs,
    ruleId: options.entry.ruleId,
    lang: options.entry.lang,
  };
}

function buildAdaptedInputBundle(options) {
  const coverage = buildCoveragePolicy(options);
  return {
    schema: "language-tools/input-bundle@1",
    bundleRevision: options.bundleRevision,
    tenantNamespace: options.sourceBundle.tenantNamespace,
    createdAt: options.generatedAt,
    corpus: {
      schema: options.sourceBundle.corpus.schema,
      documents: options.corpusModel.adaptedDocuments,
    },
    policy: {
      schema: "language-tools/editorial-policy@1",
      allowTerms: [...new Set(options.legacyConfig.ignoreWords ?? [])].map((term) => ({
        term,
        reason: "migrated legacy ignoreWords exact-match suppression; operator review required",
      })),
      disabledRules: (options.legacyConfig.disabledRules ?? []).map((ruleId) => {
        const reason = options.legacyConfig.disabledRuleReasons?.[ruleId];
        if (!reason) {
          throw new Error(`legacy disabled rule ${ruleId} has no mandatory migration reason`);
        }
        return { ruleId, reason };
      }),
      coverage,
    },
    baseline: {
      schema: "werkstatt/grammar-baseline@1-migrated",
      entries: [...options.reconciliation.rekeyedFingerprints.values()].sort((left, right) =>
        left.fingerprint.localeCompare(right.fingerprint),
      ),
    },
    editorial: {
      revision: options.editorialRevision,
    },
  };
}

function buildCoveragePolicy(options) {
  const languages = new Set();
  for (const document of options.sourceBundle.corpus.documents) {
    for (const segment of document.segments) {
      languages.add(segment.lang ?? document.lang);
    }
  }
  const legacyLanguages = new Set(Object.keys(options.legacyConfig.languages ?? {}));
  return [...languages]
    .filter(Boolean)
    .sort()
    .map((lang) => {
      if (legacyLanguages.has(lang)) {
        return {
          lang,
          rule: "allow-spell-only",
        };
      }
      return {
        lang,
        rule: "allow-uncovered",
        expiresAt: options.coverageExpiresAt,
        reason:
          "measurement-only migration allowance for a language outside the legacy grammar map; operator coverage decision required",
      };
    });
}

function buildDiffEntries(options) {
  const entries = [];
  for (const record of options.findingRecords) {
    const finding = record.item.finding;
    const common = {
      ruleId: finding.rule.id,
      lang: record.item.lang,
      documentId: record.corpusSegment.adaptedDocumentId,
      segmentId: record.corpusSegment.adaptedSegmentId,
      legacyKeyDigest: record.exactKeyDigest,
      evaluationFingerprint: record.adaptedFingerprint,
    };
    if (record.ignoredByPolicy) {
      entries.push({
        ...common,
        class: "identical",
        classification: "legacy-ignoreword-policy-preserved",
        reason:
          "The finding is suppressed by the migrated exact-match allow-term policy, preserving the legacy effective outcome.",
      });
      continue;
    }
    const method = options.reconciliation.methodByFingerprint.get(record.adaptedFingerprint);
    if (method) {
      entries.push({
        ...common,
        class: "identical",
        classification: `baseline-reproduced-${method}`,
        reason:
          method === "exact"
            ? "The legacy accepted finding reproduces under the same route/path identity."
            : "The legacy accepted finding reproduces only through an unambiguous positional identity fallback.",
        baselineFingerprint: record.adaptedFingerprint,
      });
      continue;
    }
    const positionalIdentityUnresolved = options.legacyModel.positionalBaselineExactKeys.has(
      record.positionalKey,
    );
    if (positionalIdentityUnresolved) {
      entries.push({
        ...common,
        class: "unexplained-diff",
        classification: "legacy-positional-identity-unresolved",
        reason:
          "The finding has a legacy positional baseline candidate, but that identity is ambiguous and was not mechanically re-keyed.",
      });
      continue;
    }
    const documentedClass = DOCUMENTED_NEW_FINDING_CLASSES[finding.rule.id];
    if (documentedClass) {
      entries.push({
        ...common,
        class: "expected-semantic-diff",
        classification: documentedClass,
        reason:
          "The new finding is explained by a documented LanguageTool 6.8 or segment-atomic semantic difference and requires operator acceptance.",
      });
    } else {
      entries.push({
        ...common,
        class: "unexplained-diff",
        classification: "unclassified-new-finding",
        reason: "The shadow evaluation produced a new finding without an approved explanation.",
      });
    }
  }

  const legacyLanguages = new Set(Object.keys(options.legacyConfig.languages ?? {}));
  for (const fact of options.evidence.coverage?.facts ?? []) {
    if (fact.checked) {
      continue;
    }
    const record = options.corpusModel.segmentByCompositeId.get(
      `${fact.documentId}\0${fact.segmentId}`,
    );
    if (!record) {
      throw new Error(
        `coverage fact does not map to corpus segment: ${fact.documentId}/${fact.segmentId}`,
      );
    }
    const documentLang = record.document.lang;
    if (
      documentLang &&
      legacyLanguages.has(documentLang) &&
      fact.lang !== documentLang &&
      !legacyLanguages.has(fact.lang)
    ) {
      entries.push({
        class: "coverage-delta",
        classification: "foreign-island-now-uncovered",
        reason:
          "The legacy page-joined path checked foreign-language islands as the surrounding page language; segment-atomic coverage now reports the island language explicitly.",
        lang: fact.lang,
        documentId: record.adaptedDocumentId,
        segmentId: record.adaptedSegmentId,
      });
    }
  }
  return entries;
}

function buildVerdict(options) {
  const reasons = [];
  const unexplained = options.diffEntries.filter(
    (entry) => entry.class === "unexplained-diff",
  ).length;
  const expected = options.diffEntries.filter(
    (entry) => entry.class === "expected-semantic-diff",
  ).length;
  const coverage = options.diffEntries.filter((entry) => entry.class === "coverage-delta").length;
  if (unexplained > 0) {
    reasons.push(`${unexplained} unexplained shadow diff(s) fail closed`);
  }
  if (expected > 0) {
    reasons.push(`${expected} expected semantic diff(s) require operator acceptance`);
  }
  if (coverage > 0) {
    reasons.push(`${coverage} coverage delta(s) require operator acceptance`);
  }
  if (options.exceptionCount > 0) {
    reasons.push(`${options.exceptionCount} migration exception(s) require review before cutover`);
  }
  if (unexplained > 0) {
    return { status: "fail", reasons };
  }
  if (reasons.length > 0) {
    return { status: "review-required", reasons };
  }
  return { status: "pass", reasons: [] };
}

function assertCorpusProjectionPreserved(sourceBundle, adaptedBundle) {
  if (sourceBundle.corpus.documents.length !== adaptedBundle.corpus.documents.length) {
    throw new Error("adapted corpus document count does not match the source corpus");
  }
  for (const [documentIndex, sourceDocument] of sourceBundle.corpus.documents.entries()) {
    const adaptedDocument = adaptedBundle.corpus.documents[documentIndex];
    if (
      sourceDocument.documentId !== adaptedDocument.documentId ||
      sourceDocument.lang !== adaptedDocument.lang ||
      sourceDocument.segments.length !== adaptedDocument.segments.length
    ) {
      throw new Error(`adapted corpus document projection mismatch at index ${documentIndex}`);
    }
    for (const [segmentIndex, sourceSegment] of sourceDocument.segments.entries()) {
      const adaptedSegment = adaptedDocument.segments[segmentIndex];
      if (
        sourceSegment.text !== adaptedSegment.text ||
        sourceSegment.lang !== adaptedSegment.lang ||
        sourceSegment.kind !== adaptedSegment.kind
      ) {
        throw new Error(
          `adapted corpus segment projection mismatch at document ${documentIndex} segment ${segmentIndex}`,
        );
      }
    }
  }
}

function legacyKey(entry, positional = false) {
  const path = positional ? stripPositional(entry.path) : entry.path;
  return `${entry.route}\0${entry.lang}\0${path}\0${entry.ruleId}\0${entry.match}`;
}

function positionalLegacyKey(exactKey) {
  const parts = exactKey.split("\0");
  parts[2] = stripPositional(parts[2]);
  return parts.join("\0");
}

function stripPositional(path) {
  return String(path ?? "").replace(/:\d+(?=>|$)/g, "");
}

function pushMapArray(map, key, value) {
  if (!map.has(key)) {
    map.set(key, []);
  }
  map.get(key).push(value);
}

function artifactFacts(role, path, bytes) {
  return {
    role,
    path,
    bytes: bytes.length,
    sha256: artifactDigest(bytes),
  };
}

function artifactDigest(bytes) {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function digestHex(value) {
  return `sha256:${createHash("sha256").update(value, "utf8").digest("hex")}`;
}

function countBy(values, keyFn) {
  const counts = new Map();
  for (const value of values) {
    const key = keyFn(value);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Object.fromEntries(
    [...counts.entries()].sort(([left], [right]) => left.localeCompare(right)),
  );
}

function objectToCountArray(object, keyName) {
  return Object.entries(object).map(([key, count]) => ({ [keyName]: key, count }));
}
