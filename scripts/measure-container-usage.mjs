#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const options = parseArgs(process.argv.slice(2));
if (!options.applicationId || !options.start || !options.end || !options.output) {
  console.error(
    "Usage: node scripts/measure-container-usage.mjs --application-id <id> --start <rfc3339> --end <rfc3339> --output <usage.json> [--scope-account <account-id>] [--label <label>] [--baseline-usage <usage.json>]",
  );
  process.exit(2);
}

const applicationId = normalizeApplicationId(options.applicationId);
const query = `SELECT timestamp, instanceId, sampleInterval, cpuTimeSeconds, wallTimeSeconds, allocatedMemoryBytes, memoryBytes, vcpus, diskAvailableBytes, diskUsedBytes, rxBytes, txBytes FROM events.containerMetrics WHERE applicationId = '${sqlString(applicationId)}' AND timestamp >= '${sqlString(options.start)}' AND timestamp < '${sqlString(options.end)}' ORDER BY timestamp ASC LIMIT 10000 FORMAT JSON`;
const args = ["sql", "query", query];
if (options.scopeAccount) {
  args.push("--scope-account", options.scopeAccount);
}
const response = JSON.parse(cfRaw(args));
const rows = Array.isArray(response.data) ? response.data : [];
if (rows.length >= 10_000) {
  throw new Error("container metrics row limit reached; narrow the measurement window");
}
if (rows.length === 0) {
  throw new Error("no container metrics rows in the requested window");
}

const workloadCpuSec = sum(rows, "cpuTimeSeconds");
const sampledWallSec = sum(rows, "wallTimeSeconds");
const allocatedVcpuSec = rows.reduce(
  (total, row) => total + number(row.wallTimeSeconds) * number(row.vcpus),
  0,
);
const allocatedMemoryByteSec = rows.reduce(
  (total, row) => total + number(row.allocatedMemoryBytes) * number(row.wallTimeSeconds),
  0,
);
const allocatedDiskByteSec = rows.reduce(
  (total, row) => total + number(row.diskAvailableBytes) * number(row.wallTimeSeconds),
  0,
);
const memoryValues = rows.map((row) => number(row.memoryBytes)).sort((left, right) => left - right);
const diskUsedValues = rows
  .map((row) => number(row.diskUsedBytes))
  .sort((left, right) => left - right);
const cpuUtilizationValues = rows
  .map((row) => {
    const denominator = number(row.wallTimeSeconds) * number(row.vcpus);
    return denominator > 0 ? number(row.cpuTimeSeconds) / denominator : 0;
  })
  .sort((left, right) => left - right);
const sampleIntervals = [...new Set(rows.map((row) => number(row.sampleInterval)))].sort(
  (left, right) => left - right,
);
if (sampleIntervals.some((interval) => interval !== 1)) {
  throw new Error(
    `adaptive container metric sample intervals other than 1 are not supported by this exact aggregation: ${sampleIntervals.join(", ")}`,
  );
}
const instanceIds = [...new Set(rows.map((row) => row.instanceId).filter(Boolean))].sort();
const allocatedMemoryGiBH = allocatedMemoryByteSec / 2 ** 30 / 3600;
const allocatedDiskGBH = allocatedDiskByteSec / 1e9 / 3600;
const marginalRates = {
  memoryDollarsPerGiBH: 0.009,
  cpuDollarsPerVcpuH: 0.072,
  diskDollarsPerGBH: 0.000252,
};
const marginalCostArithmetic = {
  memory: allocatedMemoryGiBH * marginalRates.memoryDollarsPerGiBH,
  workloadCpu: (workloadCpuSec / 3600) * marginalRates.cpuDollarsPerVcpuH,
  disk: allocatedDiskGBH * marginalRates.diskDollarsPerGBH,
};
marginalCostArithmetic.total =
  marginalCostArithmetic.memory + marginalCostArithmetic.workloadCpu + marginalCostArithmetic.disk;

const summary = {
  schema: "language-tools/container-usage-measurement@1",
  measuredAt: new Date().toISOString(),
  label: options.label,
  applicationId,
  window: {
    start: options.start,
    end: options.end,
    semantics: "timestamp >= start and timestamp < end",
  },
  query,
  queryStatistics: response.statistics,
  samples: rows.length,
  sampleIntervals,
  instanceIds,
  firstSampleAt: rows[0]?.timestamp,
  lastSampleAt: rows.at(-1)?.timestamp,
  workloadCpuSec,
  sampledWallSec,
  allocatedVcpuSec,
  cpuUtilization: {
    capacityWeightedMean: allocatedVcpuSec > 0 ? workloadCpuSec / allocatedVcpuSec : 0,
    max: cpuUtilizationValues.at(-1) ?? 0,
    p50: percentile(cpuUtilizationValues, 0.5),
    p95: percentile(cpuUtilizationValues, 0.95),
    note: "capacityWeightedMean is workloadCpuSec/sum(wallTimeSeconds*vcpus); max/p50/p95 are per-sample cpuTimeSeconds/(wallTimeSeconds*vcpus), unweighted across metric samples",
  },
  allocatedMemoryByteSec,
  allocatedMemoryGiBH,
  allocatedDiskByteSec,
  allocatedDiskGBH,
  memoryBytes: {
    max: memoryValues.at(-1) ?? 0,
    p50: percentile(memoryValues, 0.5),
    p95: percentile(memoryValues, 0.95),
  },
  diskUsedBytes: {
    max: diskUsedValues.at(-1) ?? 0,
    p50: percentile(diskUsedValues, 0.5),
    p95: percentile(diskUsedValues, 0.95),
  },
  networkBytes: {
    rx: sum(rows, "rxBytes"),
    tx: sum(rows, "txBytes"),
  },
  marginalRates,
  marginalCostArithmetic,
  notes: [
    "events.containerMetrics reports workload CPU time. MicroVM/sandbox CPU overhead visible in Cloudflare GraphQL billing telemetry is not present in this SQL dataset and is intentionally not estimated.",
    "Marginal arithmetic uses current Workers Paid marginal rates before monthly included allowances, taxes, plan minimums, billing-unit rounding, and shared-account usage; it is not an invoice.",
    "This script validates that every returned sample uses sampleInterval 1 and refuses adaptive reweighting rather than silently mixing exact and sampled rows.",
  ],
};

if (options.baselineUsage) {
  const baseline = JSON.parse(readText(options.baselineUsage));
  summary.baselineComparison = {
    baselineLabel: baseline.label,
    workloadCpuSecDeltaRatio: ratioDelta(baseline.workloadCpuSec, workloadCpuSec),
    allocatedMemoryGiBHDeltaRatio: ratioDelta(baseline.allocatedMemoryGiBH, allocatedMemoryGiBH),
    allocatedDiskGBHDeltaRatio: ratioDelta(baseline.allocatedDiskGBH, allocatedDiskGBH),
    marginalTotalDeltaRatio: ratioDelta(
      baseline.marginalCostArithmetic?.total,
      marginalCostArithmetic.total,
    ),
    note: "negative delta ratios mean the measured run used less than baseline",
  };
}

mkdirSync(dirname(options.output), { recursive: true });
writeFileSync(options.output, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
chmodSync(options.output, 0o600);
console.log(
  JSON.stringify(
    {
      output: options.output,
      samples: summary.samples,
      workloadCpuSec,
      allocatedMemoryGiBH,
      marginalTotal: marginalCostArithmetic.total,
      firstSampleAt: summary.firstSampleAt,
      lastSampleAt: summary.lastSampleAt,
    },
    null,
    2,
  ),
);

function cfRaw(args) {
  const result = spawnSync(
    process.platform === "win32" ? "pnpm.cmd" : "pnpm",
    ["--dir", "packages/worker", "exec", "cf", ...args],
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: process.env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `cf ${args.join(" ")} failed: ${(result.stderr || result.stdout).slice(0, 800)}`,
    );
  }
  return result.stdout;
}

function normalizeApplicationId(value) {
  const compact = value.replaceAll("-", "").toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(compact)) {
    throw new Error(
      "--application-id must be a 32-character hexadecimal id, with or without hyphens",
    );
  }
  return [
    compact.slice(0, 8),
    compact.slice(8, 12),
    compact.slice(12, 16),
    compact.slice(16, 20),
    compact.slice(20),
  ].join("-");
}

function sqlString(value) {
  if (!/^[0-9A-Za-z_:+./-]+$/.test(value)) {
    throw new Error(`unsafe SQL literal character in ${JSON.stringify(value)}`);
  }
  return value;
}

function sum(rows, key) {
  return rows.reduce((total, row) => total + number(row[key]), 0);
}

function number(value) {
  const parsed = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function percentile(sortedValues, fraction) {
  if (sortedValues.length === 0) {
    return 0;
  }
  const index = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil(fraction * sortedValues.length) - 1),
  );
  return sortedValues[index];
}

function ratioDelta(baseline, measured) {
  if (!Number.isFinite(baseline) || baseline === 0 || !Number.isFinite(measured)) {
    return undefined;
  }
  return (measured - baseline) / baseline;
}

function readText(path) {
  return readFileSync(path, "utf8");
}

function parseArgs(args) {
  const result = {};
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    if (!key.startsWith("--")) {
      throw new Error(`unexpected positional argument: ${key}`);
    }
    result[toCamelCase(key.slice(2))] = args[index + 1];
    index += 1;
  }
  return result;
}

function toCamelCase(value) {
  return value.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}
