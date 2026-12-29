#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const {
  CAPABILITY_REVISION,
  CONTRACT_VERSION,
  INTERACTIVE_CHECK_METERING_RETENTION_MS,
  INTERACTIVE_CHECK_METERING_REVISION,
  LanguageToolsClient,
  checkRequestSchema,
  checkResponseSchema,
} = await import(new URL("../packages/language-tools/dist/index.js", import.meta.url));

const root = fileURLToPath(new URL("..", import.meta.url));
const workerDir = `${root}/packages/worker`;
const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const defaultTokenEnv = `${root}/artifacts/provisioning/dev-service-token.env`;
const rawArgs = process.argv.slice(2);
const options = parseArgs(rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs);
if (!options.baseUrl || !options.output) {
  console.error(
    "Usage: node scripts/probe-interactive-metering.mjs --base-url <url> --output <report.json> " +
      "[--token-env <path>] [--database-name <name>] [--tenant <namespace>]",
  );
  process.exit(2);
}

const runId = new Date().toISOString().replaceAll(":", "").replaceAll(".", "-").toLowerCase();
const probeToken = randomBytes(6).toString("hex");
const tenantNamespace = options.tenant ?? `interactive-metering-proof-${runId}`;
const databaseName = options.databaseName ?? "language-tools-dev-evaluations";
const checks = [];
const failures = [];
const samples = [];
let rowsForTenant = [];
let beforeCount;
let afterCount;
let beforeSize;
let afterSize;
let databaseId;
let accessConsumerDigest;
let migrations = [];
let columns = [];
let indexes = [];
let probeError;

try {
  const credentials = await readAccessCredentials(options.tokenEnv ?? defaultTokenEnv);
  if (!credentials) {
    throw new Error("Access service-token credentials are required for the metering probe");
  }
  accessConsumerDigest = sha256Hex(credentials.clientId);
  const tenantScope = `${credentials.clientId}\u001f${tenantNamespace}`;
  databaseId = await resolveDatabaseId(databaseName);

  const beforeCountResult = queryD1(
    databaseId,
    "SELECT COUNT(*) AS count FROM interactive_check_metering",
  );
  beforeCount = Number(firstResults(beforeCountResult)[0]?.count ?? 0);
  beforeSize = Number(beforeCountResult.meta?.size_after ?? 0);
  migrations = firstResults(
    queryD1(databaseId, "SELECT name FROM d1_migrations ORDER BY name"),
  ).map((row) => row.name);
  columns = firstResults(queryD1(databaseId, "PRAGMA table_info(interactive_check_metering)")).map(
    (row) => row.name,
  );
  indexes = firstResults(
    queryD1(
      databaseId,
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'interactive_check_metering' ORDER BY name",
    ),
  ).map((row) => row.name);

  check("migration-0003-applied", migrations.includes("0003_semantic_unit_counts.sql"), {
    migrations,
  });
  check("exact-table-columns", arraysEqual(columns, expectedColumns()), {
    expected: expectedColumns(),
    actual: columns,
  });
  check(
    "required-indexes-present",
    ["interactive_check_metering_created", "interactive_check_metering_tenant_created"].every(
      (name) => indexes.includes(name),
    ),
    { indexes },
  );

  const client = new LanguageToolsClient({
    baseUrl: options.baseUrl,
    auth: {
      clientId: credentials.clientId,
      clientSecret: credentials.clientSecret,
    },
  });
  const capabilities = await client.capabilities();
  check(
    "capabilities-interactive-metering-disclosure",
    capabilities.interactiveMetering?.revision === INTERACTIVE_CHECK_METERING_REVISION &&
      capabilities.interactiveMetering?.enforcement === "measurement-only" &&
      capabilities.interactiveMetering?.metadataRetentionDays ===
        INTERACTIVE_CHECK_METERING_RETENTION_MS / (24 * 60 * 60 * 1_000),
    {
      interactiveMetering: capabilities.interactiveMetering,
    },
  );
  const mixed = buildMixedRequest(tenantNamespace, probeToken);
  const unsupported = buildUnsupportedRequest(tenantNamespace, probeToken);
  const expectedMixedChars = mixed.units.reduce((sum, unit) => sum + unit.text.length, 0);

  samples.push(await timedCheck(client, mixed, "cold-mixed"));
  samples.push(await timedCheck(client, mixed, "warm-mixed-repeat"));
  samples.push(await timedCheck(client, unsupported, "unsupported-only"));
  for (const sample of samples) {
    check(
      `request-${sample.name}-succeeded`,
      sample.status === 200 && sample.schemaValid === true,
      {
        status: sample.status,
        errorCode: sample.errorCode,
        coverageStatus: sample.coverageStatus,
      },
    );
  }

  const afterCountResult = queryD1(
    databaseId,
    "SELECT COUNT(*) AS count FROM interactive_check_metering",
  );
  afterCount = Number(firstResults(afterCountResult)[0]?.count ?? 0);
  afterSize = Number(afterCountResult.meta?.size_after ?? 0);
  rowsForTenant = firstResults(
    queryD1(
      databaseId,
      `SELECT * FROM interactive_check_metering
        WHERE tenant_scope = ? AND tenant_namespace = ?`,
      [tenantScope, tenantNamespace],
    ),
  );

  check("row-count-increased-by-three", afterCount - beforeCount === 3, {
    beforeCount,
    afterCount,
    delta: afterCount - beforeCount,
  });
  check("exactly-three-tenant-rows", rowsForTenant.length === 3, {
    rows: rowsForTenant.length,
  });

  const coldRow = uniqueMatchingRow(
    rowsForTenant,
    (row) =>
      Number(row.unit_count) === 3 &&
      Number(row.backend_request_count) === 3 &&
      Number(row.cache_miss_count) === 3 &&
      Number(row.cache_hit_count) === 0,
  );
  const warmRow = uniqueMatchingRow(
    rowsForTenant,
    (row) =>
      Number(row.unit_count) === 3 &&
      Number(row.backend_request_count) === 0 &&
      Number(row.cache_miss_count) === 0 &&
      Number(row.cache_hit_count) === 3,
  );
  const unsupportedRow = uniqueMatchingRow(
    rowsForTenant,
    (row) =>
      Number(row.unit_count) === 1 &&
      Number(row.checked_unit_count) === 0 &&
      Number(row.backend_request_count) === 0 &&
      Number(row.cache_hit_count) === 0 &&
      Number(row.cache_miss_count) === 0 &&
      Number(row.cache_disabled_count) === 0,
  );

  check("cold-row-counters-unique", Boolean(coldRow), {
    matched: rowsForTenant.filter(
      (row) =>
        Number(row.unit_count) === 3 &&
        Number(row.backend_request_count) === 3 &&
        Number(row.cache_miss_count) === 3 &&
        Number(row.cache_hit_count) === 0,
    ).length,
  });
  check("warm-row-counters-unique", Boolean(warmRow), {
    matched: rowsForTenant.filter(
      (row) =>
        Number(row.unit_count) === 3 &&
        Number(row.backend_request_count) === 0 &&
        Number(row.cache_miss_count) === 0 &&
        Number(row.cache_hit_count) === 3,
    ).length,
  });
  check("unsupported-row-counters-unique", Boolean(unsupportedRow), {
    matched: rowsForTenant.filter(
      (row) =>
        Number(row.unit_count) === 1 &&
        Number(row.checked_unit_count) === 0 &&
        Number(row.backend_request_count) === 0 &&
        Number(row.cache_hit_count) === 0 &&
        Number(row.cache_miss_count) === 0 &&
        Number(row.cache_disabled_count) === 0,
    ).length,
  });

  for (const [name, row] of [
    ["cold", coldRow],
    ["warm", warmRow],
    ["unsupported", unsupportedRow],
  ]) {
    if (!row) {
      continue;
    }
    check(
      `${name}-row-versioning`,
      row.metering_revision === INTERACTIVE_CHECK_METERING_REVISION &&
        row.contract_version === CONTRACT_VERSION &&
        row.capability_revision === CAPABILITY_REVISION,
      {
        meteringRevision: row.metering_revision,
        contractVersion: row.contract_version,
        capabilityRevision: row.capability_revision,
      },
    );
    check(
      `${name}-row-completed-success`,
      row.status === "succeeded" && typeof row.completed_at === "string" && row.error_code === null,
      {
        status: row.status,
        completedAtType: typeof row.completed_at,
        errorCode: row.error_code,
      },
    );
    check(
      `${name}-row-failures-zero`,
      Number(row.cache_write_failure_count) === 0 &&
        Number(row.cache_invalid_artifact_count) === 0 &&
        Number(row.cache_lookup_failure_count) === 0,
      {
        writeFailures: row.cache_write_failure_count,
        invalidArtifacts: row.cache_invalid_artifact_count,
        lookupFailures: row.cache_lookup_failure_count,
      },
    );
  }

  if (coldRow) {
    check(
      "cold-row-input-counts",
      Number(coldRow.char_count) === expectedMixedChars &&
        Number(coldRow.checked_unit_count) === 3 &&
        Number(coldRow.checked_char_count) === expectedMixedChars &&
        Number(coldRow.backend_char_count) === expectedMixedChars &&
        Number(coldRow.backend_ms_total) > 0,
      {
        expectedChars: expectedMixedChars,
        actual: {
          chars: coldRow.char_count,
          checkedUnits: coldRow.checked_unit_count,
          checkedChars: coldRow.checked_char_count,
          backendChars: coldRow.backend_char_count,
          backendMsTotal: coldRow.backend_ms_total,
        },
      },
    );
  }
  if (warmRow) {
    check(
      "warm-row-input-counts",
      Number(warmRow.char_count) === expectedMixedChars &&
        Number(warmRow.checked_unit_count) === 3 &&
        Number(warmRow.checked_char_count) === expectedMixedChars &&
        Number(warmRow.backend_char_count) === 0 &&
        Number(warmRow.backend_ms_total) === 0,
      {
        expectedChars: expectedMixedChars,
        actual: {
          chars: warmRow.char_count,
          checkedUnits: warmRow.checked_unit_count,
          checkedChars: warmRow.checked_char_count,
          backendChars: warmRow.backend_char_count,
          backendMsTotal: warmRow.backend_ms_total,
        },
      },
    );
  }
  if (unsupportedRow) {
    check(
      "unsupported-row-input-counts",
      Number(unsupportedRow.char_count) === unsupported.units[0].text.length &&
        Number(unsupportedRow.checked_char_count) === 0 &&
        Number(unsupportedRow.backend_char_count) === 0,
      {
        expectedChars: unsupported.units[0].text.length,
        actual: {
          chars: unsupportedRow.char_count,
          checkedChars: unsupportedRow.checked_char_count,
          backendChars: unsupportedRow.backend_char_count,
        },
      },
    );
  }

  const serializedRows = JSON.stringify(rowsForTenant);
  const privacyNeedles = [
    ...mixed.units.flatMap((unit) => [unit.text, unit.unitId]),
    unsupported.units[0].text,
    unsupported.units[0].unitId,
    mixed.documentId,
    unsupported.documentId,
  ];
  const positiveControl = JSON.stringify({ mixed, unsupported });
  check(
    "privacy-scan-positive-control",
    privacyNeedles.every((needle) => positiveControl.includes(needle)),
    {
      needleCount: privacyNeedles.length,
    },
  );
  check(
    "metering-rows-contain-no-text-or-locators",
    privacyNeedles.every((needle) => !serializedRows.includes(needle)),
    {
      scannedNeedleClasses: ["unit plaintext", "unitId", "documentId"],
      needleCount: privacyNeedles.length,
    },
  );
} catch (error) {
  probeError = error instanceof Error ? error.message : String(error);
  failures.push(probeError);
}

const rowFacts = rowsForTenant.map((row) => ({
  checkId: row.check_id,
  status: row.status,
  createdAt: row.created_at,
  completedAt: row.completed_at,
  meteringRevision: row.metering_revision,
  contractVersion: row.contract_version,
  capabilityRevision: row.capability_revision,
  detailLevel: row.detail_level,
  counts: {
    units: Number(row.unit_count),
    chars: Number(row.char_count),
    checkedUnits: Number(row.checked_unit_count),
    checkedChars: Number(row.checked_char_count),
    responseBytes: Number(row.response_bytes),
    findings: Number(row.finding_count),
    backendRequests: Number(row.backend_request_count),
    backendChars: Number(row.backend_char_count),
    backendMsTotal: Number(row.backend_ms_total),
    cacheHits: Number(row.cache_hit_count),
    cacheMisses: Number(row.cache_miss_count),
    cacheDisabled: Number(row.cache_disabled_count),
    cacheWriteFailures: Number(row.cache_write_failure_count),
    cacheInvalidArtifacts: Number(row.cache_invalid_artifact_count),
    cacheLookupFailures: Number(row.cache_lookup_failure_count),
  },
  errorCode: row.error_code,
  serializedColumnChars: serializedColumnChars(row),
}));

const report = {
  schema: "language-tools/interactive-metering-probe@2",
  generatedAt: new Date().toISOString(),
  status:
    failures.length === 0 && checks.every((entry) => entry.status === "pass") ? "pass" : "fail",
  target: {
    baseUrl: options.baseUrl,
    databaseName,
    databaseId,
    tenantNamespace,
    accessConsumerDigest,
  },
  privacy: {
    accessConsumer: "sha256 digest only",
    plaintextAndLocators: "scanned in memory; not copied into this report",
  },
  migration: {
    migrations,
    columns,
    indexes,
  },
  storage: {
    rowsBefore: beforeCount,
    rowsAfter: afterCount,
    rowDelta:
      typeof beforeCount === "number" && typeof afterCount === "number"
        ? afterCount - beforeCount
        : undefined,
    d1SizeAfterBeforeBytes: beforeSize,
    d1SizeAfterAfterBytes: afterSize,
    d1SizeDeltaBytes:
      typeof beforeSize === "number" && typeof afterSize === "number"
        ? afterSize - beforeSize
        : undefined,
    note: "D1 size_after is page-level database metadata observed through read queries; serializedColumnChars is a lower-bound row-width estimate, not exact storage bytes.",
  },
  samples: samples.map((sample) => ({
    name: sample.name,
    status: sample.status,
    durationMs: sample.durationMs,
    schemaValid: sample.schemaValid,
    coverageStatus: sample.coverageStatus,
    resultCount: sample.resultCount,
    findingCount: sample.findingCount,
    errorCode: sample.errorCode,
  })),
  rowFacts,
  checks,
  error: probeError,
};

await mkdir(dirname(resolve(options.output)), { recursive: true });
await writeFile(resolve(options.output), `${JSON.stringify(report, null, 2)}\n`, "utf8");
await chmod(resolve(options.output), 0o600);
console.log(
  JSON.stringify(
    {
      outputPath: resolve(options.output),
      status: report.status,
      checks: `${checks.filter((entry) => entry.status === "pass").length}/${checks.length}`,
      rows: rowFacts.length,
      rowDelta: report.storage.rowDelta,
      error: probeError,
    },
    null,
    2,
  ),
);
if (report.status !== "pass") {
  process.exitCode = 1;
}

async function timedCheck(client, request, name) {
  const started = performance.now();
  try {
    const response = await client.check(request);
    const parsed = checkResponseSchema.safeParse(response);
    return {
      name,
      status: 200,
      durationMs: round(performance.now() - started, 3),
      schemaValid: parsed.success,
      coverageStatus: response.coverage?.status,
      resultCount: response.results?.length,
      findingCount: response.results?.reduce((sum, result) => sum + result.findings.length, 0),
    };
  } catch (error) {
    return {
      name,
      status: typeof error?.status === "number" ? error.status : 0,
      durationMs: round(performance.now() - started, 3),
      schemaValid: false,
      errorCode: error?.code ?? (error instanceof Error ? error.name : "unknown_error"),
    };
  }
}

function buildMixedRequest(namespace, token) {
  return checkRequestSchema.parse({
    schema: "language-tools/check-request@2",
    tenantNamespace: namespace,
    documentId: `interactive-metering-${token}`,
    unitRegistryRevision: "interactive-metering-registry-2",
    lang: "de",
    detailLevel: "diagnostic",
    units: [
      {
        unitId: `metering-de-${token}`,
        unitKind: "paragraph",
        analysisProfile: "prose",
        text: `Das ist ein eindeutiger messtechnischer Testsatz ${token}.`,
      },
      {
        unitId: `metering-uk-${token}`,
        unitKind: "paragraph",
        analysisProfile: "prose",
        lang: "uk",
        text: `Це унікальний вимірювальний тестовий текст ${token}.`,
      },
      {
        unitId: `metering-ru-${token}`,
        unitKind: "paragraph",
        analysisProfile: "prose",
        lang: "ru",
        text: `Это уникальный измерительный тестовый текст ${token}.`,
      },
    ],
  });
}

function buildUnsupportedRequest(namespace, token) {
  return checkRequestSchema.parse({
    schema: "language-tools/check-request@2",
    tenantNamespace: namespace,
    documentId: `interactive-metering-unsupported-${token}`,
    unitRegistryRevision: "interactive-metering-registry-2",
    lang: "uz",
    detailLevel: "diagnostic",
    units: [
      {
        unitId: `metering-uz-${token}`,
        unitKind: "paragraph",
        analysisProfile: "prose",
        text: `Bu noyob o'lchov sinov matni ${token}.`,
      },
    ],
  });
}

function queryD1(database, sql, params) {
  const batch = JSON.stringify([
    {
      sql,
      ...(params ? { params } : {}),
    },
  ]);
  const value = cfJson(["d1", "query", database, "--batch", batch]);
  const first = Array.isArray(value) ? value[0] : undefined;
  if (!first?.success) {
    throw new Error(`D1 query failed for metering probe: ${sql}`);
  }
  return first;
}

function firstResults(queryResult) {
  return Array.isArray(queryResult?.results) ? queryResult.results : [];
}

async function resolveDatabaseId(name) {
  const databases = cfJson(["d1", "list"]);
  const matches = (Array.isArray(databases) ? databases : []).filter(
    (database) => database.name === name,
  );
  if (matches.length !== 1) {
    throw new Error(`expected exactly one D1 database named ${name}, found ${matches.length}`);
  }
  return matches[0].uuid;
}

function cfJson(args) {
  const result = spawnSync(pnpm, ["--dir", workerDir, "exec", "cf", ...args], {
    cwd: root,
    env: process.env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) {
    throw new Error(`cf ${args[0]} ${args[1] ?? ""} failed: ${result.stderr || result.stdout}`);
  }
  const parsed = JSON.parse(result.stdout);
  return parsed && typeof parsed === "object" && "result" in parsed ? parsed.result : parsed;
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

function uniqueMatchingRow(rows, predicate) {
  const matches = rows.filter(predicate);
  return matches.length === 1 ? matches[0] : undefined;
}

function serializedColumnChars(row) {
  return Object.values(row).reduce((sum, value) => sum + String(value ?? "").length, 0);
}

function expectedColumns() {
  return [
    "check_id",
    "tenant_scope",
    "tenant_namespace",
    "status",
    "created_at",
    "completed_at",
    "metering_revision",
    "contract_version",
    "capability_revision",
    "detail_level",
    "unit_count",
    "char_count",
    "checked_unit_count",
    "checked_char_count",
    "response_bytes",
    "finding_count",
    "backend_request_count",
    "backend_char_count",
    "backend_ms_total",
    "cache_hit_count",
    "cache_miss_count",
    "cache_disabled_count",
    "cache_write_failure_count",
    "cache_invalid_artifact_count",
    "cache_lookup_failure_count",
    "error_code",
  ];
}

function arraysEqual(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

function round(value, digits) {
  return Number(value.toFixed(digits));
}

function check(id, pass, details) {
  checks.push({ id, status: pass ? "pass" : "fail", details });
  if (!pass) {
    failures.push(id);
  }
}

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
