#!/usr/bin/env node
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const CLASS_A_ACTIONS = new Set([
  "ListBuckets",
  "PutBucket",
  "ListObjects",
  "PutObject",
  "CopyObject",
  "CompleteMultipartUpload",
  "CreateMultipartUpload",
  "LifecycleStorageTierTransition",
  "ListMultipartUploads",
  "UploadPart",
  "UploadPartCopy",
  "ListParts",
  "PutBucketEncryption",
  "PutBucketCors",
  "PutBucketLifecycleConfiguration",
]);
const CLASS_B_ACTIONS = new Set([
  "HeadBucket",
  "HeadObject",
  "GetObject",
  "UsageSummary",
  "GetBucketEncryption",
  "GetBucketLocation",
  "GetBucketCors",
  "GetBucketLifecycleConfiguration",
]);
const FREE_ACTIONS = new Set([
  "DeleteObject",
  "DeleteObjects",
  "DeleteBucket",
  "AbortMultipartUpload",
]);

const options = parseArgs(process.argv.slice(2));
if (!options.telemetry || !options.output) {
  console.error(
    "Usage: node scripts/calculate-evaluation-usage-cost.mjs --telemetry <telemetry.json> --output <usage-cost.json>",
  );
  process.exit(2);
}

const telemetry = JSON.parse(readFileSync(options.telemetry, "utf8"));
const containerUsage = requiredObject(telemetry.container?.usage, "container.usage");
const containerMetrics = requiredObject(telemetry.container?.metrics, "container.metrics");
const containerMetricsSum = requiredObject(containerMetrics.sum, "container.metrics.sum");
const containerMetricsMax = requiredObject(containerMetrics.max, "container.metrics.max");
const containerMetricsQuantiles = requiredObject(
  containerMetrics.quantiles,
  "container.metrics.quantiles",
);
const billingCpuSec = requiredNumber(containerUsage.cpuTimeSec, "container.usage.cpuTimeSec");
const workloadCpuSec = requiredNumber(
  containerMetricsSum.cpuTimeSec,
  "container.metrics.sum.cpuTimeSec",
);
const allocatedMemoryByteSec = requiredNumber(
  containerUsage.allocatedMemory,
  "container.usage.allocatedMemory",
);
const allocatedDiskByteSec = requiredNumber(
  containerUsage.allocatedDisk,
  "container.usage.allocatedDisk",
);
const allocatedMemoryGiBH = allocatedMemoryByteSec / 2 ** 30 / 3600;
const allocatedDiskGBH = allocatedDiskByteSec / 1e9 / 3600;
const containerRates = {
  memoryDollarsPerGiBH: 0.009,
  cpuDollarsPerVcpuH: 0.072,
  diskDollarsPerGBH: 0.000252,
};
const containerCost = {
  memory: allocatedMemoryGiBH * containerRates.memoryDollarsPerGiBH,
  cpu: (billingCpuSec / 3600) * containerRates.cpuDollarsPerVcpuH,
  disk: allocatedDiskGBH * containerRates.diskDollarsPerGBH,
};
containerCost.total = containerCost.memory + containerCost.cpu + containerCost.disk;

const workerRows = requiredArray(telemetry.worker?.invocations, "worker.invocations");
const workerByType = Object.fromEntries(
  workerRows.map((row) => {
    const dimensions = requiredObject(row.dimensions, "worker.invocations[].dimensions");
    const sum = requiredObject(row.sum, "worker.invocations[].sum");
    const eventType = requiredString(dimensions.eventType, "worker invocation eventType");
    return [
      eventType,
      {
        requests: requiredNumber(sum.requests, `worker ${eventType} requests`),
        cpuTimeUs: requiredNumber(sum.cpuTimeUs, `worker ${eventType} cpuTimeUs`),
        wallTimeUs: requiredNumber(
          sum.wallTimeUs ?? sum.wallTime,
          `worker ${eventType} wallTimeUs`,
        ),
        responseBodySizeBytes: requiredNumber(
          sum.responseBodySize,
          `worker ${eventType} responseBodySize`,
        ),
        subrequests: requiredNumber(sum.subrequests, `worker ${eventType} subrequests`),
        errors: requiredNumber(sum.errors, `worker ${eventType} errors`),
      },
    ];
  }),
);
const totalWorkerRequests = Object.values(workerByType).reduce((sum, row) => sum + row.requests, 0);
const totalWorkerCpuMs =
  Object.values(workerByType).reduce((sum, row) => sum + row.cpuTimeUs, 0) / 1000;
const workerRates = {
  requestsDollarsPerMillion: 0.3,
  cpuDollarsPerMillionMs: 0.02,
};
const workerCost = {
  requests: (totalWorkerRequests / 1e6) * workerRates.requestsDollarsPerMillion,
  cpu: (totalWorkerCpuMs / 1e6) * workerRates.cpuDollarsPerMillionMs,
};
workerCost.total = workerCost.requests + workerCost.cpu;

const doInvocation = requiredObject(
  telemetry.durableObject?.invocations?.[0]?.sum,
  "durableObject.invocations[0].sum",
);
const doPeriodic = requiredObject(
  telemetry.durableObject?.periodic?.[0]?.sum,
  "durableObject.periodic[0].sum",
);
const doRequests = requiredNumber(doInvocation.requests, "durableObject requests");
const doDurationGBs = requiredNumber(doPeriodic.duration, "durableObject duration");
const doRowsRead = requiredNumber(doPeriodic.rowsRead, "durableObject rowsRead");
const doRowsWritten = requiredNumber(doPeriodic.rowsWritten, "durableObject rowsWritten");
const doRates = {
  requestsDollarsPerMillion: 0.15,
  durationDollarsPerMillionGBs: 12.5,
  rowsReadDollarsPerMillion: 0.001,
  rowsWrittenDollarsPerMillion: 1.0,
};
const doCost = {
  requests: (doRequests / 1e6) * doRates.requestsDollarsPerMillion,
  duration: (doDurationGBs / 1e6) * doRates.durationDollarsPerMillionGBs,
  rowsRead: (doRowsRead / 1e6) * doRates.rowsReadDollarsPerMillion,
  rowsWritten: (doRowsWritten / 1e6) * doRates.rowsWrittenDollarsPerMillion,
};
doCost.total = doCost.requests + doCost.duration + doCost.rowsRead + doCost.rowsWritten;

const r2Rows = requiredArray(telemetry.r2?.operations, "r2.operations");
const operations = {};
let classAOperations = 0;
let classBOperations = 0;
let freeOperations = 0;
for (const row of r2Rows) {
  const dimensions = requiredObject(row.dimensions, "r2.operations[].dimensions");
  const sum = requiredObject(row.sum, "r2.operations[].sum");
  const actionType = requiredString(dimensions.actionType, "R2 actionType");
  const actionStatus = requiredString(dimensions.actionStatus, "R2 actionStatus");
  const requests = requiredNumber(sum.requests, `R2 ${actionType} requests`);
  operations[`${actionType}/${actionStatus}`] =
    (operations[`${actionType}/${actionStatus}`] ?? 0) + requests;
  if (CLASS_A_ACTIONS.has(actionType)) {
    classAOperations += requests;
  } else if (CLASS_B_ACTIONS.has(actionType)) {
    classBOperations += requests;
  } else if (FREE_ACTIONS.has(actionType)) {
    freeOperations += requests;
  } else {
    throw new Error(`unclassified R2 actionType: ${actionType}`);
  }
}
const r2Rates = {
  classADollarsPerMillion: 4.5,
  classBDollarsPerMillion: 0.36,
};
const r2Cost = {
  classA: (classAOperations / 1e6) * r2Rates.classADollarsPerMillion,
  classB: (classBOperations / 1e6) * r2Rates.classBDollarsPerMillion,
};
r2Cost.total = r2Cost.classA + r2Cost.classB;

const d1Sum = requiredObject(telemetry.d1?.analytics?.[0]?.sum, "d1.analytics[0].sum");
const d1RowsRead = requiredNumber(d1Sum.rowsRead, "d1 rowsRead");
const d1RowsWritten = requiredNumber(d1Sum.rowsWritten, "d1 rowsWritten");
const d1Rates = {
  rowsReadDollarsPerMillion: 0.001,
  rowsWrittenDollarsPerMillion: 1.0,
};
const d1Cost = {
  rowsRead: (d1RowsRead / 1e6) * d1Rates.rowsReadDollarsPerMillion,
  rowsWritten: (d1RowsWritten / 1e6) * d1Rates.rowsWrittenDollarsPerMillion,
};
d1Cost.total = d1Cost.rowsRead + d1Cost.rowsWritten;

const workflowSteps = requiredNumber(telemetry.workflow?.steps, "workflow.steps");
const workflowStepCost = (workflowSteps / 100_000) * 0.8;
const retained = requiredObject(telemetry.retainedObjectStorage, "retainedObjectStorage");
const cacheObjectBytes = requiredNumber(retained.cacheObjectBytes, "retained cacheObjectBytes");
const finalEvidenceBytes = requiredNumber(
  retained.finalEvidenceBytes,
  "retained finalEvidenceBytes",
);
const combinedRetainedBytes = cacheObjectBytes + finalEvidenceBytes;
const configuredRetentionDays = requiredNumber(
  retained.configuredRetentionDays,
  "retained configuredRetentionDays",
);
const retainedOneYearCost = (combinedRetainedBytes / 1e9) * 0.015 * 12;

const subtotal =
  containerCost.total + workerCost.total + doCost.total + r2Cost.total + d1Cost.total;
const summary = {
  schema: "language-tools/evaluation-usage-cost@1",
  measuredAt: new Date().toISOString(),
  evaluationId: telemetry.evaluationId,
  label: telemetry.label,
  environment: telemetry.environment ?? "isolated-dev",
  windows: telemetry.windows,
  container: {
    billingCpuSec,
    workloadCpuSec,
    microVmSandboxCpuOverheadSec: billingCpuSec - workloadCpuSec,
    allocatedMemoryByteSec,
    allocatedMemoryGiBH,
    allocatedDiskByteSec,
    allocatedDiskGBH,
    txBytes: requiredNumber(containerUsage.txBytes, "container.usage.txBytes"),
    memoryMaxBytes: requiredNumber(containerMetricsMax.memory, "container memory max"),
    memoryP95Bytes: requiredNumber(containerMetricsQuantiles.memoryP95, "container memoryP95"),
    memoryP50Bytes: requiredNumber(containerMetricsQuantiles.memoryP50, "container memoryP50"),
    cpuUtilizationMax: requiredNumber(containerMetricsMax.cpuUtilization, "container cpu max"),
    cpuUtilizationP95: requiredNumber(
      containerMetricsQuantiles.cpuUtilizationP95,
      "container cpuUtilizationP95",
    ),
    diskUsageMaxBytes: requiredNumber(containerMetricsMax.diskUsage, "container diskUsage max"),
    marginalRates: containerRates,
    marginalCostArithmetic: containerCost,
  },
  worker: {
    ...workerByType,
    totalRequests: totalWorkerRequests,
    totalCpuMs: totalWorkerCpuMs,
    marginalRates: workerRates,
    marginalCostArithmetic: workerCost,
  },
  durableObject: {
    requests: doRequests,
    errors: requiredNumber(doInvocation.errors, "durableObject errors"),
    wallTimeUs: requiredNumber(doInvocation.wallTime, "durableObject wallTime"),
    activeTimeUs: requiredNumber(doPeriodic.activeTime, "durableObject activeTime"),
    cpuTimeUs: requiredNumber(doPeriodic.cpuTime, "durableObject cpuTime"),
    durationGBs: doDurationGBs,
    rowsRead: doRowsRead,
    rowsWritten: doRowsWritten,
    marginalRates: doRates,
    marginalCostArithmetic: doCost,
  },
  r2: {
    operations,
    classAOperations,
    classBOperations,
    freeOperations,
    marginalRates: r2Rates,
    marginalCostArithmetic: r2Cost,
  },
  d1: {
    readQueries: requiredNumber(d1Sum.readQueries, "d1 readQueries"),
    writeQueries: requiredNumber(d1Sum.writeQueries, "d1 writeQueries"),
    rowsRead: d1RowsRead,
    rowsWritten: d1RowsWritten,
    queryBatchResponseBytes: requiredNumber(
      d1Sum.queryBatchResponseBytes,
      "d1 queryBatchResponseBytes",
    ),
    databaseSizeBytesMax: telemetry.d1?.storage?.[0]?.max?.databaseSizeBytes,
    marginalRates: d1Rates,
    marginalCostArithmetic: d1Cost,
  },
  workflow: {
    steps: workflowSteps,
    retention: telemetry.workflow?.retention ?? {
      success: "3 days",
      error: "7 days",
    },
    marginalRates: {
      stepsDollarsPerHundredThousand: 0.8,
      storageDollarsPerGBMonth: 0.2,
    },
    marginalStepCostArithmetic: workflowStepCost,
  },
  retainedObjectStorage: {
    cacheObjectCount: requiredNumber(retained.cacheObjectCount, "retained cacheObjectCount"),
    cacheObjectBytes,
    finalEvidenceBytes,
    combinedBytes: combinedRetainedBytes,
    configuredRetentionDays,
    standardStorageArithmeticOneYearDollarsAtCurrent015: retainedOneYearCost,
    note: "uses decimal GB and the legacy $0.015/GB-month Standard rate applicable to the existing subscription during the measurement window; future price migration and exact Cloudflare GB-month rounding are not modeled",
  },
  totals: {
    marginalArithmeticWithoutWorkflowStorage: subtotal,
    marginalArithmeticIncludingWorkflowStepRate: subtotal + workflowStepCost,
    dominantComponent: "container CPU and awake-time memory allocation",
  },
  nonClaims: [
    "This is marginal-rate arithmetic before monthly included allowances, taxes, plan minimums, billing-unit rounding, and shared-account usage; it is not an invoice.",
    "The free tier materially changes small-volume economics: this single account-level measurement does not imply production marginal cost at low volume.",
    "Workflow storage cost, R2 retained-object storage cost, network egress, Access, DNS, and control-plane operations outside the measured windows are not included in the marginal total.",
    "Telemetry windows intentionally include small observer/list/status traffic when noted in the telemetry input; they are conservative evidence inputs rather than exact per-tenant attribution.",
  ],
};

mkdirSync(dirname(options.output), { recursive: true });
writeFileSync(options.output, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
chmodSync(options.output, 0o600);
console.log(
  JSON.stringify(
    {
      output: options.output,
      total: summary.totals.marginalArithmeticIncludingWorkflowStepRate,
      containerTotal: containerCost.total,
      r2Total: r2Cost.total,
      workerTotal: workerCost.total,
      durableObjectTotal: doCost.total,
      d1Total: d1Cost.total,
    },
    null,
    2,
  ),
);

function requiredObject(value, name) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${name} must be an object`);
  }
  return value;
}

function requiredArray(value, name) {
  if (!Array.isArray(value)) {
    throw new Error(`${name} must be an array`);
  }
  return value;
}

function requiredNumber(value, name) {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`${name} must be a finite number`);
  }
  return parsed;
}

function requiredString(value, name) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${name} must be a non-empty string`);
  }
  return value;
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
