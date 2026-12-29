#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const WORKER_NAME = "language-tools-dev";
const WORKFLOW_NAME = "language-tools-dev-evaluations";
const BUCKET_NAME = "language-tools-dev-artifacts";
const D1_NAME = "language-tools-dev-evaluations";
const EXPECTED_HOST = "dev.language.warpgogol.com";

const options = parseArgs(process.argv.slice(2));
if (!options.baseUrl || !options.output || !options.mode) {
  console.error(
    "Usage: node scripts/probe-failure-injection-privacy.mjs --mode remote --base-url <url> --output <summary.json> --allow-remote-mutation [--token-env <path>] [--worker-secrets-env <path>] [--tenant <namespace>] [--timeout-minutes <n>]",
  );
  process.exit(2);
}
if (options.mode !== "remote") {
  throw new Error(
    "--mode must be remote; this proof intentionally uses isolated-dev Cloudflare state",
  );
}
if (!options.allowRemoteMutation) {
  throw new Error(
    "remote failure-injection proof requires explicit --allow-remote-mutation; production targets are refused",
  );
}
const baseUrl = options.baseUrl.replace(/\/+$/, "");
if (new URL(baseUrl).hostname !== EXPECTED_HOST) {
  throw new Error(`refusing non-isolated target; expected https://${EXPECTED_HOST}`);
}

const timeoutMinutes = positiveIntegerOption(options.timeoutMinutes, 8, "--timeout-minutes");
const runId = randomUUID();
const tenantNamespace = options.tenant ?? "language-tools-failure-injection-probe";
const defaultTokenEnv = fileURLToPath(
  new URL("../artifacts/provisioning/dev-service-token.env", import.meta.url),
);
const defaultWorkerSecretsEnv = fileURLToPath(
  new URL("../artifacts/provisioning/dev-worker-secrets.env", import.meta.url),
);
const credentials = readAccessCredentials(options.tokenEnv ?? defaultTokenEnv);
if (!credentials) {
  throw new Error("Access service-token credentials are required for the remote proof");
}
const workerSecrets = readWorkerSecrets(options.workerSecretsEnv ?? defaultWorkerSecretsEnv);
const headers = {
  "content-type": "application/json",
  "user-agent": "language-tools-failure-injection-probe/0.1.0",
  "CF-Access-Client-Id": credentials.clientId,
  "CF-Access-Client-Secret": credentials.clientSecret,
};

const { evaluationCreateRequestSchema } = await import(
  new URL("../packages/language-tools/dist/index.js", import.meta.url)
);

const events = [];
const failures = [];
const phases = [];
const allPrivacyNeedles = [];
const secretNeedles = [
  { id: "accessClientSecret", value: credentials.clientSecret },
  { id: "inputKek", value: workerSecrets.LANGUAGE_TOOLS_INPUT_KEK },
  { id: "cacheKey", value: workerSecrets.LANGUAGE_TOOLS_CACHE_KEY },
].filter((entry) => entry.value);
let store;
const probeStartedMs = Date.now();
let observability;

try {
  record("preflight-start");
  store = createRemoteStore();
  const health = await getJson("/v1/health");
  if (health.status !== 200 || health.body?.status !== "ok") {
    throw new Error(`authenticated health check failed with HTTP ${health.status}`);
  }
  record("preflight-health", {
    backendMode: health.body?.backend?.mode,
    productRevision: health.body?.productRevision,
  });

  const activeRows = await store.d1Query(
    "SELECT evaluation_id, status FROM evaluations WHERE status IN ('queued', 'running')",
    [],
  );
  if (activeRows.length > 0) {
    throw new Error(
      `refusing failure-injection proof while ${activeRows.length} evaluation(s) are queued or running`,
    );
  }
  record("preflight-no-active-evaluations");

  for (const spec of [
    {
      name: "transient-saturation-retry-success",
      injectionMode: "saturation",
      markerTtlMs: 25_000,
      expectedTerminalStatus: "succeeded",
    },
    {
      name: "persistent-backend-unavailable-failure",
      injectionMode: "unavailable",
      markerTtlMs: 150_000,
      expectedTerminalStatus: "failed",
    },
  ]) {
    phases.push(await runFailurePhase(spec));
  }
} catch (error) {
  addFailure(error instanceof Error ? error.message : String(error));
}

try {
  observability = await scanObservabilityWindow({
    fromMs: probeStartedMs - 5_000,
    toMs: Date.now() + 5_000,
  });
  if (observability.eventsScanned === 0) {
    addFailure("Workers Observability returned zero events for the proof window");
  }
  if (!scanIsClean(observability.scan)) {
    addFailure("Workers Observability scan exposed plaintext canary, marker, or secret material");
  }
} catch (error) {
  addFailure(
    `Workers Observability scan failed: ${error instanceof Error ? error.message : String(error)}`,
  );
}

const totalSecretHits = [
  ...phases.flatMap((phase) => Object.values(phase.scans ?? {})),
  observability?.scan,
]
  .filter(Boolean)
  .reduce((sum, scan) => sum + (scan.secretHits ?? 0), 0);
if (totalSecretHits !== 0) {
  addFailure("one or more scanned surfaces contained exact secret material");
}

const summary = {
  schema: "language-tools/failure-injection-privacy-probe@1",
  measuredAt: new Date().toISOString(),
  outcome: failures.length === 0 ? "pass" : "fail",
  mode: options.mode,
  target: {
    baseUrl,
    worker: WORKER_NAME,
    workflow: WORKFLOW_NAME,
    bucket: BUCKET_NAME,
    d1: D1_NAME,
    tenantNamespace,
  },
  runId,
  phases,
  observability,
  privacy: {
    plaintextNeedles: allPrivacyNeedles.map((needle) => needle.publicFacts),
    secretNeedlesTested: secretNeedles.map((needle) => needle.id),
    totalSecretHits,
    note: "Only digests and lengths of synthetic canaries are recorded. Raw canary plaintext, raw observability payloads, object bodies, Access secrets, and encryption keys are intentionally omitted.",
  },
  failures,
  events,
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

async function runFailurePhase(spec) {
  const phaseStartedMs = Date.now();
  const phaseStartedAt = new Date(phaseStartedMs).toISOString();
  const expiresAtMs = Date.now() + spec.markerTtlMs;
  const marker = makeMarker(spec.injectionMode, expiresAtMs);
  const plaintext = makeCanaryPlaintext(spec.name, marker);
  const needle = makePrivacyNeedle(spec.name, plaintext, marker);
  allPrivacyNeedles.push(needle);
  const inputBundle = makeInputBundle(spec.name, plaintext);
  const createRequest = evaluationCreateRequestSchema.parse({
    schema: "language-tools/evaluation-create@2",
    tenantNamespace,
    detailLevel: "diagnostic",
    inputBundle,
    client: { name: "language-tools-failure-injection-probe", version: "0.1.0" },
    idempotencyKey: `failure-injection-${spec.name}-${runId}`,
  });
  const createRequestBody = JSON.stringify(createRequest);
  const positiveControl = scanContent("create-request-positive-control", createRequestBody, needle);
  record(`${spec.name}-positive-control`, {
    exactPlaintextHits: positiveControl.exactPlaintextHits,
    markerHits: positiveControl.markerHits,
  });
  if (positiveControl.exactPlaintextHits === 0 || positiveControl.markerHits === 0) {
    throw new Error(
      `${spec.name}: plaintext canary positive control did not detect the request body`,
    );
  }

  record(`${spec.name}-create-start`);
  const createdResponse = await postJson("/v1/evaluations", createRequest);
  if (createdResponse.status !== 202) {
    throw new Error(
      `${spec.name}: evaluation create returned HTTP ${createdResponse.status}: ${redactSensitive(JSON.stringify(createdResponse.body), needle)}`,
    );
  }
  const created = createdResponse.body;
  const evaluationId = created.evaluationId;
  record(`${spec.name}-created`, { evaluationId });

  const ephemeralCaptures = await captureEphemeralArtifacts(evaluationId, needle);
  const terminal = await waitForTerminal(created);
  const terminalAtMs = Date.now();
  record(`${spec.name}-terminal`, {
    evaluationId,
    status: terminal.status,
    errorCode: terminal.error?.code,
  });

  const workflowRaw = cfRaw([
    "workflows",
    "instances",
    "get",
    evaluationId,
    "--workflow-name",
    WORKFLOW_NAME,
    "--simple",
    "false",
    "--order",
    "asc",
  ]);
  const workflowScan = scanContent("workflow-instance", workflowRaw, needle);
  const workflow = JSON.parse(workflowRaw);
  const analyzeStep = (workflow.steps ?? []).find((step) =>
    step.name?.startsWith("analyze-input-chunk-"),
  );
  if (!analyzeStep) {
    throw new Error(`${spec.name}: workflow analyze step is missing`);
  }
  const attempts = analyzeStep.attempts ?? [];
  const failedAttempts = attempts.filter((attempt) => attempt.error || attempt.success === false);
  const attemptScans = [];
  for (let attempt = 1; attempt <= attempts.length; attempt += 1) {
    const raw = cfRaw([
      "workflows",
      "instances",
      "step",
      "get",
      evaluationId,
      "--workflow-name",
      WORKFLOW_NAME,
      "--name",
      analyzeStep.name,
      "--type",
      "step",
      "--attempt",
      String(attempt),
      "--text",
    ]);
    attemptScans.push(scanContent(`workflow-step-attempt-${attempt}`, raw, needle));
  }

  const rows = await store.d1Query("SELECT * FROM evaluations WHERE evaluation_id = ?", [
    evaluationId,
  ]);
  const row = rows[0];
  if (!row) {
    throw new Error(`${spec.name}: evaluation metadata row is missing`);
  }
  const d1Scan = scanContent("d1-evaluation-row", JSON.stringify(row), needle);

  const inputObjects = await store.listObjectsDetailed(`input/evaluations/${evaluationId}/`);
  const chunkResultObjects = await store.listObjectsDetailed(
    `results/evaluations/${evaluationId}/chunks/`,
  );
  const resultObjectKeys = await store.listObjects(row.result_artifact_key);
  const resultObjectExists = resultObjectKeys.includes(row.result_artifact_key);

  let evidenceScan;
  if (resultObjectExists) {
    evidenceScan = scanContent(
      "final-evidence-object",
      await store.getObject(row.result_artifact_key),
      needle,
    );
  }

  const cacheScan = await scanCacheArtifacts({
    phaseStartedMs,
    tenantScope: row.tenant_scope,
    needle,
  });

  const scans = {
    workflowInstance: workflowScan,
    workflowStepAttempts: mergeScans("workflow-step-attempts", attemptScans),
    d1EvaluationRow: d1Scan,
    ephemeralArtifacts: mergeScans(
      "ephemeral-artifacts",
      ephemeralCaptures.map((capture) => capture.scan).filter(Boolean),
    ),
    cacheArtifacts: cacheScan.scan,
    ...(evidenceScan ? { finalEvidenceObject: evidenceScan } : {}),
  };

  const phase = {
    name: spec.name,
    injection: {
      mode: spec.injectionMode,
      markerTtlMs: spec.markerTtlMs,
      markerExpiresAt: new Date(expiresAtMs).toISOString(),
    },
    canary: needle.publicFacts,
    startedAt: phaseStartedAt,
    terminalAt: new Date(terminalAtMs).toISOString(),
    evaluation: {
      evaluationId,
      status: terminal.status,
      createdAt: terminal.createdAt,
      startedAtTerminal: terminal.startedAt,
      completedAt: terminal.completedAt,
      error: terminal.error
        ? {
            code: terminal.error.code,
            message: redactSensitive(terminal.error.message, needle),
            retryable: terminal.error.retryable,
          }
        : undefined,
    },
    workflow: {
      status: workflow.status,
      success: workflow.success,
      stepName: analyzeStep.name,
      attemptCount: attempts.length,
      failedAttemptCount: failedAttempts.length,
      stepSuccess: analyzeStep.success,
      errorMessages: failedAttempts.map((attempt) =>
        redactSensitive(errorText(attempt.error), needle),
      ),
    },
    artifacts: {
      inputPrefixObjectsRemaining: inputObjects.length,
      chunkResultPrefixObjectsRemaining: chunkResultObjects.length,
      resultObjectExists,
      ephemeralCaptures: ephemeralCaptures.map((capture) => ({
        objectClass: capture.objectClass,
        available: capture.available,
        bytes: capture.scan?.bytes ?? 0,
      })),
      cacheArtifacts: cacheScan.publicFacts,
    },
    scans,
    positiveControl,
  };

  verifyPhaseExpectations(spec, phase);
  return phase;
}

function verifyPhaseExpectations(spec, phase) {
  if (phase.evaluation.status !== spec.expectedTerminalStatus) {
    addFailure(
      `${spec.name}: expected terminal status ${spec.expectedTerminalStatus}, got ${phase.evaluation.status}`,
    );
  }
  if (spec.expectedTerminalStatus === "succeeded") {
    if (phase.workflow.attemptCount < 2 || phase.workflow.failedAttemptCount < 1) {
      addFailure(`${spec.name}: no failed analyze attempt was observed before successful retry`);
    }
    if (phase.workflow.stepSuccess !== true) {
      addFailure(`${spec.name}: analyze step did not complete successfully after retry`);
    }
    if (!phase.artifacts.resultObjectExists) {
      addFailure(`${spec.name}: final evidence object is missing after successful retry`);
    }
    if (phase.artifacts.cacheArtifacts.objectsInPhaseWindow < 1) {
      addFailure(`${spec.name}: no newly written encrypted cache artifact was available to scan`);
    }
  }
  if (spec.expectedTerminalStatus === "failed") {
    if (phase.workflow.attemptCount < 2 || phase.workflow.failedAttemptCount < 2) {
      addFailure(`${spec.name}: persistent injection did not produce repeated analyze failures`);
    }
    if (phase.workflow.stepSuccess !== false) {
      addFailure(`${spec.name}: analyze step did not remain failed`);
    }
    if (phase.evaluation.error?.code !== "backend_unavailable") {
      addFailure(
        `${spec.name}: terminal typed error was ${phase.evaluation.error?.code ?? "missing"}, not backend_unavailable`,
      );
    }
    if (phase.artifacts.resultObjectExists) {
      addFailure(`${spec.name}: final evidence object exists for a failed evaluation`);
    }
  }
  if (phase.artifacts.inputPrefixObjectsRemaining !== 0) {
    addFailure(`${spec.name}: ephemeral input objects remain after terminal cleanup`);
  }
  if (phase.artifacts.chunkResultPrefixObjectsRemaining !== 0) {
    addFailure(`${spec.name}: encrypted chunk-result objects remain after terminal cleanup`);
  }
  const requiredCaptures = phase.artifacts.ephemeralCaptures.filter(
    (capture) => ["control", "chunk"].includes(capture.objectClass) && !capture.available,
  );
  if (requiredCaptures.length > 0) {
    addFailure(
      `${spec.name}: encrypted control/chunk artifacts could not be captured for scanning`,
    );
  }
  for (const [surface, scan] of Object.entries(phase.scans)) {
    const allowMarker = surface === "finalEvidenceObject";
    if (!scanIsClean(scan, { allowMarker })) {
      addFailure(`${spec.name}: plaintext/marker/secret scan failed on ${surface}`);
    }
  }
}

async function captureEphemeralArtifacts(evaluationId, needle) {
  const specs = [
    {
      objectClass: "source-bundle",
      key: `input/evaluations/${evaluationId}/bundle.encrypted.json`,
    },
    {
      objectClass: "control",
      key: `input/evaluations/${evaluationId}/control.encrypted.json`,
    },
    {
      objectClass: "chunk",
      key: `input/evaluations/${evaluationId}/chunks/000000.encrypted.json`,
    },
  ];
  const captures = new Map(specs.map((spec) => [spec.objectClass, { ...spec, available: false }]));
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    await Promise.all(
      specs.map(async (spec) => {
        const current = captures.get(spec.objectClass);
        if (current.available) {
          return;
        }
        try {
          const body = await store.getObject(spec.key);
          if (body.length === 0) {
            return;
          }
          captures.set(spec.objectClass, {
            ...spec,
            available: true,
            scan: scanContent(`ephemeral-${spec.objectClass}`, body, needle),
          });
        } catch {
          // The object may not have been prepared yet or may already have been deleted.
        }
      }),
    );
    const controlReady = captures.get("control")?.available;
    const chunkReady = captures.get("chunk")?.available;
    if (controlReady && chunkReady) {
      break;
    }
    await sleep(500);
  }
  return [...captures.values()];
}

async function scanCacheArtifacts({ phaseStartedMs, tenantScope, needle }) {
  const tenantDigest = cacheTenantDigest(tenantScope);
  const prefix = `cache/v1/tenants/${tenantDigest}/`;
  const objects = await store.listObjectsDetailed(prefix);
  const relevant = objects.filter((object) => {
    const modified = Date.parse(object.last_modified ?? "");
    return Number.isFinite(modified) && modified >= phaseStartedMs - 1_000;
  });
  const scans = [];
  for (const object of relevant) {
    scans.push(scanContent("cache-artifact", await store.getObject(object.key), needle));
  }
  return {
    scan: mergeScans("cache-artifacts", scans),
    publicFacts: {
      tenantObjectsListed: objects.length,
      objectsInPhaseWindow: relevant.length,
      objectsScanned: scans.length,
    },
  };
}

async function scanObservabilityWindow({ fromMs, toMs }) {
  const needleSet = combinedNeedleSet();
  const deadline = Date.now() + 120_000;
  let last;
  do {
    const body = {
      queryId: "ad-hoc-failure-injection-privacy",
      view: "events",
      limit: 100,
      timeframe: { from: fromMs, to: Math.max(toMs, Date.now()) },
      parameters: {
        datasets: ["cloudflare-workers"],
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
    const raw = cfRaw(["o11y", "telemetry", "query", "--body", JSON.stringify(body)]);
    const parsed = JSON.parse(raw);
    const eventsFound = parsed.events?.events ?? [];
    last = {
      window: {
        from: new Date(fromMs).toISOString(),
        to: new Date(Math.max(toMs, Date.now())).toISOString(),
      },
      eventsScanned: eventsFound.length,
      eventTypes: [
        ...new Set(eventsFound.map((event) => event.$workers?.eventType).filter(Boolean)),
      ].sort(),
      scan: scanContent("workers-observability-events", raw, needleSet),
    };
    if (eventsFound.length > 0) {
      return last;
    }
    await sleep(10_000);
  } while (Date.now() < deadline);
  return last;
}

function combinedNeedleSet() {
  return {
    plaintexts: allPrivacyNeedles.flatMap((needle) => needle.plaintexts),
    encodedPlaintexts: allPrivacyNeedles.flatMap((needle) => needle.encodedPlaintexts),
    markers: allPrivacyNeedles.flatMap((needle) => needle.markers),
    secrets: secretNeedles.map((needle) => needle.value),
  };
}

async function waitForTerminal(created) {
  const deadline = Date.now() + timeoutMinutes * 60_000;
  while (Date.now() < deadline) {
    const current = await getJson(created.statusUrl);
    if (["succeeded", "failed", "cancelled"].includes(current.body?.status)) {
      return { ...current.body, evaluationId: created.evaluationId };
    }
    await sleep(1_000);
  }
  throw new Error(`timed out waiting for evaluation ${created.evaluationId}`);
}

function makeInputBundle(phaseName, plaintext) {
  return {
    schema: "language-tools/input-bundle@2",
    bundleRevision: `failure-injection-${phaseName}-${runId}`,
    tenantNamespace,
    createdAt: new Date().toISOString(),
    corpus: {
      schema: "language-tools/failure-injection-probe-corpus@1",
      documents: [
        {
          documentId: `doc-${phaseName}`,
          unitRegistryRevision: "failure-injection-registry-2",
          lang: "de",
          units: [
            {
              unitId: "u1",
              text: plaintext,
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
      revision: `failure-injection-editorial-${runId}`,
    },
  };
}

function makeCanaryPlaintext(phaseName, marker) {
  const token = `${phaseName}-${runId}`;
  let text =
    `das ist ein kontrollierter failure injection canary ${token}. ` +
    `dieser synthetische satz enthaelt absichtlich mehrere kleine probleme und dient nur der privacy pruefung. ` +
    `der kontrollierte backend fehler marker lautet ${marker}. ` +
    `weitere woerter machen den kanal eindeutig laenger als jede erlaubte beweisstelle`;
  while (text.length < 390) {
    text += " mit weiterem kontrolliertem nebensatz";
  }
  return `${text}.`;
}

function makeMarker(mode, expiresAtMs) {
  const random = randomBytes(32).toString("hex");
  return `ltfi1.${mode}.${expiresAtMs}.${random}`;
}

function makePrivacyNeedle(phaseName, plaintext, marker) {
  return {
    plaintexts: [plaintext],
    encodedPlaintexts: [formEncode(plaintext)],
    markers: [marker],
    secrets: secretNeedles.map((needle) => needle.value),
    publicFacts: {
      phaseName,
      plaintextSha256: sha256Hex(plaintext),
      plaintextLength: plaintext.length,
      markerSha256: sha256Hex(marker),
      markerLength: marker.length,
    },
  };
}

function scanContent(surface, content, needleSet) {
  return {
    surface,
    bytes: Buffer.byteLength(content),
    exactPlaintextHits: countAny(content, needleSet.plaintexts ?? []),
    formEncodedPlaintextHits: countAny(content, needleSet.encodedPlaintexts ?? []),
    markerHits: countAny(content, needleSet.markers ?? []),
    secretHits: countAny(content, needleSet.secrets ?? secretNeedles.map((needle) => needle.value)),
  };
}

function mergeScans(surface, scans) {
  return scans.reduce(
    (merged, scan) => ({
      surface,
      bytes: merged.bytes + scan.bytes,
      exactPlaintextHits: merged.exactPlaintextHits + scan.exactPlaintextHits,
      formEncodedPlaintextHits: merged.formEncodedPlaintextHits + scan.formEncodedPlaintextHits,
      markerHits: merged.markerHits + scan.markerHits,
      secretHits: merged.secretHits + scan.secretHits,
    }),
    {
      surface,
      bytes: 0,
      exactPlaintextHits: 0,
      formEncodedPlaintextHits: 0,
      markerHits: 0,
      secretHits: 0,
    },
  );
}

function scanIsClean(scan, options = {}) {
  if (!scan) {
    return false;
  }
  return (
    scan.exactPlaintextHits === 0 &&
    scan.formEncodedPlaintextHits === 0 &&
    scan.secretHits === 0 &&
    (options.allowMarker === true || scan.markerHits === 0)
  );
}

function countAny(content, needles) {
  return needles.reduce((sum, needle) => sum + countOccurrences(content, needle), 0);
}

function countOccurrences(content, needle) {
  if (!needle) {
    return 0;
  }
  let count = 0;
  let index = 0;
  for (;;) {
    index = content.indexOf(needle, index);
    if (index === -1) {
      return count;
    }
    count += 1;
    index += needle.length;
  }
}

function formEncode(value) {
  return new URLSearchParams({ value }).toString().slice("value=".length);
}

function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

function cacheTenantDigest(tenantScope) {
  const material = workerSecrets.LANGUAGE_TOOLS_CACHE_KEY;
  const encoded = material?.split(".", 2)[1];
  if (!encoded) {
    throw new Error("cache key secret is malformed; cannot derive cache tenant digest");
  }
  return createHmac("sha256", Buffer.from(encoded, "base64"))
    .update(`language-tools/cache-tenant@1\u001f${tenantScope}`)
    .digest("hex");
}

function createRemoteStore() {
  const databases = cfJson(["d1", "list", "--name", D1_NAME, "--fields", "uuid,name"]);
  const database = databases.find((entry) => entry.name === D1_NAME);
  if (!database?.uuid) {
    throw new Error(`remote D1 database not found: ${D1_NAME}`);
  }
  return {
    async listObjectsDetailed(prefix) {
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
      return Array.isArray(data) ? data : (data.objects ?? data.result ?? []);
    },
    async listObjects(prefix) {
      return (await this.listObjectsDetailed(prefix)).map((object) => object.key).filter(Boolean);
    },
    async getObject(key) {
      return cfRaw(["r2", "objects", "get", key, "--bucket-name", BUCKET_NAME, "--text"]);
    },
    async d1Query(sql, params) {
      const data = cfJson([
        "d1",
        "query",
        database.uuid,
        "--batch",
        JSON.stringify([{ sql, params }]),
      ]);
      return (Array.isArray(data) ? data[0]?.results : undefined) ?? [];
    },
  };
}

async function postJson(path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: parseJson(text) };
}

async function getJson(path) {
  const url =
    path.startsWith("https://") || path.startsWith("http://") ? path : `${baseUrl}${path}`;
  const response = await fetch(url, { headers });
  const text = await response.text();
  return { status: response.status, body: parseJson(text) };
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 500) };
  }
}

function cfJson(args) {
  return JSON.parse(cfRaw(args));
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
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `cf ${args.join(" ")} failed: ${(result.stderr || result.stdout).slice(0, 800)}`,
    );
  }
  return result.stdout;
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

function readWorkerSecrets(path) {
  if (!existsSync(path)) {
    throw new Error(`worker secrets env file is required for privacy scans: ${path}`);
  }
  const values = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const match = /^(LANGUAGE_TOOLS_INPUT_KEK|LANGUAGE_TOOLS_CACHE_KEY)=(.*)$/.exec(line);
    if (match) {
      values[match[1]] = match[2].trim();
    }
  }
  if (!values.LANGUAGE_TOOLS_INPUT_KEK || !values.LANGUAGE_TOOLS_CACHE_KEY) {
    throw new Error(`worker secrets env file misses input KEK or cache key: ${path}`);
  }
  return values;
}

function errorText(error) {
  if (!error) {
    return "";
  }
  if (typeof error === "string") {
    return error.slice(0, 300);
  }
  return JSON.stringify(error).slice(0, 300);
}

function redactSensitive(text, needle) {
  let output = String(text ?? "");
  for (const value of [
    ...(needle?.plaintexts ?? []),
    ...(needle?.encodedPlaintexts ?? []),
    ...(needle?.markers ?? []),
    ...secretNeedles.map((entry) => entry.value),
  ]) {
    output = output.split(value).join("<redacted>");
  }
  return output.slice(0, 300);
}

function addFailure(message) {
  failures.push(redactSensitive(message, combinedNeedleSet()));
}

function record(event, details = {}) {
  events.push({ at: new Date().toISOString(), event, ...details });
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
    if (arg === "--") {
      continue;
    }
    if (!arg.startsWith("--")) {
      throw new Error(`unexpected positional argument: ${arg}`);
    }
    const key = arg.slice(2).replaceAll(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    if (key === "allowRemoteMutation") {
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
