#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { readFile, writeFile, chmod, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

const {
  LanguageToolsApiError,
  LanguageToolsClient,
  checkRequestSchema,
  evaluationCreateRequestSchema,
  PRODUCTION_CONTROL_LIMITS,
} = await import(new URL("../packages/language-tools/dist/index.js", import.meta.url));

const root = fileURLToPath(new URL("..", import.meta.url));
const defaultTokenEnv = `${root}/artifacts/provisioning/dev-service-token.env`;
const rawArgs = process.argv.slice(2);
const options = parseArgs(rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs);
if (!options.baseUrl || !options.output) {
  console.error(
    "Usage: node scripts/probe-production-controls.mjs --base-url <url> --output <report.json> " +
      "[--token-env <path>] [--skip-frequency] [--skip-circuit] [--circuit-recovery]",
  );
  process.exit(2);
}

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

const startedAt = new Date();
const frequency = options.skipFrequency ? { status: "skipped" } : await probeFrequency();
const circuit = options.skipCircuit ? { status: "skipped" } : await probeCircuit();

const report = {
  schema: "language-tools/production-controls-probe@2",
  generatedAt: new Date().toISOString(),
  startedAt: startedAt.toISOString(),
  target: {
    baseUrl: options.baseUrl,
    authConfigured: Boolean(credentials),
  },
  limits: PRODUCTION_CONTROL_LIMITS,
  frequency,
  circuit,
};

if (frequency.status === "fail" || circuit.status === "fail") {
  process.exitCode = 1;
}

await mkdir(dirname(resolve(options.output)), { recursive: true });
await writeFile(resolve(options.output), `${JSON.stringify(report, null, 2)}\n`, "utf8");
await chmod(resolve(options.output), 0o600);
console.log(JSON.stringify({ outputPath: resolve(options.output), frequency, circuit }, null, 2));

async function probeFrequency() {
  const tenantNamespace = "language-tools-production-controls-frequency";
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1_000).toISOString();
  const results = [];

  for (
    let index = 0;
    index < PRODUCTION_CONTROL_LIMITS.maxEvaluationsPerTenantPerHour;
    index += 1
  ) {
    const request = evaluationCreateRequestSchema.parse({
      schema: "language-tools/evaluation-create@2",
      tenantNamespace,
      detailLevel: "minimal",
      inputBundle: {
        schema: "language-tools/input-bundle@2",
        bundleRevision: `production-controls-frequency-${index}-${now.toISOString()}`,
        tenantNamespace,
        createdAt: now.toISOString(),
        corpus: {
          schema: "language-tools/production-controls-corpus@1",
          documents: [
            {
              documentId: `doc-frequency-${index}`,
              unitRegistryRevision: "production-controls-registry-2",
              units: [
                {
                  unitId: "unit-1",
                  lang: "zxx",
                  unitKind: "text",
                  analysisProfile: "prose",
                  text: "production controls frequency probe",
                },
              ],
            },
          ],
        },
        policy: {
          schema: "language-tools/editorial-policy@2",
          allowTerms: [],
          disabledRules: [],
          coverage: [
            {
              lang: "zxx",
              rule: "allow-uncovered",
              expiresAt,
              reason: "Isolated-dev production-controls probe; no backend analysis expected.",
            },
          ],
        },
        baseline: {
          schema: "language-tools/evaluation-baseline@2",
          entries: [],
        },
        editorial: {
          revision: "production-controls-frequency-1",
        },
      },
      client: {
        name: "language-tools-production-controls-probe",
        version: "0.1.0",
      },
      idempotencyKey: `production-controls-frequency-${index}-${now.getTime()}`,
    });

    try {
      const created = await client.createEvaluation(request);
      const terminal = await client.waitForEvaluation(created.evaluationId, {
        pollMs: 500,
        timeoutMs: 120_000,
      });
      results.push({
        index,
        createStatus: 202,
        evaluationId: created.evaluationId,
        terminalStatus: terminal.status,
      });
    } catch (error) {
      results.push({
        index,
        error: apiErrorFacts(error),
      });
      return {
        status: "fail",
        expected: "four accepted evaluations",
        results,
      };
    }
  }

  const fifth = evaluationCreateRequestSchema.parse({
    schema: "language-tools/evaluation-create@2",
    tenantNamespace,
    detailLevel: "minimal",
    inputBundle: {
      schema: "language-tools/input-bundle@2",
      bundleRevision: `production-controls-frequency-rejected-${now.toISOString()}`,
      tenantNamespace,
      createdAt: now.toISOString(),
      corpus: {
        schema: "language-tools/production-controls-corpus@1",
        documents: [
          {
            documentId: "doc-frequency-rejected",
            unitRegistryRevision: "production-controls-registry-2",
            units: [
              {
                unitId: "unit-1",
                lang: "zxx",
                unitKind: "text",
                analysisProfile: "prose",
                text: "production controls frequency rejection probe",
              },
            ],
          },
        ],
      },
      policy: {
        schema: "language-tools/editorial-policy@2",
        allowTerms: [],
        disabledRules: [],
        coverage: [
          {
            lang: "zxx",
            rule: "allow-uncovered",
            expiresAt,
            reason: "Isolated-dev production-controls probe; no backend analysis expected.",
          },
        ],
      },
      baseline: {
        schema: "language-tools/evaluation-baseline@2",
        entries: [],
      },
      editorial: {
        revision: "production-controls-frequency-1",
      },
    },
    client: {
      name: "language-tools-production-controls-probe",
      version: "0.1.0",
    },
    idempotencyKey: `production-controls-frequency-rejected-${now.getTime()}`,
  });

  try {
    const created = await client.createEvaluation(fifth);
    return {
      status: "fail",
      expected: "typed 429 rate_limited",
      results: [...results, { index: 4, createStatus: 200, evaluationId: created.evaluationId }],
    };
  } catch (error) {
    const facts = apiErrorFacts(error);
    const pass =
      facts.httpStatus === 429 &&
      facts.code === "rate_limited" &&
      facts.details?.scope === "tenant-hour" &&
      facts.details?.limit === "maxEvaluationsPerTenantPerHour" &&
      facts.details?.max === PRODUCTION_CONTROL_LIMITS.maxEvaluationsPerTenantPerHour;
    return {
      status: pass ? "pass" : "fail",
      expected: "typed 429 rate_limited tenant-hour",
      results: [...results, { index: 4, rejection: facts }],
    };
  }
}

async function probeCircuit() {
  const now = Date.now();
  const expiresAtMs = now + 60_000;
  const marker = `ltfi1.unavailable.${expiresAtMs}.${randomBytes(32).toString("hex")}`;
  const results = [];

  for (
    let index = 0;
    index < PRODUCTION_CONTROL_LIMITS.backendCircuitFailureThreshold;
    index += 1
  ) {
    const request = checkRequestSchema.parse({
      schema: "language-tools/check-request@2",
      tenantNamespace: "language-tools-production-controls-circuit",
      documentId: `doc-circuit-${index}`,
      unitRegistryRevision: "production-controls-registry-2",
      detailLevel: "minimal",
      units: [
        {
          unitId: "unit-1",
          lang: "de",
          unitKind: "text",
          analysisProfile: "prose",
          text: `production controls circuit probe ${marker}`,
        },
      ],
    });
    try {
      const response = await client.check(request);
      results.push({
        index,
        httpStatus: 200,
        coverageStatus: response.coverage.status,
      });
      return {
        status: "fail",
        expected: "typed 503 backend_unavailable",
        results,
      };
    } catch (error) {
      const facts = apiErrorFacts(error);
      results.push({ index, error: facts });
      if (facts.httpStatus !== 503 || facts.code !== "backend_unavailable") {
        return {
          status: "fail",
          expected: "typed 503 backend_unavailable",
          results,
        };
      }
    }
  }

  const openRequest = checkRequestSchema.parse({
    schema: "language-tools/check-request@2",
    tenantNamespace: "language-tools-production-controls-circuit",
    documentId: "doc-circuit-open",
    unitRegistryRevision: "production-controls-registry-2",
    detailLevel: "minimal",
    units: [
      {
        unitId: "unit-1",
        lang: "de",
        unitKind: "text",
        analysisProfile: "prose",
        text: "production controls circuit open probe",
      },
    ],
  });
  try {
    const response = await client.check(openRequest);
    return {
      status: "fail",
      expected: "typed 429 circuit_open",
      results: [
        ...results,
        { index: 3, httpStatus: 200, coverageStatus: response.coverage.status },
      ],
    };
  } catch (error) {
    const facts = apiErrorFacts(error);
    const pass =
      facts.httpStatus === 429 &&
      facts.code === "circuit_open" &&
      facts.details?.limit === "backendCircuitFailureThreshold" &&
      facts.details?.max === PRODUCTION_CONTROL_LIMITS.backendCircuitFailureThreshold &&
      facts.details?.cooldownMs === PRODUCTION_CONTROL_LIMITS.backendCircuitCooldownMs;
    results.push({ index: 3, rejection: facts });
    if (!pass) {
      return {
        status: "fail",
        expected: "typed 429 circuit_open",
        results,
      };
    }
  }

  if (!options.circuitRecovery) {
    return {
      status: "pass",
      results,
    };
  }

  await new Promise((resolveSleep) =>
    setTimeout(resolveSleep, PRODUCTION_CONTROL_LIMITS.backendCircuitCooldownMs + 1_000),
  );
  const recoveryRequest = checkRequestSchema.parse({
    schema: "language-tools/check-request@2",
    tenantNamespace: "language-tools-production-controls-circuit",
    documentId: "doc-circuit-recovery",
    unitRegistryRevision: "production-controls-registry-2",
    detailLevel: "minimal",
    units: [
      {
        unitId: "unit-1",
        lang: "de",
        unitKind: "text",
        analysisProfile: "prose",
        text: "Das ist ein kurzer Production-Controls-Recovery-Test.",
      },
    ],
  });
  try {
    const response = await client.check(recoveryRequest);
    const pass = response.coverage.status === "covered";
    return {
      status: pass ? "pass" : "fail",
      recovery: {
        httpStatus: 200,
        coverageStatus: response.coverage.status,
      },
      results,
    };
  } catch (error) {
    return {
      status: "fail",
      recovery: apiErrorFacts(error),
      results,
    };
  }
}

function apiErrorFacts(error) {
  if (error instanceof LanguageToolsApiError) {
    return {
      httpStatus: error.status,
      code: error.code,
      retryable: error.retryable,
      details: error.details,
    };
  }
  return {
    httpStatus: undefined,
    code: error instanceof Error ? error.name : "unknown",
    retryable: false,
    details: undefined,
  };
}

function parseArgs(args) {
  const values = new Map();
  const booleanFlags = new Set(["skip-frequency", "skip-circuit", "circuit-recovery"]);
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith("--")) {
      continue;
    }
    const name = arg.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    if (booleanFlags.has(arg.slice(2))) {
      values.set(name, true);
      continue;
    }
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
