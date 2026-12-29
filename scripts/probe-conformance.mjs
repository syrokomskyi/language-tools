#!/usr/bin/env node
import { readFile, writeFile, chmod, mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

const root = fileURLToPath(new URL("..", import.meta.url));
const defaultFixtures = join(root, "fixtures/conformance/public-goldens-v1.json");
const defaultTokenEnv = join(root, "artifacts/provisioning/dev-service-token.env");
const {
  LanguageToolsApiError,
  LanguageToolsClient,
  checkResponseSchema,
  conformanceCorpusSchema,
  evaluateConformanceCase,
  CONFORMANCE_REPORT_SCHEMA,
} = await import(new URL("../packages/language-tools/dist/index.js", import.meta.url));

const rawArgs = process.argv.slice(2);
const options = parseArgs(rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs);
if (!options.baseUrl || !options.output) {
  console.error(
    "Usage: node scripts/probe-conformance.mjs --base-url <url> --output <report.json> " +
      "[--token-env <path>] [--fixtures <path>] [--tenant <namespace>]",
  );
  process.exit(2);
}

const tenantNamespace = options.tenant ?? "language-tools-conformance-public-goldens";
const credentials = await readAccessCredentials(options.tokenEnv ?? defaultTokenEnv);
const client = new LanguageToolsClient({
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

const corpusBytes = await readFile(resolve(options.fixtures ?? defaultFixtures), "utf8");
const corpus = conformanceCorpusSchema.parse(JSON.parse(corpusBytes));
const health = await client.health();
const capabilities = await client.capabilities();
if (capabilities.capabilityRevision !== corpus.capabilityRevision) {
  throw new Error(
    `Capability revision mismatch: corpus ${corpus.capabilityRevision}, target ${capabilities.capabilityRevision}. ` +
      "Refresh or re-approve the public golden corpus before claiming conformance evidence.",
  );
}

const capabilitiesByLanguage = new Map(
  capabilities.languages.map((language) => [language.lang, language]),
);
for (const lang of new Set(corpus.cases.map((testCase) => testCase.lang))) {
  const capability = capabilitiesByLanguage.get(lang);
  if (!capability) {
    throw new Error(`Capabilities response does not model conformance language ${lang}.`);
  }
  if (!["supported", "verified"].includes(capability.status)) {
    throw new Error(
      `Capability status for ${lang} is ${capability.status}; public goldens require supported or verified.`,
    );
  }
  if (capability.evidence?.publicGoldens !== "pass") {
    throw new Error(
      `Capability ${lang} does not claim passing public goldens; deploy the conformance-aligned capabilities document first.`,
    );
  }
}

const startedAt = new Date();
const results = [];
for (const testCase of corpus.cases) {
  const request = {
    schema: "language-tools/check-request@2",
    tenantNamespace,
    documentId: testCase.documentId,
    unitRegistryRevision: testCase.unitRegistryRevision,
    lang: testCase.lang,
    detailLevel: "diagnostic",
    units: [
      {
        unitId: testCase.unitId,
        text: testCase.text,
        unitKind: testCase.unitKind,
        analysisProfile: testCase.analysisProfile,
      },
    ],
  };
  try {
    const response = checkResponseSchema.parse(await client.check(request));
    results.push(evaluateConformanceCase(testCase, response, tenantNamespace));
  } catch (error) {
    results.push({
      caseId: testCase.id,
      lang: testCase.lang,
      dimension: testCase.dimension,
      status: "fail",
      failures: [
        error instanceof LanguageToolsApiError
          ? `API error ${error.code}: ${error.message}`
          : error instanceof Error
            ? error.message
            : String(error),
      ],
      findingCount: 0,
    });
  }
}

const passed = results.filter((result) => result.status === "pass").length;
const failed = results.length - passed;
const report = {
  schema: CONFORMANCE_REPORT_SCHEMA,
  generatedAt: new Date().toISOString(),
  startedAt: startedAt.toISOString(),
  target: {
    baseUrl: options.baseUrl,
    tenantNamespace,
    authConfigured: Boolean(credentials),
  },
  corpus: {
    schema: corpus.schema,
    revision: corpus.revision,
    capabilityRevision: corpus.capabilityRevision,
    provenance: corpus.provenance,
    caseCount: corpus.cases.length,
  },
  platform: {
    productRevision: health.productRevision,
    capabilityRevision: capabilities.capabilityRevision,
  },
  summary: {
    cases: results.length,
    passed,
    failed,
    byDimension: summarizeBy(results, "dimension"),
    byLanguage: summarizeBy(results, "lang"),
  },
  cases: results,
};

if (failed > 0) {
  process.exitCode = 1;
}

const outputPath = resolve(options.output);
await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
await chmod(outputPath, 0o600);
console.log(JSON.stringify({ outputPath, summary: report.summary }, null, 2));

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

function summarizeBy(results, key) {
  const groups = new Map();
  for (const result of results) {
    const value = result[key];
    const entry = groups.get(value) ?? { cases: 0, passed: 0, failed: 0 };
    entry.cases += 1;
    if (result.status === "pass") {
      entry.passed += 1;
    } else {
      entry.failed += 1;
    }
    groups.set(value, entry);
  }
  return Object.fromEntries(groups);
}
