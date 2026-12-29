#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RESULT_RETENTION_MS = 365 * DAY_MS;
const DEFAULT_CACHE_RETENTION_MS = 365 * DAY_MS;
const WORKER_NAME = "language-tools-dev";
const BUCKET_NAME = "language-tools-dev-artifacts";
const D1_NAME = "language-tools-dev-evaluations";

const options = parseArgs(process.argv.slice(2));
if (!options.baseUrl || !options.output || !options.mode) {
  console.error(
    "Usage: node scripts/probe-retention-efficacy.mjs --mode local|remote --base-url <url> --output <summary.json> --input-retention-ms <ms> [--result-retention-ms <ms>] [--cache-retention-ms <ms>] [--skip-long-lived] [--token-env <path>] [--timeout-minutes <n>]",
  );
  process.exit(2);
}
if (!["local", "remote"].includes(options.mode)) {
  throw new Error("--mode must be local or remote");
}
const inputRetentionMs = requiredPositiveInteger(options.inputRetentionMs, "--input-retention-ms");
const resultRetentionMs = positiveIntegerOption(
  options.resultRetentionMs,
  DEFAULT_RESULT_RETENTION_MS,
  "--result-retention-ms",
);
const cacheRetentionMs = positiveIntegerOption(
  options.cacheRetentionMs,
  DEFAULT_CACHE_RETENTION_MS,
  "--cache-retention-ms",
);
const timeoutMinutes = positiveIntegerOption(options.timeoutMinutes, 45, "--timeout-minutes");
const skipLongLived = Boolean(options.skipLongLived);
if (options.mode === "remote" && !skipLongLived) {
  throw new Error(
    "remote mode requires --skip-long-lived so historical result/cache evidence is not endangered",
  );
}
if (options.mode === "local" && skipLongLived) {
  throw new Error(
    "--skip-long-lived is only meaningful for the existing remote isolated-dev store",
  );
}

const runId = randomUUID();
const runTag = runId.replaceAll("-", "");
const tenantNamespace = "language-tools-retention-probe";
const baseUrl = options.baseUrl.replace(/\/+$/, "");
const defaultTokenEnv = fileURLToPath(
  new URL("../artifacts/provisioning/dev-service-token.env", import.meta.url),
);
const credentials = readAccessCredentials(options.tokenEnv ?? defaultTokenEnv);
const headers = {
  "content-type": "application/json",
  "user-agent": "language-tools-retention-probe/0.1.0",
  ...(credentials
    ? {
        "CF-Access-Client-Id": credentials.clientId,
        "CF-Access-Client-Secret": credentials.clientSecret,
      }
    : {}),
};

const { evaluationInputArtifactCreateRequestSchema } = await import(
  new URL("../packages/language-tools/dist/index.js", import.meta.url)
);
const store = await createStoreClient();
const events = [];
const failures = [];
const seededAtMs = Date.now();
const seededAtIso = new Date(seededAtMs).toISOString();
const syntheticEvaluationId = `eval_rt_${runTag}`;
const syntheticArtifactId = `inb_rt_${runTag}`;
const keys = {
  inlineInput: `input/evaluations/${syntheticEvaluationId}/bundle.encrypted.json`,
  inlineChunkInput: `input/evaluations/${syntheticEvaluationId}/chunks/000000.input.encrypted.json`,
  chunkResult: `results/evaluations/${syntheticEvaluationId}/chunks/000000.encrypted.json`,
  result: `results/evaluations/${syntheticEvaluationId}.json`,
  cache: `cache/v1/tenants/retention-probe/units/${runTag}.json`,
};
const ephemeralFixtureKeys = [keys.inlineInput, keys.inlineChunkInput, keys.chunkResult];

let artifact;
let artifactKey;
let firstCleanup;
let secondCleanup;
let observabilityEvents = [];

try {
  record("preflight-start", { mode: options.mode });
  await assertEphemeralStoreIsQuiescent();
  const artifactRequest = evaluationInputArtifactCreateRequestSchema.parse({
    schema: "language-tools/evaluation-input-artifact-create@2",
    tenantNamespace,
    inputBundle: inputBundle(),
    client: { name: "language-tools-retention-probe", version: "0.1.0" },
    idempotencyKey: `retention-artifact-${runId}`,
  });
  const artifactResponse = await postJson("/v1/evaluation-input-artifacts", artifactRequest);
  if (artifactResponse.status !== 201) {
    throw new Error(
      `artifact upload returned HTTP ${artifactResponse.status}: ${JSON.stringify(artifactResponse.body).slice(0, 500)}`,
    );
  }
  artifact = artifactResponse.body;
  artifactKey = `input/artifacts/${artifact.artifactId}.encrypted.json`;
  const expiryDeltaMs = Date.parse(artifact.expiresAt) - Date.parse(artifact.createdAt);
  record("artifact-created", {
    artifactId: artifact.artifactId,
    createdAt: artifact.createdAt,
    expiresAt: artifact.expiresAt,
    expiryDeltaMs,
  });
  if (expiryDeltaMs !== inputRetentionMs) {
    throw new Error(
      `artifact expiry delta ${expiryDeltaMs}ms did not match expected accelerated retention ${inputRetentionMs}ms; refusing to seed broader fixtures against an unverified deployment`,
    );
  }

  await seedObjects();
  await seedExpiredMetadataRows();
  await verifySeededState();
  record("fixtures-seeded", {
    syntheticEvaluationId,
    syntheticArtifactId,
    keys: publicKeyFacts(),
  });

  firstCleanup = await runCleanupPhase({
    name: "input-expiry",
    waitMs: inputRetentionMs + (options.mode === "local" ? 5_000 : 0),
    objectsExpectedAbsent: [artifactKey, ...ephemeralFixtureKeys],
  });
  const firstState = await readFixtureState();
  const firstFailures = [];
  if (firstState.artifactRow?.status !== "deleted" || !firstState.artifactRow?.deleted_at) {
    firstFailures.push("input artifact metadata was not marked deleted after object deletion");
  }
  if (firstState.expiredEvaluationRows !== 0) {
    firstFailures.push("expired synthetic evaluation metadata row was not deleted");
  }
  if (firstState.expiredInputArtifactRows !== 0) {
    firstFailures.push("expired synthetic input-artifact metadata row was not deleted");
  }
  if (options.mode === "remote") {
    if (!firstState.artifactRow) {
      firstFailures.push(
        "fresh artifact audit row was deleted before the result-metadata retention window",
      );
    }
    if (firstState.resultObjectExists || firstState.cacheObjectExists) {
      firstFailures.push("remote mode unexpectedly seeded or deleted long-lived objects");
    }
  }
  failures.push(...firstFailures);
  firstCleanup.verification = {
    artifactRow: publicArtifactRow(firstState.artifactRow),
    expiredEvaluationRows: firstState.expiredEvaluationRows,
    expiredInputArtifactRows: firstState.expiredInputArtifactRows,
    failures: firstFailures,
  };
  record("input-expiry-verified", firstCleanup.verification);

  if (!skipLongLived) {
    secondCleanup = await runCleanupPhase({
      name: "long-lived-expiry",
      waitMs: resultRetentionMs + 5_000,
      objectsExpectedAbsent: [keys.result, keys.cache],
    });
    const secondState = await readFixtureState();
    const secondFailures = [];
    if (secondState.artifactRow) {
      secondFailures.push(
        "fresh artifact audit row was not deleted after the shortened result-metadata window",
      );
    }
    if (secondState.resultObjectExists || secondState.cacheObjectExists) {
      secondFailures.push("result/cache fixture objects were not deleted after expiry");
    }
    failures.push(...secondFailures);
    secondCleanup.verification = {
      artifactRowPresent: Boolean(secondState.artifactRow),
      resultObjectExists: secondState.resultObjectExists,
      cacheObjectExists: secondState.cacheObjectExists,
      failures: secondFailures,
    };
    record("long-lived-expiry-verified", secondCleanup.verification);
  }

  if (options.mode === "local") {
    observabilityEvents = await queryLocalObservabilityEvents();
    const inputEvent = observabilityEvents.find((candidate) =>
      cleanupSummaryAtLeast(candidate.summary, {
        inputArtifactsDeleted: 2,
        inputBundleArtifactsDeleted: 1,
        chunkResultArtifactsDeleted: 1,
        jobRowsDeleted: 1,
        inputArtifactRowsDeleted: 1,
      }),
    );
    if (!inputEvent) {
      failures.push(
        "no local scheduled trace log carried the expected input-expiry cleanup counters",
      );
    }
    if (!skipLongLived) {
      const longLivedEvent = observabilityEvents.find((candidate) =>
        cleanupSummaryAtLeast(candidate.summary, {
          resultArtifactsDeleted: 1,
          cacheArtifactsDeleted: 1,
        }),
      );
      if (!longLivedEvent) {
        failures.push(
          "no local scheduled trace log carried the expected result/cache cleanup counters",
        );
      }
    }
    record("local-observability-verified", {
      events: observabilityEvents.length,
      inputEvent: inputEvent ?? null,
    });
  }

  if (options.mode === "remote") {
    observabilityEvents = await waitForObservabilityEvents();
    const event = observabilityEvents.find((candidate) =>
      cleanupSummaryAtLeast(candidate.summary, {
        inputArtifactsDeleted: 2,
        inputBundleArtifactsDeleted: 1,
        chunkResultArtifactsDeleted: 1,
        jobRowsDeleted: 1,
        inputArtifactRowsDeleted: 1,
      }),
    );
    if (!event) {
      failures.push(
        "no remote scheduled observability event carried the expected cleanup counters",
      );
    }
    record("observability-verified", {
      events: observabilityEvents.length,
      matchingEvent: event ?? null,
    });
  }
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
}

const summary = {
  schema: "language-tools/retention-efficacy-probe@1",
  measuredAt: new Date().toISOString(),
  outcome: failures.length === 0 ? "pass" : "fail",
  mode: options.mode,
  target: {
    baseUrl,
    worker: WORKER_NAME,
    bucket: BUCKET_NAME,
    d1: D1_NAME,
    authConfigured: Boolean(credentials),
  },
  runId,
  tenantNamespace,
  retentionPolicyExpected: {
    inputArtifactMs: inputRetentionMs,
    resultArtifactMs: resultRetentionMs,
    cacheArtifactMs: cacheRetentionMs,
    longLivedObjectProofSkipped: skipLongLived,
  },
  seededAt: seededAtIso,
  artifact: artifact
    ? {
        artifactId: artifact.artifactId,
        createdAt: artifact.createdAt,
        expiresAt: artifact.expiresAt,
        counts: artifact.counts,
        inputBytes: artifact.inputBytes,
      }
    : undefined,
  fixtures: {
    syntheticEvaluationId,
    syntheticArtifactId,
    keys: publicKeyFacts(),
  },
  firstCleanup,
  secondCleanup,
  observabilityEvents,
  failures,
  events,
  privacyNote:
    "Fixture object bodies are synthetic opaque JSON markers, not corpus plaintext. The summary intentionally omits Access secrets, raw event payloads, account/user identifiers, and fixture object contents.",
};
mkdirSync(dirname(options.output), { recursive: true });
writeFileSync(options.output, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
chmodSync(options.output, 0o600);
console.log(
  JSON.stringify({ outcome: summary.outcome, output: options.output, failures }, null, 2),
);
if (failures.length > 0) {
  process.exit(3);
}

function inputBundle() {
  return {
    schema: "language-tools/input-bundle@2",
    bundleRevision: `retention-probe-${runId}`,
    tenantNamespace,
    createdAt: seededAtIso,
    corpus: {
      schema: "language-tools/retention-probe-corpus@1",
      documents: [
        {
          documentId: "doc-retention",
          unitRegistryRevision: "retention-probe-registry-2",
          lang: "de",
          units: [
            {
              unitId: "u1",
              text: "das ist ein retention test.",
              unitKind: "sentence",
              analysisProfile: "prose",
            },
          ],
        },
      ],
    },
    policy: {
      schema: "language-tools/editorial-policy@2",
      allowTerms: [],
      disabledRules: [],
      coverage: [{ lang: "de", rule: "require-verified" }],
    },
    baseline: {
      schema: "language-tools/evaluation-baseline@2",
      entries: [],
    },
    editorial: {
      revision: "retention-probe-editorial-1",
    },
  };
}

async function assertEphemeralStoreIsQuiescent() {
  const affected = [
    ...(await store.listObjects("input/evaluations/")),
    ...(await store.listObjects("input/artifacts/")),
    ...(await store.listObjects("results/evaluations/")).filter((key) => key.includes("/chunks/")),
  ].filter((key) => !key.includes(runTag));
  if (affected.length > 0) {
    throw new Error(
      `refusing accelerated input-retention probe because ephemeral input/chunk scopes are not empty: ${affected.length} pre-existing object(s)`,
    );
  }
  record("preflight-ephemeral-scopes-empty");
}

async function seedObjects() {
  const body = JSON.stringify({
    schema: "language-tools/retention-probe-fixture@1",
    runId,
    objectClass: "synthetic-opaque-retention-fixture",
  });
  for (const key of [keys.inlineInput, keys.inlineChunkInput, keys.chunkResult]) {
    await store.putObject(key, body);
  }
  if (!skipLongLived) {
    await store.putObject(keys.result, body);
    await store.putObject(keys.cache, body);
  }
  record("objects-seeded", { count: skipLongLived ? 3 : 5 });
}

async function seedExpiredMetadataRows() {
  const oldCompletedMs = seededAtMs - resultRetentionMs - 60_000;
  const oldCreatedMs = oldCompletedMs - 60_000;
  const oldCreatedIso = new Date(oldCreatedMs).toISOString();
  const oldStartedIso = new Date(oldCreatedMs + 1_000).toISOString();
  const oldCompletedIso = new Date(oldCompletedMs).toISOString();
  const digest = (value) => `sha256:${createHash("sha256").update(value).digest("hex")}`;
  await store.d1Batch([
    {
      sql: `INSERT INTO evaluations (
        evaluation_id, tenant_scope, tenant_namespace, status, created_at, started_at, completed_at,
        detail_level, input_digest, input_artifact_key, result_artifact_key, input_bytes,
        evaluated_unit_count, excluded_unit_count, document_count, workflow_instance_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: sqlParams([
        syntheticEvaluationId,
        `retention-probe\u001f${tenantNamespace}`,
        tenantNamespace,
        "succeeded",
        oldCreatedIso,
        oldStartedIso,
        oldCompletedIso,
        "minimal",
        digest(`${runId}:bundle`),
        keys.inlineInput,
        keys.result,
        0,
        0,
        0,
        0,
        `wf_rt_${runTag}`,
      ]),
    },
    {
      sql: `INSERT INTO evaluation_input_artifacts (
        artifact_id, tenant_scope, tenant_namespace, status, created_at, expires_at, deleted_at,
        bundle_digest, corpus_digest, policy_digest, baseline_digest, artifact_key,
        input_bytes, evaluated_unit_count, excluded_unit_count, document_count, char_count
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: sqlParams([
        syntheticArtifactId,
        `retention-probe\u001f${tenantNamespace}`,
        tenantNamespace,
        "deleted",
        oldCreatedIso,
        new Date(oldCreatedMs + inputRetentionMs).toISOString(),
        oldCompletedIso,
        digest(`${runId}:bundle`),
        digest(`${runId}:corpus`),
        digest(`${runId}:policy`),
        digest(`${runId}:baseline`),
        `input/artifacts/${syntheticArtifactId}.encrypted.json`,
        0,
        0,
        0,
        0,
        0,
      ]),
    },
  ]);
  record("expired-metadata-seeded", {
    syntheticEvaluationId,
    syntheticArtifactId,
    completedAt: oldCompletedIso,
  });
}

async function verifySeededState() {
  const required = [artifactKey, ...ephemeralFixtureKeys];
  if (!skipLongLived) {
    required.push(keys.result, keys.cache);
  }
  for (const key of required) {
    if (!(await store.objectExists(key))) {
      throw new Error(`seeded object is missing before cleanup: ${key}`);
    }
  }
  const state = await readFixtureState();
  if (state.artifactRow?.status !== "sealed") {
    throw new Error("fresh input artifact metadata was not seeded as sealed");
  }
  if (state.expiredEvaluationRows !== 1 || state.expiredInputArtifactRows !== 1) {
    throw new Error("expired synthetic metadata rows were not seeded");
  }
}

async function runCleanupPhase({ name, waitMs, objectsExpectedAbsent }) {
  const waitUntilMs = seededAtMs + waitMs;
  if (options.mode === "local") {
    const sleepMs = waitUntilMs - Date.now();
    if (sleepMs > 0) {
      record(`${name}-wait`, { sleepMs });
      await sleep(sleepMs);
    }
    const trigger = await store.triggerScheduled();
    record(`${name}-scheduled-dispatched`, trigger);
  }
  const deadline = Date.now() + timeoutMinutes * 60_000;
  let absent = await objectAbsence(objectsExpectedAbsent);
  while (!absent.allAbsent && Date.now() < deadline) {
    await sleep(options.mode === "local" ? 2_000 : 15_000);
    absent = await objectAbsence(objectsExpectedAbsent);
  }
  const result = {
    waitUntil: new Date(waitUntilMs).toISOString(),
    completedAt: new Date().toISOString(),
    objectsExpectedAbsent,
    missingAfterCleanup: absent.presentKeys,
    allAbsent: absent.allAbsent,
  };
  if (!absent.allAbsent) {
    failures.push(`${name} cleanup did not delete all expired fixture objects`);
  }
  record(`${name}-object-absence`, result);
  return result;
}

async function objectAbsence(keysToCheck) {
  const presentKeys = [];
  for (const key of keysToCheck) {
    if (await store.objectExists(key)) {
      presentKeys.push(key);
    }
  }
  return { allAbsent: presentKeys.length === 0, presentKeys };
}

async function readFixtureState() {
  const rows = await store.d1Batch([
    {
      sql: "SELECT artifact_id, status, created_at, expires_at, deleted_at FROM evaluation_input_artifacts WHERE artifact_id = ?",
      params: [artifact.artifactId],
    },
    {
      sql: "SELECT COUNT(*) AS count FROM evaluations WHERE evaluation_id = ?",
      params: [syntheticEvaluationId],
    },
    {
      sql: "SELECT COUNT(*) AS count FROM evaluation_input_artifacts WHERE artifact_id = ?",
      params: [syntheticArtifactId],
    },
  ]);
  return {
    artifactRow: rows[0]?.[0],
    expiredEvaluationRows: Number(rows[1]?.[0]?.count ?? 0),
    expiredInputArtifactRows: Number(rows[2]?.[0]?.count ?? 0),
    resultObjectExists: skipLongLived ? false : await store.objectExists(keys.result),
    cacheObjectExists: skipLongLived ? false : await store.objectExists(keys.cache),
  };
}

async function queryLocalObservabilityEvents() {
  const data = await explorerJson(
    `${baseUrl}/cdn-cgi/local/explorer/api/local/observability/query`,
    {
      method: "POST",
      body: JSON.stringify({
        sql: `SELECT ts_ms, message FROM logs
             WHERE ts_ms >= ? AND message LIKE '%Evaluation retention cleanup completed%'
             ORDER BY ts_ms ASC`,
        params: [String(seededAtMs - 1_000)],
      }),
    },
  );
  return (data.result?.rows ?? []).map(([timestamp, message]) => {
    let summary;
    try {
      const args = JSON.parse(message);
      summary = cleanupSummary(args[1] ?? {});
    } catch {
      summary = undefined;
    }
    return {
      timestampUnixMs: timestamp,
      timestampUtc: new Date(timestamp).toISOString(),
      message: "Evaluation retention cleanup completed",
      summary,
      eventType: "scheduled",
      source: "local-explorer-trace-store",
    };
  });
}

async function waitForObservabilityEvents() {
  const deadline = Date.now() + 3 * 60_000;
  let eventsFound = [];
  while (Date.now() < deadline) {
    eventsFound = await queryObservabilityEvents();
    if (
      eventsFound.some((candidate) =>
        cleanupSummaryAtLeast(candidate.summary, {
          inputArtifactsDeleted: 2,
          inputBundleArtifactsDeleted: 1,
          chunkResultArtifactsDeleted: 1,
          jobRowsDeleted: 1,
          inputArtifactRowsDeleted: 1,
        }),
      )
    ) {
      return eventsFound;
    }
    await sleep(10_000);
  }
  return eventsFound;
}

async function queryObservabilityEvents() {
  const now = Date.now();
  const body = {
    queryId: "ad-hoc-retention-efficacy",
    view: "events",
    limit: 20,
    timeframe: { from: seededAtMs - 10_000, to: now + 10_000 },
    parameters: {
      datasets: ["cloudflare-workers"],
      needle: { value: "Evaluation retention cleanup completed", matchCase: true },
      filters: [
        {
          key: "$metadata.service",
          operation: "eq",
          type: "string",
          value: WORKER_NAME,
        },
      ],
    },
  };
  const output = cfJson(["o11y", "telemetry", "query", "--body", JSON.stringify(body)]);
  const eventsOut = [];
  for (const event of output.events?.events ?? []) {
    const source = event.source ?? {};
    eventsOut.push({
      timestampUnixMs: event.timestamp,
      timestampUtc: new Date(event.timestamp).toISOString(),
      message: source.message,
      summary: cleanupSummary(source),
      eventType: event.$workers?.eventType,
      cron: event.$workers?.event?.cron,
      scriptVersion: event.$workers?.scriptVersion?.id,
      truncated: event.$workers?.truncated,
    });
  }
  return eventsOut;
}

function cleanupSummary(source) {
  return {
    staleJobsFailed: numberOrZero(source.staleJobsFailed),
    inputArtifactsDeleted: numberOrZero(source.inputArtifactsDeleted),
    inputBundleArtifactsDeleted: numberOrZero(source.inputBundleArtifactsDeleted),
    chunkResultArtifactsDeleted: numberOrZero(source.chunkResultArtifactsDeleted),
    resultArtifactsDeleted: numberOrZero(source.resultArtifactsDeleted),
    cacheArtifactsDeleted: numberOrZero(source.cacheArtifactsDeleted),
    jobRowsDeleted: numberOrZero(source.jobRowsDeleted),
    inputArtifactRowsDeleted: numberOrZero(source.inputArtifactRowsDeleted),
  };
}

function cleanupSummaryAtLeast(summary, expected) {
  if (!summary) {
    return false;
  }
  return Object.entries(expected).every(([key, value]) => Number(summary[key] ?? 0) >= value);
}

function numberOrZero(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

async function createStoreClient() {
  if (options.mode === "local") {
    const explorer = `${baseUrl}/cdn-cgi/local/explorer/api`;
    const databases = await explorerJson(`${explorer}/d1/database`);
    const database = databases.result?.[0];
    if (!database?.uuid) {
      throw new Error("Local Explorer did not expose the evaluation D1 binding");
    }
    return {
      async listObjects(prefix) {
        const data = await explorerJson(
          `${explorer}/r2/buckets/${encodeURIComponent(BUCKET_NAME)}/objects?prefix=${encodeURIComponent(prefix)}&per_page=1000`,
        );
        return (data.result ?? []).map((object) => object.key).filter(Boolean);
      },
      async putObject(key, body) {
        const response = await fetch(
          `${explorer}/r2/buckets/${encodeURIComponent(BUCKET_NAME)}/objects/${encodeURIComponent(key)}`,
          {
            method: "PUT",
            headers: { "content-type": "application/json; charset=utf-8" },
            body,
          },
        );
        if (!response.ok) {
          throw new Error(`local R2 put failed for ${key}: HTTP ${response.status}`);
        }
      },
      async objectExists(key) {
        const keys = await this.listObjects(key);
        return keys.includes(key);
      },
      async d1Batch(batch) {
        const data = await explorerJson(
          `${explorer}/d1/database/${encodeURIComponent(database.uuid)}/raw`,
          {
            method: "POST",
            body: JSON.stringify({ batch }),
          },
        );
        return (data.result ?? []).map((entry) => {
          const columns = entry.results?.columns ?? [];
          return (entry.results?.rows ?? []).map((row) =>
            Object.fromEntries(columns.map((column, index) => [column, row[index]])),
          );
        });
      },
      async triggerScheduled() {
        return explorerJson(`${baseUrl}/cdn-cgi/local/scheduled?format=json`);
      },
    };
  }

  const databases = cfJson(["d1", "list", "--name", D1_NAME, "--fields", "uuid,name"]);
  const database = databases.find((entry) => entry.name === D1_NAME);
  if (!database?.uuid) {
    throw new Error(`remote D1 database not found: ${D1_NAME}`);
  }
  return {
    async listObjects(prefix) {
      const data = cfJson([
        "r2",
        "objects",
        "list",
        "--bucket-name",
        BUCKET_NAME,
        "--prefix",
        prefix,
        "--per-page",
        "1000",
      ]);
      return (Array.isArray(data) ? data : (data.objects ?? data.result ?? []))
        .map((object) => object.key)
        .filter(Boolean);
    },
    async putObject(key, body) {
      cfJson([
        "r2",
        "objects",
        "put",
        key,
        "--bucket-name",
        BUCKET_NAME,
        "--content-type",
        "application/json; charset=utf-8",
        "--body",
        body,
      ]);
    },
    async objectExists(key) {
      const keys = await this.listObjects(key);
      return keys.includes(key);
    },
    async d1Batch(batch) {
      const data = cfJson([
        "d1",
        "query",
        database.uuid,
        "--batch",
        JSON.stringify(batch.map((entry) => ({ sql: entry.sql, params: entry.params }))),
      ]);
      return (Array.isArray(data) ? data : []).map((entry) => entry.results ?? []);
    },
  };
}

async function explorerJson(url, init = {}) {
  const response = await fetch(url, {
    method: init.method ?? "GET",
    headers: init.body ? { "content-type": "application/json" } : undefined,
    body: init.body,
  });
  const data = await response.json().catch(() => undefined);
  if (!response.ok || data?.success === false) {
    throw new Error(
      `Local Explorer request failed with HTTP ${response.status}: ${JSON.stringify(data).slice(0, 500)}`,
    );
  }
  return data;
}

async function postJson(path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { raw: text.slice(0, 500) };
  }
  return { status: response.status, body: parsed };
}

function cfJson(args) {
  const result = spawnSync(
    process.platform === "win32" ? "pnpm.cmd" : "pnpm",
    ["--dir", "packages/worker", "exec", "cf", ...args],
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: process.env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `cf ${args.join(" ")} failed: ${(result.stderr || result.stdout).slice(0, 800)}`,
    );
  }
  return JSON.parse(result.stdout);
}

function sqlParams(values) {
  return values.map((value) => {
    if (value === null || value === undefined) {
      throw new Error("probe SQL parameters must omit nullable columns rather than bind null");
    }
    return typeof value === "number" ? String(value) : value;
  });
}

function publicKeyFacts() {
  return Object.fromEntries(
    Object.entries(keys).map(([name, key]) => [
      name,
      skipLongLived && ["result", "cache"].includes(name) ? undefined : key,
    ]),
  );
}

function publicArtifactRow(row) {
  if (!row) {
    return null;
  }
  return {
    artifactId: row.artifact_id,
    status: row.status,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    deletedAt: row.deleted_at,
  };
}

function record(event, details = {}) {
  events.push({ at: new Date().toISOString(), event, ...details });
}

function readAccessCredentials(path) {
  const envId = process.env.CF_ACCESS_CLIENT_ID;
  const envSecret = process.env.CF_ACCESS_CLIENT_SECRET;
  if (envId && envSecret) {
    return { clientId: envId, clientSecret: envSecret, source: "environment" };
  }
  if (!existsSync(path)) {
    return undefined;
  }
  const values = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const match = /^(CF_ACCESS_CLIENT_ID|CF_ACCESS_CLIENT_SECRET)=(.*)$/.exec(line);
    if (match) {
      values[match[1]] = match[2].trim();
    }
  }
  if (!values.CF_ACCESS_CLIENT_ID || !values.CF_ACCESS_CLIENT_SECRET) {
    throw new Error(`token env file does not contain both Access client values: ${path}`);
  }
  return {
    clientId: values.CF_ACCESS_CLIENT_ID,
    clientSecret: values.CF_ACCESS_CLIENT_SECRET,
    source: path,
  };
}

function requiredPositiveInteger(value, name) {
  if (value === undefined) {
    throw new Error(`${name} is required`);
  }
  return positiveIntegerOption(value, undefined, name);
}

function positiveIntegerOption(value, fallback, name) {
  if (value === undefined) {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

function parseArgs(args) {
  const result = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith("--")) {
      throw new Error(`unexpected positional argument: ${arg}`);
    }
    const key = arg.slice(2).replaceAll(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    if (key === "skipLongLived") {
      result[key] = true;
    } else {
      index += 1;
      if (index >= args.length) {
        throw new Error(`missing value for ${arg}`);
      }
      result[key] = args[index];
    }
  }
  return result;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
