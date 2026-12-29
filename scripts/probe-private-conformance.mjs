#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFile, writeFile, chmod, mkdir, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { parse as parseYaml } from "yaml";

const root = fileURLToPath(new URL("..", import.meta.url));
const defaultTokenEnv = `${root}/artifacts/provisioning/dev-service-token.env`;
const APPROVED_NEW_FINDING_CLASSES = {
  UPPERCASE_SENTENCE_START: "unit-atomic-sentence-context",
  COMMA_PARENTHESIS_WHITESPACE: "unit-atomic-punctuation-context",
  ALT_SPELLING: "uk-spelling-standard-diff",
};
const {
  LanguageToolsApiError,
  LanguageToolsClient,
  capabilitiesResponseSchema,
  evaluationCreateRequestSchema,
  evaluationEvidenceSchema,
} = await import(new URL("../packages/language-tools/dist/index.js", import.meta.url));

const rawArgs = process.argv.slice(2);
const options = parseArgs(rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs);
if (
  !options.createRequest ||
  !options.evidenceFile ||
  !options.baseline ||
  !options.config ||
  !options.output
) {
  console.error(
    "Usage: node scripts/probe-private-conformance.mjs " +
      "--create-request <create.json> --evidence-file <evidence.json> --baseline <grammar-baseline.yaml> " +
      "--config <grammar.yaml> --output <report.json> [--base-url <url>] [--token-env <path>]",
  );
  process.exit(2);
}

const createRequestPath = resolve(options.createRequest);
const evidencePath = resolve(options.evidenceFile);
const baselinePath = resolve(options.baseline);
const configPath = resolve(options.config);
const outputPath = resolve(options.output);

const createRequestBytes = await readFile(createRequestPath);
const evidenceBytes = await readFile(evidencePath);
const baselineBytes = await readFile(baselinePath);
const configBytes = await readFile(configPath);

const createRequest = evaluationCreateRequestSchema.parse(
  JSON.parse(createRequestBytes.toString("utf8")),
);
const evidence = evaluationEvidenceSchema.parse(JSON.parse(evidenceBytes.toString("utf8")));
const legacyBaseline = parseYaml(baselineBytes.toString("utf8"));
const legacyConfig = parseYaml(configBytes.toString("utf8"));

if (
  legacyBaseline?.schema !== "werkstatt/grammar-baseline@1" ||
  !Array.isArray(legacyBaseline.entries)
) {
  throw new Error("legacy baseline is not werkstatt/grammar-baseline@1");
}
if (legacyConfig?.schema !== "werkstatt/grammar-config@1") {
  throw new Error("legacy config is not werkstatt/grammar-config@1");
}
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

let client;
let health;
let capabilities;
if (options.baseUrl) {
  const credentials = await readAccessCredentials(options.tokenEnv ?? defaultTokenEnv);
  client = new LanguageToolsClient({
    baseUrl: options.baseUrl,
    ...(credentials
      ? {
          auth: {
            clientId: credentials.clientId,
            clientSecret: credentials.clientSecret,
          },
        }
      : {}),
  });
  health = await client.health();
  capabilities = capabilitiesResponseSchema.parse(await client.capabilities());
  if (capabilities.capabilityRevision !== evidence.provenance?.capabilityRevision) {
    throw new Error(
      `capability revision mismatch: evidence ${evidence.provenance?.capabilityRevision}, target ${capabilities.capabilityRevision}`,
    );
  }
}

const unitById = new Map();
const corpusLanguages = new Set();
let corpusUnits = 0;
let corpusCharacters = 0;
for (const document of createRequest.inputBundle.corpus.documents) {
  for (const unit of document.units) {
    const id = `${document.documentId}\0${unit.unitId}`;
    if (unitById.has(id)) {
      throw new Error(`duplicate corpus unit identity: ${document.documentId}/${unit.unitId}`);
    }
    unitById.set(id, unit);
    corpusUnits += 1;
    corpusCharacters += unit.text.length;
    corpusLanguages.add(unit.lang ?? document.lang);
  }
}

const coverageFactIds = new Set();
const coverageIssues = [];
for (const fact of evidence.coverage?.facts ?? []) {
  const id = `${fact.documentId}\0${fact.unitId}`;
  if (!unitById.has(id)) {
    coverageIssues.push(
      `coverage fact does not map to corpus unit: ${fact.documentId}/${fact.unitId}`,
    );
    continue;
  }
  if (coverageFactIds.has(id)) {
    coverageIssues.push(`duplicate coverage fact: ${fact.documentId}/${fact.unitId}`);
    continue;
  }
  coverageFactIds.add(id);
}
const missingCoverageFacts = corpusUnits - coverageFactIds.size;

const ignoredWords = new Set(legacyConfig.ignoreWords ?? []);
const legacyExactKeys = new Set();
const legacyPositionalKeys = new Set();
for (const entry of legacyBaseline.entries) {
  legacyExactKeys.add(legacyKey(entry, false));
  legacyPositionalKeys.add(legacyKey(entry, true));
}

const seenLegacyExactKeys = new Set();
const seenLegacyPositionalKeys = new Set();
const findingsByLanguage = new Map();
const newFindingsByLanguage = new Map();
const newFindingsByRule = new Map();
const newFindingsByClass = new Map();
const legacyIgnoredByLanguage = new Map();
const matchedByLanguage = new Map();
const staleByLanguage = new Map();
const staleByRule = new Map();
const unexplainedNewFindings = [];
const structuralIssues = [];
let findingsMapped = 0;
let findingsUnmapped = 0;
let legacyIgnoredFindings = 0;
let matchedFindings = 0;
let newFindings = 0;

for (const item of evidence.findings ?? []) {
  const language = item.lang;
  findingsByLanguage.set(language, (findingsByLanguage.get(language) ?? 0) + 1);
  const unit = unitById.get(`${item.documentId}\0${item.unitId}`);
  if (!unit) {
    findingsUnmapped += 1;
    structuralIssues.push(`finding does not map to corpus unit: ${item.documentId}/${item.unitId}`);
    continue;
  }
  findingsMapped += 1;
  const path = unit.locator?.label ?? "";
  const finding = item.finding;
  if (
    typeof finding?.rule?.id !== "string" ||
    typeof finding?.offset !== "number" ||
    typeof finding?.length !== "number" ||
    typeof finding?.matchedText !== "string" ||
    !Array.isArray(finding?.replacements)
  ) {
    structuralIssues.push(`finding has incomplete shape: ${item.documentId}/${item.unitId}`);
    continue;
  }
  if (
    finding.offset < 0 ||
    finding.length <= 0 ||
    finding.offset + finding.length > unit.text.length ||
    unit.text.slice(finding.offset, finding.offset + finding.length) !== finding.matchedText
  ) {
    structuralIssues.push(
      `finding offset/length/matched-text mismatch: ${item.documentId}/${item.unitId}`,
    );
  }

  const key = legacyKey(
    {
      route: item.documentId,
      lang: item.lang,
      path,
      ruleId: finding.rule.id,
      match: finding.matchedText,
    },
    false,
  );
  const positionalKey = legacyKey(
    {
      route: item.documentId,
      lang: item.lang,
      path,
      ruleId: finding.rule.id,
      match: finding.matchedText,
    },
    true,
  );

  if (ignoredWords.has(finding.matchedText)) {
    legacyIgnoredFindings += 1;
    legacyIgnoredByLanguage.set(language, (legacyIgnoredByLanguage.get(language) ?? 0) + 1);
    continue;
  }
  if (legacyExactKeys.has(key) || legacyPositionalKeys.has(positionalKey)) {
    matchedFindings += 1;
    matchedByLanguage.set(language, (matchedByLanguage.get(language) ?? 0) + 1);
    seenLegacyExactKeys.add(key);
    seenLegacyPositionalKeys.add(positionalKey);
    continue;
  }

  newFindings += 1;
  newFindingsByLanguage.set(language, (newFindingsByLanguage.get(language) ?? 0) + 1);
  newFindingsByRule.set(finding.rule.id, (newFindingsByRule.get(finding.rule.id) ?? 0) + 1);
  const classification = APPROVED_NEW_FINDING_CLASSES[finding.rule.id];
  if (classification) {
    newFindingsByClass.set(classification, (newFindingsByClass.get(classification) ?? 0) + 1);
  } else {
    unexplainedNewFindings.push({
      language,
      ruleId: finding.rule.id,
    });
  }
}

let staleBaselineEntries = 0;
for (const entry of legacyBaseline.entries) {
  const exactKey = legacyKey(entry, false);
  const positionalKey = legacyKey(entry, true);
  if (!seenLegacyExactKeys.has(exactKey) && !seenLegacyPositionalKeys.has(positionalKey)) {
    staleBaselineEntries += 1;
    staleByLanguage.set(entry.lang, (staleByLanguage.get(entry.lang) ?? 0) + 1);
    staleByRule.set(entry.ruleId, (staleByRule.get(entry.ruleId) ?? 0) + 1);
  }
}

const supportedLanguages = new Set(
  (capabilities?.languages ?? [])
    .filter((language) => ["supported", "verified"].includes(language.status))
    .map((language) => language.lang),
);
const unsupportedLanguageFindings = [...findingsByLanguage.entries()]
  .filter(([language]) => !supportedLanguages.has(language))
  .map(([language, count]) => ({ language, count }));

const reasons = [];
if (findingsUnmapped > 0) reasons.push(`${findingsUnmapped} finding(s) do not map to corpus units`);
if (structuralIssues.length > 0)
  reasons.push(`${structuralIssues.length} structural finding issue(s)`);
if (coverageIssues.length > 0) reasons.push(`${coverageIssues.length} coverage fact issue(s)`);
if (missingCoverageFacts !== 0)
  reasons.push(`${missingCoverageFacts} corpus unit(s) missing coverage facts`);
if (unsupportedLanguageFindings.length > 0) {
  reasons.push(
    `findings for unsupported language(s): ${unsupportedLanguageFindings.map((entry) => entry.language).join(", ")}`,
  );
}
if (unexplainedNewFindings.length > 0) {
  reasons.push(`${unexplainedNewFindings.length} unexplained new finding(s)`);
}

const report = {
  schema: "language-tools/private-conformance-report@2",
  generatedAt: new Date().toISOString(),
  inputs: {
    createRequest: artifactFacts(createRequestPath, createRequestBytes),
    evidence: artifactFacts(evidencePath, evidenceBytes),
    legacyBaseline: artifactFacts(baselinePath, baselineBytes),
    legacyConfig: artifactFacts(configPath, configBytes),
  },
  corpus: {
    schema: createRequest.inputBundle.corpus.schema,
    tenantNamespace: createRequest.tenantNamespace,
    detailLevel: createRequest.detailLevel,
    documents: createRequest.inputBundle.corpus.documents.length,
    units: corpusUnits,
    characters: corpusCharacters,
    languages: [...corpusLanguages].sort(),
  },
  evidence: {
    schema: evidence.schema,
    evaluationId: evidence.evaluationId,
    tenantNamespace: evidence.tenantNamespace,
    detailLevel: evidence.detailLevel,
    status: evidence.status,
    createdAt: evidence.createdAt,
    completedAt: evidence.completedAt,
    inputDigests: evidence.inputDigests,
    evidenceRef: evidence.evidenceRef,
    productRevision: evidence.provenance?.productRevision,
    capabilityRevision: evidence.provenance?.capabilityRevision,
    findings: evidence.findings?.length ?? 0,
    findingsByLanguage: mapToObject(findingsByLanguage),
    coverageFacts: evidence.coverage?.facts?.length ?? 0,
    coverageViolations: evidence.coverage?.violations?.length ?? 0,
    cache: evidence.cache,
    verdict: evidence.verdict,
  },
  target: options.baseUrl
    ? {
        baseUrl: options.baseUrl,
        healthStatus: health?.status,
        backendMode: health?.backend?.mode,
        productRevision: health?.productRevision,
        capabilityRevision: capabilities?.capabilityRevision,
        publicGoldensByLanguage: Object.fromEntries(
          (capabilities?.languages ?? []).map((language) => [
            language.lang,
            language.evidence?.publicGoldens ?? "not-run",
          ]),
        ),
      }
    : undefined,
  structural: {
    corpusUnits,
    coverageFactIds: coverageFactIds.size,
    missingCoverageFacts,
    coverageIssues: coverageIssues.length,
    findingsMapped,
    findingsUnmapped,
    structuralIssues: structuralIssues.length,
    unsupportedLanguageFindings,
  },
  legacyReconciliation: {
    baselineSchema: legacyBaseline.schema,
    baselineEntries: legacyBaseline.entries.length,
    legacyServerVersion: legacyConfig.serverVersion,
    legacyLanguages: Object.keys(legacyConfig.languages ?? {}).sort(),
    ignoreWords: ignoredWords.size,
    disabledRules: (legacyConfig.disabledRules ?? []).length,
    matchedFindings,
    matchedByLanguage: mapToObject(matchedByLanguage),
    legacyIgnoredFindings,
    legacyIgnoredByLanguage: mapToObject(legacyIgnoredByLanguage),
    newFindings,
    newFindingsByLanguage: mapToObject(newFindingsByLanguage),
    newFindingsByRule: mapToObject(newFindingsByRule),
    approvedNewFindingClasses: mapToObject(newFindingsByClass),
    unexplainedNewFindings: unexplainedNewFindings.length,
    unexplainedNewFindingRules: [
      ...new Set(unexplainedNewFindings.map((entry) => entry.ruleId)),
    ].sort(),
    staleBaselineEntries,
    staleByLanguage: mapToObject(staleByLanguage),
    staleByRule: mapToObject(staleByRule),
    interpretation:
      "The legacy baseline was produced by LanguageTool 6.7 over page-level joined text. Unit-atomic LanguageTool 6.8 analysis intentionally changes sentence/punctuation context and may include spelling-standard updates, so matched/ignored/new/stale counts are reconciliation evidence, not a byte-parity requirement.",
  },
  verdict: {
    status: reasons.length === 0 ? "pass" : "fail",
    reasons,
  },
};

if (report.verdict.status !== "pass") {
  process.exitCode = 1;
}

await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
await chmod(outputPath, 0o600);
console.log(
  JSON.stringify(
    {
      outputPath,
      verdict: report.verdict,
      structural: report.structural,
      legacyReconciliation: {
        baselineEntries: report.legacyReconciliation.baselineEntries,
        matchedFindings: report.legacyReconciliation.matchedFindings,
        legacyIgnoredFindings: report.legacyReconciliation.legacyIgnoredFindings,
        newFindings: report.legacyReconciliation.newFindings,
        approvedNewFindingClasses: report.legacyReconciliation.approvedNewFindingClasses,
        unexplainedNewFindings: report.legacyReconciliation.unexplainedNewFindings,
        staleBaselineEntries: report.legacyReconciliation.staleBaselineEntries,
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

async function readAccessCredentials(path) {
  try {
    const text = await readFile(resolve(path), "utf8");
    const values = Object.fromEntries(
      text
        .split("\n")
        .filter((line) => line && !line.startsWith("#"))
        .map((line) => {
          const index = line.indexOf("=");
          return [line.slice(0, index), line.slice(index + 1)];
        }),
    );
    if (!values.CF_ACCESS_CLIENT_ID || !values.CF_ACCESS_CLIENT_SECRET) {
      return undefined;
    }
    return {
      clientId: values.CF_ACCESS_CLIENT_ID,
      clientSecret: values.CF_ACCESS_CLIENT_SECRET,
    };
  } catch {
    return undefined;
  }
}

function legacyKey(entry, positional) {
  const path = positional
    ? String(entry.path ?? "").replace(/:\d+(?=>|$)/g, "")
    : String(entry.path ?? "");
  return `${entry.route}\0${entry.lang}\0${path}\0${entry.ruleId}\0${entry.match}`;
}

function artifactFacts(path, bytes) {
  return {
    path,
    bytes: bytes.length,
    sha256: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
  };
}

function mapToObject(map) {
  return Object.fromEntries(
    [...map.entries()].sort(([left], [right]) => left.localeCompare(right)),
  );
}
