#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ANALYZED_LANGUAGES = new Set(["de", "uk", "ru"]);
const CHUNK_MAX_SEGMENTS = 128;
const CHUNK_MAX_CHARS = 64_000;

const options = parseArgs(process.argv.slice(2));
if (!options.evaluationId || !options.output) {
  console.error(
    "Usage: node scripts/analyze-evaluation-workflow.mjs --evaluation-id <id> --output <analysis.json> [--workflow-name <name>] [--workflow-json <instance.json>] [--input <create-request.json>] [--baseline-analysis <analysis.json>] [--container-application-id <id>] [--artifact-bucket-name <name>] [--cache-prefix <r2-prefix>] [--d1-database-id <id>]",
  );
  process.exit(2);
}

const workflowName = options.workflowName ?? "language-tools-dev-evaluations";
const d1DatabaseId = options.d1DatabaseId ?? "3bc2a380-1801-45b2-9281-5fdacb8e0f59";
const workflowRaw = options.workflowJson
  ? readFileSync(options.workflowJson, "utf8")
  : cfRaw([
      "workflows",
      "instances",
      "get",
      options.evaluationId,
      "--workflow-name",
      workflowName,
      "--simple",
      "false",
      "--order",
      "asc",
    ]);
const workflow = JSON.parse(workflowRaw);
const steps = Array.isArray(workflow.steps) ? workflow.steps : [];
const analyzeSteps = steps
  .map((step) => parseAnalyzeStep(step))
  .filter(Boolean)
  .sort((left, right) => left.chunkIndex - right.chunkIndex);
if (analyzeSteps.length === 0) {
  throw new Error(`workflow ${options.evaluationId} has no analyze-input-chunk steps`);
}

const preparationStep = steps.find((step) => step.name?.startsWith("prepare-evaluation-input"));
let preparationOutput = parseStepOutput(preparationStep);
if (!preparationOutput && preparationStep?.name && !options.workflowJson) {
  preparationOutput = fetchFullStepOutput({
    evaluationId: options.evaluationId,
    workflowName,
    stepName: preparationStep.name,
  });
}
const chunkMetadata = new Map();
for (const chunk of preparationOutput?.chunks ?? []) {
  chunkMetadata.set(chunk.index, {
    segmentCount: chunk.segmentCount,
    charCount: chunk.charCount,
    documentCount: chunk.documentCount,
  });
}
for (const step of analyzeSteps) {
  const metadata = chunkMetadata.get(step.chunkIndex);
  if (metadata) {
    Object.assign(step, metadata);
  }
}

const schedulingParallelism = workflow.output?.scheduling?.parallelism ?? 2;
const execution = analyzeExecution(analyzeSteps, schedulingParallelism);
const inputModel = options.input ? analyzeInputModel(options.input, analyzeSteps) : undefined;
const scheduling = analyzeScheduling(
  workflow.output?.scheduling,
  analyzeSteps,
  execution,
  inputModel,
  workflow.status,
);
const baseline = options.baselineAnalysis
  ? analyzeBaseline(options.baselineAnalysis, execution, inputModel, scheduling, analyzeSteps)
  : undefined;
const container = options.containerApplicationId
  ? analyzeContainerInstances(options.containerApplicationId, execution)
  : undefined;
const artifactLifecycle = options.artifactBucketName
  ? analyzeArtifactLifecycle({
      bucketName: options.artifactBucketName,
      evaluationId: options.evaluationId,
      cachePrefix: options.cachePrefix,
      managedInputArtifactId: preparationOutput?.managedInputArtifactId,
      evidenceRef: workflow.output?.evidenceRef,
      d1DatabaseId,
    })
  : undefined;

const summary = {
  schema: "language-tools/evaluation-chunk-scheduling-analysis@1",
  generatedAt: new Date().toISOString(),
  target: {
    evaluationId: options.evaluationId,
    workflowName,
  },
  workflow: {
    versionId: workflow.versionId,
    status: workflow.status,
    success: workflow.success,
    queued: workflow.queued,
    start: workflow.start,
    end: workflow.end,
    stepCount: workflow.step_count,
    output: publicWorkflowOutput(workflow.output),
    nonChunkSteps: steps
      .filter((step) => !step.name?.startsWith("analyze-input-chunk-"))
      .map((step) => ({
        name: step.name,
        type: step.type,
        start: step.start,
        end: step.end,
        durationSeconds:
          Number.isFinite(Date.parse(step.start)) && Number.isFinite(Date.parse(step.end))
            ? round((Date.parse(step.end) - Date.parse(step.start)) / 1000)
            : undefined,
        attempts: Array.isArray(step.attempts) ? step.attempts.length : undefined,
        success: step.success,
      })),
  },
  inputModel,
  execution,
  scheduling,
  baseline,
  container,
  artifactLifecycle,
  rows: analyzeSteps.map((step) => {
    const inputChunk = inputModel?.chunkStats?.[step.chunkIndex];
    return {
      chunkIndex: step.chunkIndex,
      start: step.start,
      end: step.end,
      durationSeconds: step.durationSeconds,
      findings: step.findings,
      cacheHits: step.cacheHits,
      cacheMisses: step.cacheMisses,
      distinctKeys: inputChunk?.distinctKeys,
      inputOrderFirstMisses: inputChunk?.firstUniqueKeys,
      inputOrderFirstChars: inputChunk?.firstUniqueChars,
      missDeltaFromInputOrderFirstUse:
        inputChunk?.firstUniqueKeys === undefined || step.cacheMisses === undefined
          ? undefined
          : step.cacheMisses - inputChunk.firstUniqueKeys,
      attempts: step.attempts,
      segmentCount: step.segmentCount,
      charCount: step.charCount,
      documentCount: step.documentCount,
    };
  }),
};

mkdirSync(dirname(options.output), { recursive: true });
writeFileSync(options.output, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
chmodSync(options.output, 0o600);
console.log(
  JSON.stringify(
    {
      output: options.output,
      evaluationId: options.evaluationId,
      status: workflow.status,
      slotUtilization: execution.slotUtilization,
      maxObservedParallelism: execution.maxObservedParallelism,
      cacheMisses: execution.totals.cacheMisses,
      schedulingAlgorithm: scheduling?.algorithm,
      schedulingValid: scheduling?.valid,
    },
    null,
    2,
  ),
);

function parseAnalyzeStep(step) {
  const match = /^analyze-input-chunk-(\d{6})(?:-\d+)?$/.exec(step?.name ?? "");
  if (!match || !step.start || !step.end) {
    return undefined;
  }
  const output = parseStepOutput(step) ?? {};
  const startMs = Date.parse(step.start);
  const endMs = Date.parse(step.end);
  return {
    chunkIndex: Number.parseInt(match[1], 10),
    name: step.name,
    start: step.start,
    end: step.end,
    startMs,
    endMs,
    durationSeconds: round((endMs - startMs) / 1000),
    findings: output.findings,
    cacheHits: output.cacheHits,
    cacheMisses: output.cacheMisses,
    attempts: Array.isArray(step.attempts) ? step.attempts.length : undefined,
    success: step.success === true,
  };
}

function parseStepOutput(step) {
  if (!step?.output) {
    return undefined;
  }
  if (typeof step.output === "object") {
    return step.output;
  }
  try {
    return JSON.parse(step.output);
  } catch {
    return undefined;
  }
}

function fetchFullStepOutput({ evaluationId, workflowName, stepName }) {
  const raw = cfRaw([
    "workflows",
    "instances",
    "step",
    "get",
    evaluationId,
    "--workflow-name",
    workflowName,
    "--name",
    stepName,
    "--type",
    "step",
    "--text",
  ]);
  const payload = JSON.parse(raw);
  const result = payload.result ?? payload;
  if (typeof result.output === "object" && result.output !== null) {
    return result.output;
  }
  if (typeof result.output === "string") {
    try {
      return JSON.parse(result.output);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function analyzeExecution(rows, parallelism = 2) {
  const firstStartMs = Math.min(...rows.map((row) => row.startMs));
  const lastEndMs = Math.max(...rows.map((row) => row.endMs));
  const spanSeconds = round((lastEndMs - firstStartMs) / 1000);
  const workSeconds = round(rows.reduce((sum, row) => sum + row.durationSeconds, 0));
  const capacitySeconds = round(spanSeconds * parallelism);
  const events = rows
    .flatMap((row) => [
      { timeMs: row.startMs, delta: 1 },
      { timeMs: row.endMs, delta: -1 },
    ])
    .sort((left, right) => left.timeMs - right.timeMs || left.delta - right.delta);
  let active = 0;
  let maxObservedParallelism = 0;
  let fullyBusyMs = 0;
  let previousTimeMs;
  for (const event of events) {
    if (previousTimeMs !== undefined && active === parallelism) {
      fullyBusyMs += event.timeMs - previousTimeMs;
    }
    active += event.delta;
    maxObservedParallelism = Math.max(maxObservedParallelism, active);
    previousTimeMs = event.timeMs;
  }
  const durations = rows.map((row) => row.durationSeconds).sort((left, right) => left - right);
  return {
    chunks: rows.length,
    successfulChunks: rows.filter((row) => row.success).length,
    firstStart: new Date(firstStartMs).toISOString(),
    lastEnd: new Date(lastEndMs).toISOString(),
    spanSeconds,
    workSeconds,
    parallelism,
    capacitySeconds,
    slotUtilization: capacitySeconds > 0 ? round(workSeconds / capacitySeconds, 6) : undefined,
    fullyBusySeconds: round(fullyBusyMs / 1000),
    fullyBusyShareOfSpan: spanSeconds > 0 ? round(fullyBusyMs / 1000 / spanSeconds, 6) : undefined,
    maxObservedParallelism,
    durations: {
      minSeconds: durations[0],
      p50Seconds: percentile(durations, 0.5),
      meanSeconds: round(workSeconds / rows.length),
      p95Seconds: percentile(durations, 0.95),
      maxSeconds: durations[durations.length - 1],
    },
    totals: {
      findings: rows.reduce((sum, row) => sum + (row.findings ?? 0), 0),
      cacheHits: rows.reduce((sum, row) => sum + (row.cacheHits ?? 0), 0),
      cacheMisses: rows.reduce((sum, row) => sum + (row.cacheMisses ?? 0), 0),
      attempts: rows.reduce((sum, row) => sum + (row.attempts ?? 0), 0),
    },
  };
}

function analyzeScheduling(outputScheduling, rows, execution, inputModel, workflowStatus) {
  const recomputedScheduling = inputModel?.chunkStats
    ? recomputeSchedulingMetadata(inputModel.chunkStats, 2)
    : undefined;
  const scheduling =
    outputScheduling ??
    (workflowStatus === "complete" || workflowStatus === "succeeded"
      ? recomputedScheduling
      : undefined);
  if (!scheduling) {
    return {
      status: "missing",
      valid: false,
      failures: ["workflow output does not contain scheduling metadata"],
    };
  }
  const failures = [];
  const lanes = Array.isArray(scheduling.lanes) ? scheduling.lanes : [];
  if (outputScheduling && recomputedScheduling) {
    const actualAssignment = canonicalSchedulingAssignment(outputScheduling);
    const expectedAssignment = canonicalSchedulingAssignment(recomputedScheduling);
    if (actualAssignment !== expectedAssignment) {
      failures.push(
        "workflow scheduling metadata does not match independently recomputed greedy-char-lpt-v1 assignment",
      );
    }
  }
  const assigned = new Map();
  for (const lane of lanes) {
    for (const [position, chunkIndex] of (lane.chunkIndexes ?? []).entries()) {
      if (assigned.has(chunkIndex)) {
        failures.push(`chunk ${chunkIndex} is assigned more than once`);
      }
      assigned.set(chunkIndex, { laneIndex: lane.laneIndex, position });
    }
  }
  const rowIndexes = new Set(rows.map((row) => row.chunkIndex));
  for (const index of rowIndexes) {
    if (!assigned.has(index)) {
      failures.push(`chunk ${index} is missing from scheduling metadata`);
    }
  }
  for (const index of assigned.keys()) {
    if (!rowIndexes.has(index)) {
      failures.push(`scheduled chunk ${index} has no workflow step`);
    }
  }

  const laneRows = lanes.map((lane) => {
    const laneSteps = (lane.chunkIndexes ?? [])
      .map((chunkIndex) => rows.find((row) => row.chunkIndex === chunkIndex))
      .filter(Boolean);
    let overlapCount = 0;
    let orderViolationCount = 0;
    for (let index = 1; index < laneSteps.length; index += 1) {
      if (laneSteps[index].startMs < laneSteps[index - 1].endMs) {
        overlapCount += 1;
      }
      if (laneSteps[index].startMs < laneSteps[index - 1].startMs) {
        orderViolationCount += 1;
      }
    }
    return {
      laneIndex: lane.laneIndex,
      estimatedChars: lane.estimatedChars,
      segmentCount: lane.segmentCount,
      chunks: lane.chunkIndexes?.length ?? 0,
      chunkIndexes: lane.chunkIndexes ?? [],
      firstChunkIndexes: (lane.chunkIndexes ?? []).slice(0, 8),
      workSeconds: round(laneSteps.reduce((sum, row) => sum + row.durationSeconds, 0)),
      firstStart: laneSteps[0]?.start,
      lastEnd: laneSteps[laneSteps.length - 1]?.end,
      overlapCount,
      orderViolationCount,
    };
  });
  for (const lane of laneRows) {
    if (lane.overlapCount !== 0) {
      failures.push(`lane ${lane.laneIndex} has overlapping chunk steps`);
    }
  }
  if (execution.maxObservedParallelism > lanes.length) {
    failures.push(
      `observed parallelism ${execution.maxObservedParallelism} exceeds scheduling lanes ${lanes.length}`,
    );
  }
  return {
    status: outputScheduling ? "present" : "recomputed",
    metadataDirectlyAvailable: Boolean(outputScheduling),
    metadataSource: outputScheduling
      ? "workflow-output"
      : "independently recomputed from exact chunk metadata because workflow output scheduling was unavailable",
    valid: failures.length === 0,
    failures,
    algorithm: scheduling.algorithm,
    parallelism: scheduling.parallelism,
    lanes: laneRows,
    note: outputScheduling
      ? undefined
      : "Cloudflare Workflow instance output may omit or truncate large final output in the control-plane API. Recomputed metadata validates deterministic lane ordering from exact input chunk counts; it is not evidence that the final output field itself was retrievable.",
  };
}

function recomputeSchedulingMetadata(chunkStats, parallelism) {
  const ordered = chunkStats
    .map((chunk) => ({
      index: chunk.chunkIndex,
      charCount: chunk.charCount,
      segmentCount: chunk.segmentCount,
    }))
    .sort(
      (left, right) =>
        right.charCount - left.charCount ||
        right.segmentCount - left.segmentCount ||
        left.index - right.index,
    );
  const laneCount = Math.min(parallelism, ordered.length);
  const lanes = Array.from({ length: laneCount }, (_, laneIndex) => ({
    laneIndex,
    estimatedChars: 0,
    segmentCount: 0,
    chunkIndexes: [],
  }));
  for (const chunk of ordered) {
    let selected = lanes[0];
    for (const lane of lanes.slice(1)) {
      if (lane.estimatedChars < selected.estimatedChars) {
        selected = lane;
      }
    }
    selected.chunkIndexes.push(chunk.index);
    selected.estimatedChars += chunk.charCount;
    selected.segmentCount += chunk.segmentCount;
  }
  return {
    algorithm: "greedy-char-lpt-v1",
    parallelism,
    lanes,
  };
}

function canonicalSchedulingAssignment(scheduling) {
  return JSON.stringify(
    (scheduling.lanes ?? []).map((lane) => [
      lane.laneIndex,
      lane.estimatedChars,
      lane.segmentCount,
      lane.chunkIndexes ?? [],
    ]),
  );
}

function analyzeContainerInstances(applicationId, execution) {
  const controlPlaneApplicationId = applicationId.replaceAll("-", "");
  const data = JSON.parse(
    cfRaw([
      "containers",
      "applications",
      "instances",
      "list",
      "--application-id",
      controlPlaneApplicationId,
    ]),
  );
  const rows = (Array.isArray(data) ? data : []).map((instance) => ({
    id: instance.id,
    name: instance.name,
    startedAt: instance.started_at,
    state: instance.status?.state,
    stateUpdatedAt: instance.status?.updated_at,
    location: instance.location?.name,
    configuration: instance.configuration,
  }));
  const firstChunkStartMs = Date.parse(execution.firstStart);
  const lastChunkEndMs = Date.parse(execution.lastEnd);
  const evaluationWindowMs = 10 * 60 * 1000;
  const overlappingRows = rows.filter((row) => {
    const startedMs = Date.parse(row.startedAt ?? "");
    if (!Number.isFinite(startedMs) || !Number.isFinite(lastChunkEndMs)) {
      return false;
    }
    const endedMs =
      row.state === "stopped" ? Date.parse(row.stateUpdatedAt ?? "") : Number.POSITIVE_INFINITY;
    return (
      startedMs <= lastChunkEndMs + evaluationWindowMs &&
      (!Number.isFinite(endedMs) || endedMs >= firstChunkStartMs - evaluationWindowMs)
    );
  });
  const measuredInstances = overlappingRows.length > 0 ? overlappingRows : rows;
  const latestMeasuredInstance = [...measuredInstances].sort((left, right) =>
    (left.startedAt ?? "").localeCompare(right.startedAt ?? ""),
  )[measuredInstances.length - 1];
  const lastStoppedAt =
    latestMeasuredInstance?.state === "stopped" ? latestMeasuredInstance.stateUpdatedAt : undefined;
  const startedAtValues = measuredInstances
    .map((row) => row.startedAt)
    .filter(Boolean)
    .sort();
  return {
    applicationId,
    capturedAt: new Date().toISOString(),
    instanceCount: rows.length,
    measuredInstanceCount: measuredInstances.length,
    activeCount: measuredInstances.filter(
      (row) => row.state !== "stopped" && row.state !== "failed",
    ).length,
    stoppedCount: measuredInstances.filter((row) => row.state === "stopped").length,
    failedCount: measuredInstances.filter((row) => row.state === "failed").length,
    firstStartedAt: startedAtValues[0],
    lastStoppedAt,
    scaleDownState: latestMeasuredInstance?.state,
    approximateScaleDownSecondsAfterLastChunkStep:
      lastStoppedAt && Number.isFinite(lastChunkEndMs)
        ? round((Date.parse(lastStoppedAt) - lastChunkEndMs) / 1000)
        : undefined,
    note: "Instance stateUpdatedAt is the control-plane lifecycle timestamp. For a stopped instance overlapping the chunk execution window it is used as the approximate scale-to-zero time; this is not minute-granular billing telemetry.",
    instances: rows,
    measuredInstances,
  };
}

function analyzeArtifactLifecycle({
  bucketName,
  evaluationId,
  cachePrefix,
  managedInputArtifactId,
  evidenceRef,
  d1DatabaseId,
}) {
  const list = (prefix) => {
    const allRows = [];
    let startAfter;
    for (let page = 0; page < 100; page += 1) {
      const args = [
        "r2",
        "objects",
        "list",
        "--bucket-name",
        bucketName,
        "--prefix",
        prefix,
        "--per-page",
        "1000",
      ];
      if (startAfter) {
        args.push("--start-after", startAfter);
      }
      const data = JSON.parse(cfRaw(args));
      const rows = Array.isArray(data) ? data : (data.objects ?? data.result ?? []);
      allRows.push(...rows);
      if (rows.length < 1000) {
        break;
      }
      startAfter = rows[rows.length - 1]?.key;
      if (!startAfter) {
        throw new Error(`R2 list page for ${prefix} contains 1000 rows but no final key`);
      }
    }
    return allRows.map((object) => ({
      key: object.key,
      size: object.size,
      uploaded: object.uploaded ?? object.last_modified,
      etag: object.etag,
      sha256: object.custom_metadata?.sha256,
      schema: object.custom_metadata?.schema,
    }));
  };
  const inputObjects = list(`input/evaluations/${evaluationId}/`);
  const chunkResultObjects = list(`results/evaluations/${evaluationId}/chunks/`);
  const managedArtifactKey = managedInputArtifactId
    ? `input/artifacts/${managedInputArtifactId}.encrypted.json`
    : undefined;
  const managedArtifactObjects = managedArtifactKey ? list(managedArtifactKey) : [];
  const managedArtifactRow = managedInputArtifactId
    ? readInputArtifactRow(d1DatabaseId, managedInputArtifactId)
    : undefined;
  const finalEvidenceKey = `results/evaluations/${evaluationId}.json`;
  const finalEvidenceObjects = list(finalEvidenceKey).filter(
    (object) => object.key === finalEvidenceKey,
  );
  const cacheObjects = cachePrefix ? list(cachePrefix) : [];
  const summarize = (objects) => ({
    objectCount: objects.length,
    bytes: objects.reduce((sum, object) => sum + (object.size ?? 0), 0),
    keysSha256: `sha256:${sha256Hex(JSON.stringify(objects.map((object) => object.key).sort()))}`,
    keyNames: "omitted",
  });
  return {
    bucketName,
    capturedAt: new Date().toISOString(),
    ephemeralInputObjects: summarize(inputObjects),
    ephemeralChunkResultObjects: summarize(chunkResultObjects),
    managedInputArtifact: managedInputArtifactId
      ? {
          artifactId: managedInputArtifactId,
          key: managedArtifactKey,
          remainingObjects: summarize(managedArtifactObjects),
          d1Row: managedArtifactRow,
          lifecycleValid:
            managedArtifactObjects.length === 0 &&
            managedArtifactRow?.status === "consumed" &&
            managedArtifactRow?.consumed_evaluation_id === evaluationId &&
            typeof managedArtifactRow?.deleted_at === "string",
        }
      : undefined,
    finalEvidence: {
      key: finalEvidenceKey,
      exists: finalEvidenceObjects.length === 1,
      objectCount: finalEvidenceObjects.length,
      bytes: finalEvidenceObjects[0]?.size,
      uploaded: finalEvidenceObjects[0]?.uploaded,
      sha256: finalEvidenceObjects[0]?.sha256,
      schema: finalEvidenceObjects[0]?.schema,
      evidenceRefMatches:
        evidenceRef && finalEvidenceObjects[0]?.sha256
          ? evidenceRef === `sha256:${finalEvidenceObjects[0].sha256}`
          : undefined,
      schemaValid: finalEvidenceObjects[0]?.schema
        ? finalEvidenceObjects[0].schema === "language-tools/evaluation-evidence@1"
        : undefined,
    },
    cacheArtifacts: cachePrefix
      ? {
          prefix: cachePrefix,
          ...summarize(cacheObjects),
          classes: {
            segments: summarize(cacheObjects.filter((object) => object.key.includes("/segments/"))),
            chunkPacks: summarize(cacheObjects.filter((object) => object.key.includes("/chunks/"))),
            other: summarize(
              cacheObjects.filter(
                (object) => !object.key.includes("/segments/") && !object.key.includes("/chunks/"),
              ),
            ),
          },
        }
      : undefined,
    interpretation:
      inputObjects.length === 0 &&
      chunkResultObjects.length === 0 &&
      managedArtifactObjects.length === 0
        ? "ephemeral evaluation input, managed input-artifact, and chunk-result objects are absent after workflow completion"
        : "ephemeral evaluation objects remain; inspect retention/failure lifecycle before treating cleanup as proven",
  };
}

function readInputArtifactRow(databaseId, artifactId) {
  if (!/^inb_[0-9a-f-]{36}$/.test(artifactId)) {
    throw new Error(`unexpected managed input artifact id shape: ${artifactId}`);
  }
  const batch = [
    {
      sql: `SELECT artifact_id,status,consumed_evaluation_id,deleted_at,expires_at,bundle_digest FROM evaluation_input_artifacts WHERE artifact_id = '${artifactId}'`,
    },
  ];
  const data = JSON.parse(cfRaw(["d1", "query", databaseId, "--batch", JSON.stringify(batch)]));
  return (Array.isArray(data) ? data[0]?.results : undefined)?.[0];
}

function analyzeInputModel(path, rows = []) {
  const bytes = readFileSync(path);
  const request = JSON.parse(bytes.toString("utf8"));
  const bundle = request.inputBundle;
  if (!bundle) {
    throw new Error("--input must contain an evaluation create request with inputBundle");
  }
  const flat = [];
  for (const document of bundle.corpus.documents) {
    for (const segment of document.segments) {
      flat.push({ document, segment });
    }
  }
  const chunks = [];
  let current = [];
  let currentChars = 0;
  const flush = () => {
    if (current.length > 0) {
      chunks.push(current);
      current = [];
      currentChars = 0;
    }
  };
  for (const item of flat) {
    if (
      current.length > 0 &&
      (current.length >= CHUNK_MAX_SEGMENTS ||
        currentChars + item.segment.text.length > CHUNK_MAX_CHARS)
    ) {
      flush();
    }
    current.push(item);
    currentChars += item.segment.text.length;
  }
  flush();

  const firstByKey = new Map();
  const chunksByKey = new Map();
  const occurrencesByKey = new Map();
  const distinctLookupsByChunk = [];
  let analyzedSegments = 0;
  let analyzedChars = 0;
  chunks.forEach((chunk, chunkIndex) => {
    const keysInChunk = new Set();
    for (const { document, segment } of chunk) {
      const lang = segment.lang ?? document.lang;
      if (!ANALYZED_LANGUAGES.has(lang)) {
        continue;
      }
      analyzedSegments += 1;
      analyzedChars += segment.text.length;
      const key = JSON.stringify([lang, segment.kind ?? null, segment.text]);
      keysInChunk.add(key);
      if (!firstByKey.has(key)) {
        firstByKey.set(key, { chunkIndex, chars: segment.text.length });
      }
      if (!chunksByKey.has(key)) {
        chunksByKey.set(key, new Set());
      }
      chunksByKey.get(key).add(chunkIndex);
      occurrencesByKey.set(key, (occurrencesByKey.get(key) ?? 0) + 1);
    }
    distinctLookupsByChunk.push(keysInChunk.size);
  });

  const firstUniqueByChunk = chunks.map(() => ({ keys: 0, chars: 0 }));
  for (const first of firstByKey.values()) {
    firstUniqueByChunk[first.chunkIndex].keys += 1;
    firstUniqueByChunk[first.chunkIndex].chars += first.chars;
  }

  let samePairExtraKeys = 0;
  let samePairExtraChars = 0;
  for (const [key, first] of firstByKey) {
    const pair = Math.floor(first.chunkIndex / 2);
    if (
      [...chunksByKey.get(key)].some(
        (chunkIndex) => chunkIndex !== first.chunkIndex && Math.floor(chunkIndex / 2) === pair,
      )
    ) {
      samePairExtraKeys += 1;
      samePairExtraChars += first.chars;
    }
  }
  const intervalByChunk = new Map(rows.map((row) => [row.chunkIndex, row]));
  const overlaps = (leftIndex, rightIndex) => {
    const left = intervalByChunk.get(leftIndex);
    const right = intervalByChunk.get(rightIndex);
    if (!left || !right) {
      return false;
    }
    return left.startMs < right.endMs && right.startMs < left.endMs;
  };
  const overlapStats = (firstSelector) => {
    let extraKeys = 0;
    let extraChars = 0;
    for (const [key, chunkSet] of chunksByKey) {
      const chunkIndexes = [...chunkSet];
      if (chunkIndexes.length < 2) {
        continue;
      }
      const first = firstSelector(chunkIndexes);
      if (chunkIndexes.some((chunkIndex) => chunkIndex !== first && overlaps(first, chunkIndex))) {
        extraKeys += 1;
        extraChars += firstByKey.get(key)?.chars ?? 0;
      }
    }
    return {
      extraKeys,
      extraChars,
      expectedColdCacheMisses: firstByKey.size + extraKeys,
    };
  };
  const inputOrderFirstOverlap = overlapStats((chunkIndexes) => Math.min(...chunkIndexes));
  const executionOrderFirstOverlap = overlapStats(
    (chunkIndexes) =>
      [...chunkIndexes].sort((left, right) => {
        const leftStart = intervalByChunk.get(left)?.startMs ?? Number.POSITIVE_INFINITY;
        const rightStart = intervalByChunk.get(right)?.startMs ?? Number.POSITIVE_INFINITY;
        return leftStart - rightStart || left - right;
      })[0],
  );
  const actualCacheMisses = rows.reduce((sum, row) => sum + (row.cacheMisses ?? 0), 0);

  return {
    inputSha256: `sha256:${sha256Hex(bytes)}`,
    tenantNamespace: bundle.tenantNamespace,
    chunks: chunks.length,
    documents: bundle.corpus.documents.length,
    segments: flat.length,
    analyzedSegments,
    analyzedChars,
    firstUniqueKeys: firstByKey.size,
    firstUniqueChars: [...firstByKey.values()].reduce((sum, entry) => sum + entry.chars, 0),
    samePairExtraKeys,
    samePairExtraChars,
    expectedPairBarrierColdCacheMisses: firstByKey.size + samePairExtraKeys,
    distinctAnalyzedKeyChunkLookups: distinctLookupsByChunk.reduce((sum, count) => sum + count, 0),
    repeatedKeyCount: [...occurrencesByKey.values()].filter((count) => count > 1).length,
    multiChunkKeyCount: [...chunksByKey.values()].filter((entries) => entries.size > 1).length,
    concurrentOverlapModel: {
      inputOrderFirst: inputOrderFirstOverlap,
      executionOrderFirst: executionOrderFirstOverlap,
      actualCacheMisses,
      actualMissOverhead: actualCacheMisses - firstByKey.size,
      executionExpectedMinusActual:
        executionOrderFirstOverlap.expectedColdCacheMisses - actualCacheMisses,
      note: "Boolean chunk-overlap cache-race model. It uses exact key membership and measured chunk intervals but not intra-chunk key timing, so it is explanatory evidence rather than a correctness contract.",
    },
    chunkStatsNote:
      "per-chunk first-use counts are input-order diagnostics; after lane reordering only the aggregate firstUniqueKeys count is an execution-independent cold-cache lower bound",
    chunkStats: distinctLookupsByChunk.map((distinctKeys, chunkIndex) => ({
      chunkIndex,
      segmentCount: chunks[chunkIndex].length,
      charCount: chunks[chunkIndex].reduce((sum, item) => sum + item.segment.text.length, 0),
      distinctKeys,
      firstUniqueKeys: firstUniqueByChunk[chunkIndex].keys,
      firstUniqueChars: firstUniqueByChunk[chunkIndex].chars,
    })),
  };
}

function analyzeBaseline(path, execution, inputModel, scheduling, rows) {
  if (!existsSync(path)) {
    throw new Error(`baseline analysis does not exist: ${path}`);
  }
  const bytes = readFileSync(path);
  const baseline = JSON.parse(bytes.toString("utf8"));
  const baselineRows = Array.isArray(baseline.rows)
    ? baseline.rows
        .filter(
          (row) =>
            Number.isFinite(Date.parse(row.start)) &&
            Number.isFinite(Date.parse(row.end)) &&
            typeof row.durationSeconds === "number",
        )
        .map((row) => ({
          ...row,
          startMs: Date.parse(row.start),
          endMs: Date.parse(row.end),
          success: row.success ?? true,
        }))
    : [];
  const measuredExecution = baselineRows.length > 0 ? analyzeExecution(baselineRows, 2) : undefined;
  const baselineExecution =
    measuredExecution ??
    (baseline.pairBarrier
      ? {
          spanSeconds: baseline.pairBarrier.waveSeconds,
          workSeconds: baseline.pairBarrier.workSeconds,
          idleSeconds: baseline.pairBarrier.idleSeconds,
          slotUtilization: baseline.pairBarrier.slotUtilization,
        }
      : baseline.execution);
  if (!baselineExecution) {
    throw new Error("baseline analysis has neither rows, pairBarrier, nor execution data");
  }
  const baselineMisses = baseline.totals?.cacheMisses ?? baseline.execution?.totals?.cacheMisses;
  const baselineDurationByChunk = new Map(
    baselineRows
      .map((row) => [row.chunkIndex, row.durationSeconds])
      .filter(([index]) => index !== undefined),
  );
  const predictedLanes = scheduling?.lanes?.map((lane) => {
    const laneChunkIndexes = lane.chunkIndexes ?? lane.firstChunkIndexes ?? [];
    const durations = laneChunkIndexes
      .map((chunkIndex) => baselineDurationByChunk.get(chunkIndex))
      .filter((duration) => typeof duration === "number");
    return {
      laneIndex: lane.laneIndex,
      chunks: durations.length,
      missingBaselineDurations: laneChunkIndexes.length - durations.length,
      baselineWorkSeconds: round(durations.reduce((sum, duration) => sum + duration, 0)),
    };
  });
  const predictedMakespanSeconds = predictedLanes?.length
    ? Math.max(...predictedLanes.map((lane) => lane.baselineWorkSeconds))
    : undefined;
  const predictedWorkSeconds = predictedLanes?.length
    ? predictedLanes.reduce((sum, lane) => sum + lane.baselineWorkSeconds, 0)
    : undefined;
  const predictedLaneExecution = predictedLanes?.length
    ? {
        lanes: predictedLanes,
        makespanSeconds: round(predictedMakespanSeconds),
        slotUtilization:
          predictedMakespanSeconds > 0
            ? round(predictedWorkSeconds / (predictedMakespanSeconds * 2), 6)
            : undefined,
        note: "Static replay of fixed-wave baseline chunk durations across the new deterministic LPT lane assignment; this is a prediction input, not measured proof.",
      }
    : undefined;
  const staticAlgorithmComparison = compareStaticSchedulingAlgorithms({
    chunkStats: inputModel?.chunkStats,
    baselineDurationByChunk,
    baselineSpanSeconds: baselineExecution.spanSeconds,
    actualLanes: scheduling?.lanes,
    actualLanesDirectlyAvailable: scheduling?.metadataDirectlyAvailable,
  });
  const durationComparisons = rows
    .map((row) => {
      const baselineDurationSeconds = baselineDurationByChunk.get(row.chunkIndex);
      return typeof baselineDurationSeconds === "number" && baselineDurationSeconds > 0
        ? {
            chunkIndex: row.chunkIndex,
            baselineDurationSeconds,
            durationSeconds: row.durationSeconds,
            ratio: row.durationSeconds / baselineDurationSeconds,
          }
        : undefined;
    })
    .filter(Boolean)
    .sort((left, right) => left.ratio - right.ratio);
  const durationComparison =
    durationComparisons.length > 0
      ? {
          matchedChunks: durationComparisons.length,
          baselineWorkSeconds: round(
            durationComparisons.reduce((sum, row) => sum + row.baselineDurationSeconds, 0),
          ),
          measuredWorkSeconds: round(
            durationComparisons.reduce((sum, row) => sum + row.durationSeconds, 0),
          ),
          workWeightedMeanRatio:
            durationComparisons.reduce((sum, row) => sum + row.durationSeconds, 0) /
            durationComparisons.reduce((sum, row) => sum + row.baselineDurationSeconds, 0),
          unweightedRatio: {
            min: durationComparisons[0].ratio,
            p50: percentile(
              durationComparisons.map((row) => row.ratio),
              0.5,
            ),
            p95: percentile(
              durationComparisons.map((row) => row.ratio),
              0.95,
            ),
            max: durationComparisons[durationComparisons.length - 1].ratio,
          },
          note: "Per-index duration ratios compare identical deterministic chunks across two separate cold runs. They include ordering-dependent JVM/backend warm-up, cache-race, CPU contention, and queueing effects. Aggregate workSeconds is occupied lane wall-time, not consumed CPU time; it can differ across ordering because those wall-time effects differ. Container billing CPU telemetry is the authoritative CPU-work comparison.",
        }
      : undefined;
  return {
    inputSha256: `sha256:${sha256Hex(bytes)}`,
    evaluationId: baseline.target?.evaluationId,
    workflowStart: baseline.workflowStart ?? baseline.workflow?.start,
    workflowEnd: baseline.workflowEnd ?? baseline.workflow?.end,
    execution: baselineExecution,
    measuredExecution,
    pairBarrier: baseline.pairBarrier,
    predictedLaneExecution,
    staticAlgorithmComparison,
    durationComparison,
    totals: baseline.totals,
    comparison: {
      spanSecondsDelta: round(execution.spanSeconds - baselineExecution.spanSeconds),
      spanSecondsReductionRatio:
        baselineExecution.spanSeconds > 0
          ? round(1 - execution.spanSeconds / baselineExecution.spanSeconds, 6)
          : undefined,
      slotUtilizationDelta: round(execution.slotUtilization - baselineExecution.slotUtilization, 6),
      workSecondsDelta:
        typeof execution.workSeconds === "number" &&
        typeof baselineExecution.workSeconds === "number"
          ? round(execution.workSeconds - baselineExecution.workSeconds)
          : undefined,
      workSecondsReductionRatio:
        typeof execution.workSeconds === "number" &&
        typeof baselineExecution.workSeconds === "number" &&
        baselineExecution.workSeconds > 0
          ? round(1 - execution.workSeconds / baselineExecution.workSeconds, 6)
          : undefined,
      cacheMissesDelta:
        typeof baselineMisses === "number"
          ? execution.totals.cacheMisses - baselineMisses
          : undefined,
      idealFirstUniqueKeys: inputModel?.firstUniqueKeys,
      currentMissOverhead:
        inputModel?.firstUniqueKeys === undefined
          ? undefined
          : execution.totals.cacheMisses - inputModel.firstUniqueKeys,
    },
  };
}

function compareStaticSchedulingAlgorithms({
  chunkStats,
  baselineDurationByChunk,
  baselineSpanSeconds,
  actualLanes,
  actualLanesDirectlyAvailable,
}) {
  if (!Array.isArray(chunkStats) || chunkStats.length === 0) {
    return undefined;
  }
  const chunks = chunkStats
    .map((chunk) => ({
      index: chunk.chunkIndex,
      segmentCount: chunk.segmentCount,
      charCount: chunk.charCount,
      baselineDurationSeconds: baselineDurationByChunk.get(chunk.chunkIndex),
    }))
    .sort((left, right) => left.index - right.index);
  if (
    chunks.some(
      (chunk) =>
        typeof chunk.baselineDurationSeconds !== "number" ||
        typeof chunk.charCount !== "number" ||
        typeof chunk.segmentCount !== "number",
    )
  ) {
    return undefined;
  }

  const simulate = (lanes) => {
    const laneWorkSeconds = lanes.map((lane) =>
      round(lane.reduce((sum, chunkIndex) => sum + baselineDurationByChunk.get(chunkIndex), 0)),
    );
    const makespanSeconds = Math.max(...laneWorkSeconds);
    const workSeconds = laneWorkSeconds.reduce((sum, work) => sum + work, 0);
    return {
      lanes: lanes.map((chunkIndexes, laneIndex) => ({
        laneIndex,
        chunks: chunkIndexes.length,
        firstChunkIndexes: chunkIndexes.slice(0, 8),
        baselineWorkSeconds: laneWorkSeconds[laneIndex],
      })),
      makespanSeconds: round(makespanSeconds),
      slotUtilization: round(workSeconds / (makespanSeconds * 2), 6),
      spanReductionRatio:
        baselineSpanSeconds > 0 ? round(1 - makespanSeconds / baselineSpanSeconds, 6) : undefined,
    };
  };
  const greedyLanes = (orderedChunks, cost) => {
    const lanes = [[], []];
    const loads = [0, 0];
    for (const chunk of orderedChunks) {
      const laneIndex = loads[1] < loads[0] ? 1 : 0;
      lanes[laneIndex].push(chunk.index);
      loads[laneIndex] += cost(chunk);
    }
    return lanes;
  };

  const roundRobin = [[], []];
  for (const chunk of chunks) {
    roundRobin[chunk.index % 2].push(chunk.index);
  }
  const inputOrderGreedyChars = greedyLanes(chunks, (chunk) => chunk.charCount);
  const greedyCharLpt = greedyLanes(
    [...chunks].sort(
      (left, right) =>
        right.charCount - left.charCount ||
        right.segmentCount - left.segmentCount ||
        left.index - right.index,
    ),
    (chunk) => chunk.charCount,
  );
  const oracleDurationLpt = greedyLanes(
    [...chunks].sort(
      (left, right) =>
        right.baselineDurationSeconds - left.baselineDurationSeconds || left.index - right.index,
    ),
    (chunk) => chunk.baselineDurationSeconds,
  );
  const variants = {
    roundRobinInputOrder: simulate(roundRobin),
    inputOrderGreedyChars: simulate(inputOrderGreedyChars),
    greedyCharLpt: simulate(greedyCharLpt),
    oracleDurationLpt: simulate(oracleDurationLpt),
  };
  return {
    variants,
    currentAssignmentMatchesGreedyCharLpt: actualLanesDirectlyAvailable
      ? laneAssignmentsEqual(
          actualLanes?.map((lane) => lane.chunkIndexes ?? []),
          greedyCharLpt,
        )
      : undefined,
    currentAssignmentComparisonNote: actualLanesDirectlyAvailable
      ? undefined
      : "Direct scheduling metadata was unavailable, so the recomputed assignment is not used as circular evidence for this comparison.",
    note: "Static what-if replay uses archived fixed-wave chunk durations for every ordering. It excludes order-dependent cold-start/cache effects, so it explains algorithm choice but is not measured proof. oracleDurationLpt uses perfect duration information unavailable to the production scheduler and is a reference point, not an implementable algorithm.",
  };
}

function laneAssignmentsEqual(left, right) {
  return (
    Array.isArray(left) &&
    Array.isArray(right) &&
    left.length === right.length &&
    left.every(
      (lane, laneIndex) =>
        Array.isArray(lane) &&
        Array.isArray(right[laneIndex]) &&
        lane.length === right[laneIndex].length &&
        lane.every((chunkIndex, position) => chunkIndex === right[laneIndex][position]),
    )
  );
}

function publicWorkflowOutput(output) {
  if (!output) {
    return undefined;
  }
  return {
    status: output.status,
    evidenceRef: output.evidenceRef,
    chunks: output.chunks,
    cache: output.cache,
    scheduling: output.scheduling
      ? {
          algorithm: output.scheduling.algorithm,
          parallelism: output.scheduling.parallelism,
          lanes: output.scheduling.lanes?.map((lane) => ({
            laneIndex: lane.laneIndex,
            estimatedChars: lane.estimatedChars,
            segmentCount: lane.segmentCount,
            chunks: lane.chunkIndexes?.length ?? 0,
          })),
        }
      : undefined,
  };
}

function percentile(sorted, fraction) {
  if (sorted.length === 0) {
    return undefined;
  }
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1));
  return sorted[index];
}

function round(value, digits = 3) {
  return Number(value.toFixed(digits));
}

function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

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
