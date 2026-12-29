#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

const WORKER_NAME = "language-tools-dev";
const EXPECTED_HOST = "dev.language.warpgogol.com";
const OBSERVABILITY_POLL_LIMIT = 12;
const OBSERVABILITY_POLL_INTERVAL_MS = 20_000;

const rawArgs = process.argv.slice(2);
const options = parseArgs(rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs);
if (!options.baseUrl || !options.output || !options.mode) {
  console.error(
    "Usage: node scripts/probe-observability-privacy.mjs --mode remote --base-url <url> --output <report.json> --allow-remote-mutation [--token-env <path>] [--worker-secrets-env <path>] [--timeout-minutes <n>]",
  );
  process.exit(2);
}
if (options.mode !== "remote") {
  throw new Error(
    "--mode must be remote; this proof intentionally uses isolated-dev Cloudflare observability state",
  );
}
if (!options.allowRemoteMutation) {
  throw new Error(
    "remote observability-privacy proof requires explicit --allow-remote-mutation; production targets are refused",
  );
}
const baseUrl = options.baseUrl.replace(/\/+$/, "");
if (new URL(baseUrl).hostname !== EXPECTED_HOST) {
  throw new Error(`refusing non-isolated target; expected https://${EXPECTED_HOST}`);
}

const timeoutMinutes = positiveIntegerOption(options.timeoutMinutes, 5, "--timeout-minutes");
const root = fileURLToPath(new URL("..", import.meta.url));
const defaultTokenEnv = `${root}/artifacts/provisioning/dev-service-token.env`;
const defaultWorkerSecretsEnv = `${root}/artifacts/provisioning/dev-worker-secrets.env`;
const credentials = readAccessCredentials(options.tokenEnv ?? defaultTokenEnv);
if (!credentials) {
  throw new Error("Access service-token credentials are required for the remote proof");
}
const workerSecrets = readWorkerSecrets(options.workerSecretsEnv ?? defaultWorkerSecretsEnv);

const { checkRequestSchema, evaluationCreateRequestSchema } = await import(
  new URL("../packages/language-tools/dist/index.js", import.meta.url)
);

const runId = randomUUID();
const runSuffix = runId.slice(0, 8);
const tenantSync = `language-tools-observability-sync-${runSuffix}`;
const tenantEvaluation = `language-tools-observability-eval-${runSuffix}`;
const probeUserAgent = `language-tools-observability-privacy-probe/0.1.0-${runSuffix}`;
const headers = {
  "content-type": "application/json",
  "user-agent": probeUserAgent,
  "CF-Access-Client-Id": credentials.clientId,
  "CF-Access-Client-Secret": credentials.clientSecret,
};

const secretNeedles = [
  { id: "accessClientId", value: credentials.clientId },
  { id: "accessClientSecret", value: credentials.clientSecret },
  { id: "inputKek", value: workerSecrets.LANGUAGE_TOOLS_INPUT_KEK },
  { id: "cacheKey", value: workerSecrets.LANGUAGE_TOOLS_CACHE_KEY },
].filter((entry) => entry.value);

const events = [];
const failures = [];
const privacyNeedles = [];
const probeStartedMs = Date.now();
let traffic;
let observability;
let controlledQueryToken;

try {
  record("preflight-start");
  const health = await getJson("/v1/health");
  if (health.status !== 200 || health.body?.status !== "ok") {
    throw new Error(`authenticated health check failed with HTTP ${health.status}`);
  }
  record("preflight-health", {
    backendMode: health.body?.backend?.mode,
    productRevision: health.body?.productRevision,
  });
  traffic = await generateControlledTraffic();
} catch (error) {
  addFailure(error instanceof Error ? error.message : String(error));
}

try {
  observability = await collectObservability({
    fromMs: probeStartedMs - 5_000,
    toMs: Date.now() + 5_000,
    evaluationId: traffic?.evaluation?.evaluationId,
  });
  verifyObservability(observability);
} catch (error) {
  addFailure(
    `Workers Observability audit failed: ${error instanceof Error ? error.message : String(error)}`,
  );
}

const summary = {
  schema: "language-tools/observability-privacy-probe@2",
  measuredAt: new Date().toISOString(),
  outcome: failures.length === 0 ? "pass" : "fail",
  mode: options.mode,
  target: {
    baseUrl,
    worker: WORKER_NAME,
    tenantSync,
    tenantEvaluation,
  },
  runId,
  traffic,
  observability,
  privacy: {
    plaintextNeedles: privacyNeedles.map((needle) => needle.publicFacts),
    secretNeedlesTested: secretNeedles.map((needle) => needle.id),
    note: "Only digests and lengths of synthetic plaintext canaries and query tokens are recorded. Synthetic tenant identifiers are non-sensitive probe identifiers. Raw canary plaintext, raw query tokens, raw observability payloads, header values, object bodies, Access credentials, and encryption keys are intentionally omitted.",
  },
  limitations: [
    "Exact-substring scanning of full plaintext, form-encoded plaintext, canary tokens, tenant identifiers, query tokens, and secrets is a high-sensitivity control for the generated needles, not a complete semantic privacy audit.",
    "The public Workers telemetry events/values views expose invocation-log event payloads, not detailed automatic trace span attributes. This probe mechanically scans the public trace list and slow-trace summary views, including root transaction names and summary error strings, but detailed span internals such as documented D1 db.query.text or R2 cloudflare.r2.request.key attributes cannot be enumerated through that public query API and remain a documentation-derived operator decision input. The slow-trace summary view is not a complete trace census.",
    "Workers trace retention and account-level access/audit policy are platform configuration facts outside this product probe; this report inventories persisted classes visible through the telemetry API for the controlled window.",
  ],
  failures,
  events,
};

await writeReport(options.output, summary);
console.log(
  JSON.stringify({ outcome: summary.outcome, output: resolve(options.output), failures }, null, 2),
);
if (failures.length > 0) {
  process.exit(3);
}

async function generateControlledTraffic() {
  const queryToken = `ltobs-query-${runId}`;
  controlledQueryToken = queryToken;
  const syncPlaintext = makeCanaryPlaintext("sync");
  const evaluationPlaintext = makeCanaryPlaintext("evaluation");
  const syncNeedle = makePrivacyNeedle("sync-check", syncPlaintext, `sync-${runId}`);
  const evaluationNeedle = makePrivacyNeedle(
    "async-evaluation",
    evaluationPlaintext,
    `evaluation-${runId}`,
  );
  privacyNeedles.push(syncNeedle, evaluationNeedle);

  record("landing-query-start");
  const landing = await fetch(
    `${baseUrl}/?lt-observability-privacy=${encodeURIComponent(queryToken)}`,
    {
      headers: { "user-agent": probeUserAgent },
    },
  );
  if (landing.status !== 200) {
    throw new Error(`landing query-canary request returned HTTP ${landing.status}`);
  }
  await landing.arrayBuffer();
  record("landing-query-complete", { status: landing.status });

  const syncRequest = checkRequestSchema.parse({
    schema: "language-tools/check-request@2",
    tenantNamespace: tenantSync,
    documentId: `observability-privacy-sync-${runSuffix}`,
    unitRegistryRevision: "observability-privacy-registry-2",
    lang: "de",
    detailLevel: "diagnostic",
    units: [
      {
        unitId: "u1",
        text: syncPlaintext,
        unitKind: "sentence",
        analysisProfile: "prose",
      },
    ],
  });
  const syncRequestBody = JSON.stringify(syncRequest);
  const syncPositiveControl = scanContent(
    "sync-request-positive-control",
    syncRequestBody,
    needleSetFor(syncNeedle),
  );
  if (syncPositiveControl.exactPlaintextHits === 0 || syncPositiveControl.canaryTokenHits === 0) {
    throw new Error("sync plaintext canary positive control did not detect the request body");
  }
  record("sync-positive-control", {
    exactPlaintextHits: syncPositiveControl.exactPlaintextHits,
    canaryTokenHits: syncPositiveControl.canaryTokenHits,
  });

  const syncResponse = await postJson("/v1/check", syncRequest);
  if (
    syncResponse.status !== 200 ||
    syncResponse.body?.schema !== "language-tools/check-response@2"
  ) {
    throw new Error(
      `sync check returned HTTP ${syncResponse.status}: ${redactSensitive(JSON.stringify(syncResponse.body))}`,
    );
  }
  record("sync-check-complete", {
    status: syncResponse.status,
    coverage: syncResponse.body?.coverage?.status,
    results: syncResponse.body?.results?.length,
  });

  const inputBundle = {
    schema: "language-tools/input-bundle@2",
    bundleRevision: `observability-privacy-${runId}`,
    tenantNamespace: tenantEvaluation,
    createdAt: new Date().toISOString(),
    corpus: {
      schema: "language-tools/observability-privacy-probe-corpus@1",
      documents: [
        {
          documentId: `doc-observability-privacy-${runSuffix}`,
          unitRegistryRevision: "observability-privacy-registry-2",
          lang: "de",
          units: [
            {
              unitId: "u1",
              text: evaluationPlaintext,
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
      revision: `observability-privacy-editorial-${runId}`,
    },
  };
  const evaluationRequest = evaluationCreateRequestSchema.parse({
    schema: "language-tools/evaluation-create@2",
    tenantNamespace: tenantEvaluation,
    detailLevel: "diagnostic",
    inputBundle,
    client: { name: "language-tools-observability-privacy-probe", version: "0.1.0" },
    idempotencyKey: `observability-privacy-${runId}`,
  });
  const evaluationRequestBody = JSON.stringify(evaluationRequest);
  const evaluationPositiveControl = scanContent(
    "evaluation-request-positive-control",
    evaluationRequestBody,
    needleSetFor(evaluationNeedle),
  );
  if (
    evaluationPositiveControl.exactPlaintextHits === 0 ||
    evaluationPositiveControl.canaryTokenHits === 0
  ) {
    throw new Error("evaluation plaintext canary positive control did not detect the request body");
  }
  record("evaluation-positive-control", {
    exactPlaintextHits: evaluationPositiveControl.exactPlaintextHits,
    canaryTokenHits: evaluationPositiveControl.canaryTokenHits,
  });

  const createdResponse = await postJson("/v1/evaluations", evaluationRequest);
  if (createdResponse.status !== 202) {
    throw new Error(
      `evaluation create returned HTTP ${createdResponse.status}: ${redactSensitive(JSON.stringify(createdResponse.body))}`,
    );
  }
  const created = createdResponse.body;
  record("evaluation-created", { evaluationId: created.evaluationId });
  const terminal = await waitForTerminal(created);
  record("evaluation-terminal", {
    evaluationId: created.evaluationId,
    status: terminal.status,
    errorCode: terminal.error?.code,
  });

  return {
    queryToken: {
      sha256: sha256Hex(queryToken),
      length: queryToken.length,
    },
    positiveControls: {
      syncRequest: syncPositiveControl,
      evaluationRequest: evaluationPositiveControl,
    },
    landing: {
      status: landing.status,
      queryParameterPresent: true,
    },
    syncCheck: {
      status: syncResponse.status,
      tenantNamespace: tenantSync,
      coverageStatus: syncResponse.body?.coverage?.status,
      resultCount: syncResponse.body?.results?.length ?? 0,
    },
    evaluation: {
      evaluationId: created.evaluationId,
      tenantNamespace: tenantEvaluation,
      createStatus: createdResponse.status,
      terminalStatus: terminal.status,
      terminalErrorCode: terminal.error?.code,
    },
  };
}

async function collectObservability({ fromMs, toMs, evaluationId }) {
  const deadline = Date.now() + 180_000;
  let lastSnapshot;
  for (
    let attempt = 1;
    attempt <= OBSERVABILITY_POLL_LIMIT && Date.now() < deadline;
    attempt += 1
  ) {
    const windowToMs = Math.max(toMs, Date.now() + 5_000);
    const eventsResult = queryTelemetryView("events", fromMs, windowToMs);
    const tracesResult = queryTelemetryView("traces", fromMs, windowToMs);
    const traceSummariesResult = queryTelemetryView("trace-summaries", fromMs, windowToMs);
    const eventsFound = eventsResult.parsed.events?.events ?? [];
    const tracesFound = Array.isArray(tracesResult.parsed.traces) ? tracesResult.parsed.traces : [];
    const traceSummariesFound = Array.isArray(traceSummariesResult.parsed.traceSummaries)
      ? traceSummariesResult.parsed.traceSummaries
      : [];
    const eventInventory = buildEventInventory(eventsFound, evaluationId);
    const traceInventory = buildTraceInventory(tracesFound, evaluationId);
    const traceSummaryInventory = buildTraceInventory(traceSummariesFound, evaluationId);
    const readiness = observabilityReadiness(
      eventInventory,
      traceInventory,
      traceSummaryInventory,
      evaluationId,
    );
    lastSnapshot = {
      window: {
        from: new Date(fromMs).toISOString(),
        to: new Date(windowToMs).toISOString(),
      },
      ingestion: {
        attempt,
        ready: readiness.ready,
        required: readiness.required,
      },
      events: {
        scanned: eventsFound.length,
        scan: scanContent("workers-observability-events", eventsResult.raw, combinedNeedleSet()),
        inventory: eventInventory,
        statistics: queryStatistics(eventsResult.parsed),
      },
      traces: {
        scanned: tracesFound.length,
        scan: scanContent("workers-observability-traces", tracesResult.raw, combinedNeedleSet()),
        inventory: traceInventory,
        statistics: queryStatistics(tracesResult.parsed),
      },
      traceSummaries: {
        scanned: traceSummariesFound.length,
        scan: scanContent(
          "workers-observability-trace-summaries",
          traceSummariesResult.raw,
          combinedNeedleSet(),
        ),
        inventory: traceSummaryInventory,
        statistics: queryStatistics(traceSummariesResult.parsed),
      },
    };
    if (readiness.ready) {
      lastSnapshot.targetedValues = await collectTargetedValues({
        fromMs,
        toMs: windowToMs,
        evaluationId,
      });
      return lastSnapshot;
    }
    if (attempt < OBSERVABILITY_POLL_LIMIT) {
      await sleep(OBSERVABILITY_POLL_INTERVAL_MS);
    }
  }
  if (lastSnapshot) {
    lastSnapshot.targetedValues = await collectTargetedValues({
      fromMs,
      toMs: Date.now() + 5_000,
      evaluationId,
    });
    return lastSnapshot;
  }
  throw new Error("telemetry polling did not produce a snapshot");
}

function observabilityReadiness(
  eventInventory,
  traceInventory,
  traceSummaryInventory,
  evaluationId,
) {
  const required = {
    eventsPresent: eventInventory.eventsScanned > 0,
    checkPathEventPresent: eventInventory.routing.checkPathEvents > 0,
    evaluationIdEventPresent: evaluationId ? eventInventory.routing.evaluationIdEvents > 0 : false,
    workflowEventPresent: eventInventory.execution.workflowEvents > 0,
    jsrpcEventPresent: eventInventory.execution.jsrpcEvents > 0,
    tracesPresent: traceInventory.scanned > 0,
    traceSummariesPresent: traceSummaryInventory.scanned > 0,
    landingTracePresent: traceInventory.rootTransactionClasses.landing > 0,
    checkTracePresent: traceInventory.rootTransactionClasses.check > 0,
    evaluationTracePresent: evaluationId
      ? traceInventory.rootTransactionsWithEvaluationId > 0
      : false,
  };
  return {
    required,
    ready: Object.values(required).every(Boolean),
  };
}

function queryTelemetryView(view, fromMs, toMs) {
  const body = {
    queryId: `observability-privacy-${view}`,
    view,
    limit: 100,
    timeframe: { from: fromMs, to: toMs },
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
  return { raw, parsed: JSON.parse(raw) };
}

async function collectTargetedValues({ fromMs, toMs, evaluationId }) {
  const specs = [
    {
      id: "requestUrl",
      key: "$workers.event.request.url",
      type: "string",
    },
    {
      id: "cookieHeader",
      key: "$workers.event.request.headers.cookie",
      type: "string",
    },
    {
      id: "accessJwtHeader",
      key: "$workers.event.request.headers.cf-access-jwt-assertion",
      type: "string",
    },
    {
      id: "accessClientIdHeader",
      key: "$workers.event.request.headers.cf-access-client-id",
      type: "string",
    },
    {
      id: "accessClientSecretHeader",
      key: "$workers.event.request.headers.cf-access-client-secret",
      type: "string",
    },
    {
      id: "connectingIpHeader",
      key: "$workers.event.request.headers.cf-connecting-ip",
      type: "string",
    },
    {
      id: "realIpHeader",
      key: "$workers.event.request.headers.x-real-ip",
      type: "string",
    },
    {
      id: "userAgentHeader",
      key: "$workers.event.request.headers.user-agent",
      type: "string",
    },
  ];
  const results = {};
  for (const spec of specs) {
    const body = {
      datasets: ["cloudflare-workers"],
      timeframe: { from: fromMs, to: toMs },
      key: spec.key,
      type: spec.type,
      limit: 50,
      filters: [
        {
          key: "$metadata.service",
          operation: "eq",
          type: "string",
          value: WORKER_NAME,
        },
      ],
    };
    const raw = cfRaw(["o11y", "telemetry", "values", "--body", JSON.stringify(body)]);
    const parsed = JSON.parse(raw);
    const values = Array.isArray(parsed) ? parsed.map((entry) => String(entry?.value ?? "")) : [];
    results[spec.id] = {
      key: spec.key,
      type: spec.type,
      distinctValuesReturned: values.length,
      emptyValues: values.filter((value) => value === "").length,
      redactedValues: values.filter((value) => value === "REDACTED").length,
      nonEmptyUnredactedValues: values.filter((value) => value !== "" && value !== "REDACTED")
        .length,
      devHostValues: values.filter((value) => value.includes(EXPECTED_HOST)).length,
      queryDelimiterValues: values.filter((value) => value.includes("?")).length,
      evaluationIdValues: evaluationId
        ? values.filter((value) => value.includes(evaluationId)).length
        : 0,
      scan: scanContent(`telemetry-values-${spec.id}`, raw, combinedNeedleSet()),
    };
  }
  return results;
}

function buildEventInventory(eventsFound, evaluationId) {
  const inventory = {
    eventsScanned: eventsFound.length,
    eventTypes: countBy(eventsFound.map((event) => event.$workers?.eventType ?? "missing")),
    origins: countBy(eventsFound.map((event) => event.$metadata?.origin ?? "missing")),
    headerPresence: {},
    cfFieldPresence: {},
    methodCounts: {},
    responseStatusCounts: {},
    rpcMethodCounts: {},
    workflowNameCounts: {},
    requestIdentity: {
      eventsWithRequest: 0,
      clientIpHeaderEvents: 0,
      realIpHeaderEvents: 0,
      userAgentHeaderEvents: 0,
      accessClientIdHeaderEvents: 0,
      accessClientSecretHeaderEvents: 0,
    },
    geoNetwork: {
      countryEvents: 0,
      cityEvents: 0,
      postalCodeEvents: 0,
      latitudeLongitudeEvents: 0,
      timezoneEvents: 0,
      asnEvents: 0,
      asOrganizationEvents: 0,
      coloEvents: 0,
    },
    tlsFingerprint: {
      tlsCipherEvents: 0,
      clientCiphersSha1Events: 0,
      clientExtensionsSha1Events: 0,
      keyExchangeGroupEvents: 0,
      clientHelloLengthEvents: 0,
    },
    routing: {
      urlEvents: 0,
      pathEvents: 0,
      urlHostEvents: 0,
      urlQueryDelimiterEvents: 0,
      evaluationIdEvents: 0,
      checkPathEvents: 0,
      metadataMessageEvaluationIdEvents: 0,
      triggerEvaluationIdEvents: 0,
    },
    redaction: {
      cookie: emptyRedactionCounter(),
      accessJwtAssertion: emptyRedactionCounter(),
    },
    identifiers: {
      metadataEventIdEvents: 0,
      rayIdEvents: 0,
      requestIdEvents: 0,
      traceIdEvents: 0,
      spanIdEvents: 0,
      scriptVersionIdEvents: 0,
      durableObjectIdEvents: 0,
      workflowInstanceIdEvents: 0,
      workflowEvaluationIdEvents: 0,
    },
    execution: {
      durableObjectIdEvents: 0,
      workflowEvents: 0,
      jsrpcEvents: 0,
      truncatedEvents: 0,
    },
  };

  for (const event of eventsFound) {
    const worker = event.$workers ?? {};
    const workerEvent = worker.event ?? {};
    const request = workerEvent.request ?? {};
    const headersObject = request.headers ?? {};
    const cf = request.cf ?? {};
    const metadata = event.$metadata ?? {};
    const path = typeof workerEvent.path === "string" ? workerEvent.path : "";
    const url = typeof request.url === "string" ? request.url : "";
    const message = typeof metadata.message === "string" ? metadata.message : "";
    const trigger = typeof metadata.trigger === "string" ? metadata.trigger : "";
    let eventHasEvaluationId = false;

    if (metadata.id) {
      inventory.identifiers.metadataEventIdEvents += 1;
    }
    if (metadata.rayId) {
      inventory.identifiers.rayIdEvents += 1;
    }
    if (metadata.requestId) {
      inventory.identifiers.requestIdEvents += 1;
    }
    if (metadata.traceId) {
      inventory.identifiers.traceIdEvents += 1;
    }
    if (metadata.spanId) {
      inventory.identifiers.spanIdEvents += 1;
    }
    if (worker.scriptVersion?.id) {
      inventory.identifiers.scriptVersionIdEvents += 1;
    }
    if (worker.instanceId) {
      inventory.identifiers.workflowInstanceIdEvents += 1;
      if (evaluationId && String(worker.instanceId).includes(evaluationId)) {
        inventory.identifiers.workflowEvaluationIdEvents += 1;
        eventHasEvaluationId = true;
      }
    }

    if (worker.truncated === true) {
      inventory.execution.truncatedEvents += 1;
    }
    if (worker.durableObjectId) {
      inventory.execution.durableObjectIdEvents += 1;
      inventory.identifiers.durableObjectIdEvents += 1;
    }
    if (worker.eventType === "workflow") {
      inventory.execution.workflowEvents += 1;
    }
    if (worker.eventType === "jsrpc") {
      inventory.execution.jsrpcEvents += 1;
    }
    if (worker.workflowName) {
      increment(inventory.workflowNameCounts, worker.workflowName);
    }
    for (const method of workerEvent.rpcMethods ?? []) {
      increment(inventory.rpcMethodCounts, String(method));
    }

    if (request.method) {
      increment(inventory.methodCounts, String(request.method));
    }
    if (workerEvent.response?.status !== undefined) {
      increment(inventory.responseStatusCounts, String(workerEvent.response.status));
    }

    if (Object.keys(request).length > 0) {
      inventory.requestIdentity.eventsWithRequest += 1;
    }
    if (url) {
      inventory.routing.urlEvents += 1;
      if (url.includes(EXPECTED_HOST)) {
        inventory.routing.urlHostEvents += 1;
      }
      if (url.includes("?")) {
        inventory.routing.urlQueryDelimiterEvents += 1;
      }
      if (evaluationId && url.includes(evaluationId)) {
        eventHasEvaluationId = true;
      }
    }
    if (path) {
      inventory.routing.pathEvents += 1;
      if (path === "/v1/check") {
        inventory.routing.checkPathEvents += 1;
      }
      if (evaluationId && path.includes(evaluationId)) {
        eventHasEvaluationId = true;
      }
    }
    if (eventHasEvaluationId) {
      inventory.routing.evaluationIdEvents += 1;
    }
    if (evaluationId && message.includes(evaluationId)) {
      inventory.routing.metadataMessageEvaluationIdEvents += 1;
    }
    if (evaluationId && trigger.includes(evaluationId)) {
      inventory.routing.triggerEvaluationIdEvents += 1;
    }

    for (const [name, value] of Object.entries(headersObject)) {
      const normalizedName = name.toLowerCase();
      const entry = (inventory.headerPresence[normalizedName] ??= {
        events: 0,
        redactedValues: 0,
        emptyValues: 0,
        nonEmptyUnredactedValues: 0,
      });
      entry.events += 1;
      if (value === "REDACTED") {
        entry.redactedValues += 1;
      } else if (value === "") {
        entry.emptyValues += 1;
      } else {
        entry.nonEmptyUnredactedValues += 1;
      }
    }

    const connectingIp = headersObject["cf-connecting-ip"];
    const realIp = headersObject["x-real-ip"];
    if (connectingIp) {
      inventory.requestIdentity.clientIpHeaderEvents += 1;
    }
    if (realIp) {
      inventory.requestIdentity.realIpHeaderEvents += 1;
    }
    if (headersObject["user-agent"]) {
      inventory.requestIdentity.userAgentHeaderEvents += 1;
    }
    if (headersObject["cf-access-client-id"]) {
      inventory.requestIdentity.accessClientIdHeaderEvents += 1;
    }
    if (headersObject["cf-access-client-secret"]) {
      inventory.requestIdentity.accessClientSecretHeaderEvents += 1;
    }
    updateRedactionCounter(inventory.redaction.cookie, headersObject.cookie);
    updateRedactionCounter(
      inventory.redaction.accessJwtAssertion,
      headersObject["cf-access-jwt-assertion"],
    );

    for (const [pathName, value] of flattenObject(cf, "cf")) {
      if (value !== undefined && value !== "") {
        increment(inventory.cfFieldPresence, pathName);
      }
    }
    if (cf.country) {
      inventory.geoNetwork.countryEvents += 1;
    }
    if (cf.city) {
      inventory.geoNetwork.cityEvents += 1;
    }
    if (cf.postalCode) {
      inventory.geoNetwork.postalCodeEvents += 1;
    }
    if (cf.latitude || cf.longitude) {
      inventory.geoNetwork.latitudeLongitudeEvents += 1;
    }
    if (cf.timezone) {
      inventory.geoNetwork.timezoneEvents += 1;
    }
    if (cf.asn) {
      inventory.geoNetwork.asnEvents += 1;
    }
    if (cf.asOrganization) {
      inventory.geoNetwork.asOrganizationEvents += 1;
    }
    if (cf.colo) {
      inventory.geoNetwork.coloEvents += 1;
    }
    if (cf.tlsCipher) {
      inventory.tlsFingerprint.tlsCipherEvents += 1;
    }
    if (cf.tlsClientCiphersSha1) {
      inventory.tlsFingerprint.clientCiphersSha1Events += 1;
    }
    if (cf.tlsClientExtensionsSha1 || cf.tlsClientExtensionsSha1Le) {
      inventory.tlsFingerprint.clientExtensionsSha1Events += 1;
    }
    if (cf.tlsClientKeyExchangeGroup) {
      inventory.tlsFingerprint.keyExchangeGroupEvents += 1;
    }
    if (cf.tlsClientHelloLength) {
      inventory.tlsFingerprint.clientHelloLengthEvents += 1;
    }
  }

  return sortInventory(inventory);
}

function buildTraceInventory(tracesFound, evaluationId) {
  const inventory = {
    scanned: tracesFound.length,
    traceIdEntries: 0,
    spansTotal: 0,
    minSpans: 0,
    maxSpans: 0,
    rootSpanNameCounts: {},
    serviceNameCounts: {},
    entriesWithErrors: 0,
    errorValuesTotal: 0,
    errorValueMaxLength: 0,
    errorValueTotalLength: 0,
    rootTransactionClasses: {
      landing: 0,
      health: 0,
      check: 0,
      evaluations: 0,
      other: 0,
    },
    rootTransactionsWithEvaluationId: 0,
    rootTransactionsWithQueryDelimiter: 0,
  };
  const spanCounts = [];
  for (const trace of tracesFound) {
    if (trace?.traceId) {
      inventory.traceIdEntries += 1;
    }
    increment(inventory.rootSpanNameCounts, String(trace?.rootSpanName ?? "missing"));
    for (const service of trace?.services ?? []) {
      increment(inventory.serviceNameCounts, String(service));
    }
    const errorValues = Array.isArray(trace?.errors) ? trace.errors : [];
    if (errorValues.length > 0) {
      inventory.entriesWithErrors += 1;
      inventory.errorValuesTotal += errorValues.length;
      for (const errorValue of errorValues) {
        const length = String(errorValue ?? "").length;
        inventory.errorValueMaxLength = Math.max(inventory.errorValueMaxLength, length);
        inventory.errorValueTotalLength += length;
      }
    }
    const spans = Number(trace?.spans ?? 0);
    if (Number.isFinite(spans) && spans > 0) {
      spanCounts.push(spans);
      inventory.spansTotal += spans;
    }
    const transaction = String(trace?.rootTransactionName ?? "");
    if (evaluationId && transaction.includes(evaluationId)) {
      inventory.rootTransactionsWithEvaluationId += 1;
    }
    if (transaction.includes("?")) {
      inventory.rootTransactionsWithQueryDelimiter += 1;
    }
    if (transaction === `GET ${baseUrl}/`) {
      inventory.rootTransactionClasses.landing += 1;
    } else if (transaction.startsWith(`GET ${baseUrl}/v1/health`)) {
      inventory.rootTransactionClasses.health += 1;
    } else if (transaction.startsWith(`POST ${baseUrl}/v1/check`)) {
      inventory.rootTransactionClasses.check += 1;
    } else if (transaction.includes(`${baseUrl}/v1/evaluations`)) {
      inventory.rootTransactionClasses.evaluations += 1;
    } else {
      inventory.rootTransactionClasses.other += 1;
    }
  }
  if (spanCounts.length > 0) {
    inventory.minSpans = Math.min(...spanCounts);
    inventory.maxSpans = Math.max(...spanCounts);
  }
  inventory.rootSpanNameCounts = sortObject(inventory.rootSpanNameCounts);
  inventory.serviceNameCounts = sortObject(inventory.serviceNameCounts);
  return inventory;
}

function verifyObservability(snapshot) {
  if (!snapshot) {
    addFailure("observability snapshot is missing");
    return;
  }
  if (!scanIsClean(snapshot.events.scan)) {
    addFailure(
      "workers invocation-log events exposed plaintext, tenant, query-token, or secret material",
    );
  }
  if (!scanIsClean(snapshot.traces.scan)) {
    addFailure("workers trace list exposed plaintext, tenant, query-token, or secret material");
  }
  if (!scanIsClean(snapshot.traceSummaries.scan)) {
    addFailure(
      "workers slow-trace summaries exposed plaintext, tenant, query-token, or secret material",
    );
  }
  if (!snapshot.ingestion.ready) {
    addFailure("controlled traffic was not fully visible in workers observability ingestion");
  }
  if (snapshot.events.inventory.routing.urlQueryDelimiterEvents !== 0) {
    addFailure(
      "invocation-log request URLs retained query-string material despite redactQueryString",
    );
  }
  if (snapshot.traces.inventory.rootTransactionsWithQueryDelimiter !== 0) {
    addFailure(
      "trace root transaction names retained query-string material despite redactQueryString",
    );
  }
  if (snapshot.events.inventory.redaction.cookie.nonEmptyUnredactedEvents !== 0) {
    addFailure("cookie header was present in invocation logs without platform redaction");
  }
  if (snapshot.events.inventory.redaction.accessJwtAssertion.nonEmptyUnredactedEvents !== 0) {
    addFailure(
      "Access JWT assertion header was present in invocation logs without platform redaction",
    );
  }
  if (snapshot.events.inventory.requestIdentity.accessClientIdHeaderEvents !== 0) {
    addFailure("CF-Access-Client-Id reached persisted worker invocation metadata");
  }
  if (snapshot.events.inventory.requestIdentity.accessClientSecretHeaderEvents !== 0) {
    addFailure("CF-Access-Client-Secret reached persisted worker invocation metadata");
  }

  const values = snapshot.targetedValues ?? {};
  for (const [id, result] of Object.entries(values)) {
    if (!scanIsClean(result.scan)) {
      addFailure(
        `telemetry values audit for ${id} exposed plaintext, tenant, query-token, or secret material`,
      );
    }
  }
  if (
    (values.cookieHeader?.redactedValues ?? 0) < 1 ||
    values.cookieHeader?.nonEmptyUnredactedValues !== 0
  ) {
    addFailure("targeted values audit did not confirm cookie header platform redaction");
  }
  if (
    (values.accessJwtHeader?.redactedValues ?? 0) < 1 ||
    values.accessJwtHeader?.nonEmptyUnredactedValues !== 0
  ) {
    addFailure("targeted values audit did not confirm Access JWT header platform redaction");
  }
  if (values.accessClientIdHeader?.nonEmptyUnredactedValues !== 0) {
    addFailure("targeted values audit observed a non-empty CF-Access-Client-Id header");
  }
  if (values.accessClientSecretHeader?.nonEmptyUnredactedValues !== 0) {
    addFailure("targeted values audit observed a non-empty CF-Access-Client-Secret header");
  }
  if ((values.connectingIpHeader?.nonEmptyUnredactedValues ?? 0) < 1) {
    addFailure(
      "targeted values audit did not confirm persisted client IP metadata for the controlled window",
    );
  }
  if ((values.userAgentHeader?.nonEmptyUnredactedValues ?? 0) < 1) {
    addFailure(
      "targeted values audit did not confirm persisted user-agent metadata for the controlled window",
    );
  }
  if ((values.requestUrl?.devHostValues ?? 0) < 1) {
    addFailure("targeted values audit did not find controlled-worker request URL metadata");
  }
  if (values.requestUrl?.queryDelimiterValues !== 0) {
    addFailure("targeted values audit observed query-string material in persisted request URLs");
  }
  if ((values.requestUrl?.evaluationIdValues ?? 0) < 1) {
    addFailure(
      "targeted values audit did not confirm evaluation-id URL path metadata for the controlled window",
    );
  }
}

function makeCanaryPlaintext(kind) {
  const token = `${kind}-${runId}`;
  let text =
    `das ist ein kontrollierter observability privacy canary ${token}. ` +
    `dieser synthetische satz prueft nur persistierte telemetrie und gehoert nicht zu einem kundenkorpus. ` +
    `weitere kontrollierte woerter machen den kanal eindeutig laenger als jede erlaubte beweisstelle`;
  while (text.length < 360) {
    text += " mit weiterem kontrolliertem nebensatz";
  }
  return `${text}.`;
}

function makePrivacyNeedle(phaseName, plaintext, canaryToken) {
  return {
    plaintext,
    encodedPlaintext: formEncode(plaintext),
    canaryToken,
    publicFacts: {
      phaseName,
      plaintextSha256: sha256Hex(plaintext),
      plaintextLength: plaintext.length,
      canaryTokenSha256: sha256Hex(canaryToken),
      canaryTokenLength: canaryToken.length,
    },
  };
}

function needleSetFor(needle) {
  return {
    plaintexts: [needle.plaintext],
    encodedPlaintexts: [needle.encodedPlaintext],
    canaryTokens: [needle.canaryToken],
    tenants: [],
    queryTokens: [],
    secrets: [],
  };
}

function combinedNeedleSet() {
  return {
    plaintexts: privacyNeedles.map((needle) => needle.plaintext),
    encodedPlaintexts: privacyNeedles.map((needle) => needle.encodedPlaintext),
    canaryTokens: privacyNeedles.map((needle) => needle.canaryToken),
    tenants: [tenantSync, tenantEvaluation],
    queryTokens: controlledQueryToken ? [controlledQueryToken] : [],
    secrets: secretNeedles.map((needle) => needle.value),
  };
}

function scanContent(surface, content, needleSet) {
  return {
    surface,
    bytes: Buffer.byteLength(content),
    exactPlaintextHits: countAny(content, needleSet.plaintexts ?? []),
    formEncodedPlaintextHits: countAny(content, needleSet.encodedPlaintexts ?? []),
    canaryTokenHits: countAny(content, needleSet.canaryTokens ?? []),
    tenantHits: countAny(content, needleSet.tenants ?? []),
    queryTokenHits: countAny(content, needleSet.queryTokens ?? []),
    secretHits: countAny(content, needleSet.secrets ?? []),
  };
}

function scanIsClean(scan) {
  return (
    scan &&
    scan.exactPlaintextHits === 0 &&
    scan.formEncodedPlaintextHits === 0 &&
    scan.canaryTokenHits === 0 &&
    scan.tenantHits === 0 &&
    scan.queryTokenHits === 0 &&
    scan.secretHits === 0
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

function queryStatistics(parsed) {
  return {
    rowsRead: parsed.statistics?.rows_read,
    bytesRead: parsed.statistics?.bytes_read,
    elapsed: parsed.statistics?.elapsed,
  };
}

function emptyRedactionCounter() {
  return {
    events: 0,
    redactedEvents: 0,
    emptyEvents: 0,
    nonEmptyUnredactedEvents: 0,
  };
}

function updateRedactionCounter(counter, value) {
  if (value === undefined) {
    return;
  }
  counter.events += 1;
  if (value === "REDACTED") {
    counter.redactedEvents += 1;
  } else if (value === "") {
    counter.emptyEvents += 1;
  } else {
    counter.nonEmptyUnredactedEvents += 1;
  }
}

function flattenObject(value, prefix) {
  const rows = [];
  for (const [key, child] of Object.entries(value ?? {})) {
    const path = `${prefix}.${key}`;
    if (child && typeof child === "object" && !Array.isArray(child)) {
      rows.push(...flattenObject(child, path));
    } else {
      rows.push([path, child]);
    }
  }
  return rows;
}

function countBy(values) {
  const counts = {};
  for (const value of values) {
    increment(counts, String(value));
  }
  return sortObject(counts);
}

function increment(object, key) {
  object[key] = (object[key] ?? 0) + 1;
}

function sortInventory(inventory) {
  return {
    ...inventory,
    eventTypes: sortObject(inventory.eventTypes),
    origins: sortObject(inventory.origins),
    headerPresence: sortObject(inventory.headerPresence),
    cfFieldPresence: sortObject(inventory.cfFieldPresence),
    methodCounts: sortObject(inventory.methodCounts),
    responseStatusCounts: sortObject(inventory.responseStatusCounts),
    rpcMethodCounts: sortObject(inventory.rpcMethodCounts),
    workflowNameCounts: sortObject(inventory.workflowNameCounts),
  };
}

function sortObject(object) {
  return Object.fromEntries(
    Object.entries(object).sort(([left], [right]) => left.localeCompare(right)),
  );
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

function cfRaw(args) {
  const result = spawnSync(
    process.platform === "win32" ? "pnpm.cmd" : "pnpm",
    ["--dir", "packages/worker", "exec", "cf", ...args],
    {
      cwd: root,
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

function redactSensitive(text) {
  let output = String(text ?? "");
  for (const value of [
    ...privacyNeedles.map((needle) => needle.plaintext),
    ...privacyNeedles.map((needle) => needle.encodedPlaintext),
    ...privacyNeedles.map((needle) => needle.canaryToken),
    tenantSync,
    tenantEvaluation,
    `ltobs-query-${runId}`,
    ...secretNeedles.map((entry) => entry.value),
  ]) {
    output = output.split(value).join("<redacted>");
  }
  return output.slice(0, 300);
}

function addFailure(message) {
  failures.push(redactSensitive(message));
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

function formEncode(value) {
  return new URLSearchParams({ value }).toString().slice("value=".length);
}

function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function writeReport(path, report) {
  const output = resolve(path);
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  chmodSync(output, 0o600);
}

function parseArgs(args) {
  const result = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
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
