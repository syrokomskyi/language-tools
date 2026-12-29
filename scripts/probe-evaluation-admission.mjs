#!/usr/bin/env node
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const options = parseArgs(process.argv.slice(2));
if (!options.baseUrl || !options.output) {
  console.error(
    "Usage: node scripts/probe-evaluation-admission.mjs --base-url <url> --output <summary.json> [--token-env <path>] [--tenant <namespace>] [--timeout-minutes <n>]",
  );
  process.exit(2);
}

const timeoutMinutes = numberOption(options.timeoutMinutes, 10, "--timeout-minutes");
const runId = crypto.randomUUID();
const tenantNamespace = options.tenant ?? "language-tools-admission-probe";
const baseUrl = options.baseUrl.replace(/\/+$/, "");
const defaultTokenEnv = fileURLToPath(
  new URL("../artifacts/provisioning/dev-service-token.env", import.meta.url),
);
const credentials = readAccessCredentials(options.tokenEnv ?? defaultTokenEnv);
const headers = {
  "content-type": "application/json",
  "user-agent": "language-tools-admission-probe/0.1.0",
  ...(credentials
    ? {
        "CF-Access-Client-Id": credentials.clientId,
        "CF-Access-Client-Secret": credentials.clientSecret,
      }
    : {}),
};

const {
  checkRequestSchema,
  evaluationCreateRequestSchema,
  evaluationInputArtifactCreateRequestSchema,
} = await import(new URL("../packages/language-tools/dist/index.js", import.meta.url));

const inputBundle = {
  schema: "language-tools/input-bundle@2",
  bundleRevision: `admission-probe-${runId}`,
  tenantNamespace,
  createdAt: new Date().toISOString(),
  corpus: {
    schema: "language-tools/admission-probe-corpus@1",
    documents: [
      {
        documentId: "doc-admission",
        unitRegistryRevision: "admission-probe-registry-2",
        lang: "de",
        units: [
          {
            unitId: "u1",
            text: "das ist ein admission test.",
            unitKind: "sentence",
            analysisProfile: "prose",
          },
          {
            unitId: "u2",
            text: "dieser satz prueft die warteschlange.",
            unitKind: "sentence",
            analysisProfile: "prose",
          },
          {
            unitId: "u3",
            text: "ein weiterer kleiner test folgt.",
            unitKind: "sentence",
            analysisProfile: "prose",
          },
          {
            unitId: "u4",
            text: "das backend bleibt begrenzt.",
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
    revision: "admission-probe-editorial-1",
  },
};

const events = [];
const failures = [];
let artifact;
let rejectedCreate;
let inlineRejectedCreate;
let idempotentReplay;
let artifactEvaluationCreate;
let initialCreates;
let interactiveSaturation;

try {
  const artifactRequest = evaluationInputArtifactCreateRequestSchema.parse({
    schema: "language-tools/evaluation-input-artifact-create@2",
    tenantNamespace,
    inputBundle,
    client: { name: "language-tools-admission-probe", version: "0.1.0" },
    idempotencyKey: `admission-artifact-${runId}`,
  });
  record("artifact-create-start");
  const artifactResponse = await postJson("/v1/evaluation-input-artifacts", artifactRequest);
  if (![200, 201].includes(artifactResponse.status)) {
    throw new Error(
      `artifact upload failed with HTTP ${artifactResponse.status}: ${JSON.stringify(artifactResponse.body).slice(0, 500)}`,
    );
  }
  artifact = artifactResponse.body;
  record("artifact-created", { artifactId: artifact.artifactId });

  initialCreates = await Promise.all(
    ["a", "b"].map(async (label) => {
      const request = createInlineRequest(label);
      const response = await postJson("/v1/evaluations", request);
      return { label, request, response };
    }),
  );
  for (const created of initialCreates) {
    record("inline-create-result", {
      label: created.label,
      status: created.response.status,
      evaluationId: created.response.body?.evaluationId,
      code: created.response.body?.error?.code,
    });
    if (created.response.status !== 202) {
      failures.push(
        `initial inline evaluation ${created.label} returned HTTP ${created.response.status}`,
      );
    }
  }

  if (initialCreates.every((created) => created.response.status === 202)) {
    const replayResponse = await postJson("/v1/evaluations", initialCreates[0].request);
    idempotentReplay = {
      status: replayResponse.status,
      body: replayResponse.body,
    };
    record("idempotent-replay-result", {
      status: replayResponse.status,
      evaluationId: replayResponse.body?.evaluationId,
      code: replayResponse.body?.error?.code,
    });
    if (
      replayResponse.status !== 200 ||
      replayResponse.body?.evaluationId !== initialCreates[0].response.body?.evaluationId
    ) {
      failures.push("exact idempotent replay under admission pressure did not return HTTP 200");
    }

    const artifactEvaluationRequest = createArtifactRequest("c");
    const rejectionResponse = await postJson("/v1/evaluations", artifactEvaluationRequest);
    rejectedCreate = {
      status: rejectionResponse.status,
      body: rejectionResponse.body,
    };
    record("admission-rejection-result", {
      status: rejectionResponse.status,
      code: rejectionResponse.body?.error?.code,
      details: rejectionResponse.body?.error?.details,
    });
    if (
      rejectionResponse.status !== 429 ||
      rejectionResponse.body?.error?.code !== "rate_limited" ||
      rejectionResponse.body?.error?.details?.limit !== "maxInflightEvaluationsPerTenant"
    ) {
      failures.push(
        "third inflight evaluation was not rejected as typed tenant admission saturation",
      );
    }

    const inlineRejectionResponse = await postJson(
      "/v1/evaluations",
      createInlineRequest("rejected"),
    );
    inlineRejectedCreate = {
      status: inlineRejectionResponse.status,
      body: inlineRejectionResponse.body,
    };
    record("inline-admission-rejection-result", {
      status: inlineRejectionResponse.status,
      code: inlineRejectionResponse.body?.error?.code,
      details: inlineRejectionResponse.body?.error?.details,
    });
    if (
      inlineRejectionResponse.status !== 429 ||
      inlineRejectionResponse.body?.error?.code !== "rate_limited"
    ) {
      failures.push("rejected inline evaluation did not fail as typed admission saturation");
    }

    const initialIds = initialCreates.map((created) => created.response.body);
    const firstTerminal = await waitForFirstTerminal(initialIds);
    record("first-initial-terminal", {
      evaluationId: firstTerminal.evaluationId,
      status: firstTerminal.status,
    });

    const retryResponse = await postJson("/v1/evaluations", createArtifactRequest("c"));
    artifactEvaluationCreate = {
      status: retryResponse.status,
      body: retryResponse.body,
    };
    record("artifact-create-after-capacity", {
      status: retryResponse.status,
      evaluationId: retryResponse.body?.evaluationId,
      code: retryResponse.body?.error?.code,
    });
    if (retryResponse.status !== 202) {
      failures.push(
        `artifact reference reuse after capacity returned HTTP ${retryResponse.status}`,
      );
    }
  }
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
}

const terminalEvaluations = [];
const allCreated = [
  ...(initialCreates ?? []).map((created) => created.response.body),
  ...(artifactEvaluationCreate?.status === 202 ? [artifactEvaluationCreate.body] : []),
].filter((value) => value?.evaluationId && value?.statusUrl);
for (const created of allCreated) {
  terminalEvaluations.push(await waitForTerminal(created));
}

const serialization = analyzeSerialization(terminalEvaluations);
if (terminalEvaluations.length >= 2 && serialization.nonOverlapping !== true) {
  failures.push("terminal evaluation execution intervals overlapped");
}
if (terminalEvaluations.some((evaluation) => evaluation.status !== "succeeded")) {
  failures.push("at least one admitted evaluation did not succeed");
}

try {
  interactiveSaturation = await probeInteractiveSaturation();
  record("interactive-saturation-result", interactiveSaturation.counts);
  if (interactiveSaturation.counts.rateLimited === 0) {
    failures.push("interactive burst did not expose typed backend saturation");
  }
  if (interactiveSaturation.counts.succeeded === 0) {
    failures.push("interactive burst did not include a successful control check");
  }
  if (interactiveSaturation.counts.unexpected !== 0) {
    failures.push("interactive burst returned unexpected non-saturation errors");
  }
} catch (error) {
  failures.push(
    `interactive saturation probe failed: ${error instanceof Error ? error.message : String(error)}`,
  );
}

const summary = {
  schema: "language-tools/evaluation-admission-probe@2",
  measuredAt: new Date().toISOString(),
  target: {
    baseUrl,
    authConfigured: Boolean(credentials),
    tenantNamespace,
  },
  runId,
  artifact: artifact
    ? {
        artifactId: artifact.artifactId,
        inputBundleRef: artifact.inputBundleRef,
        counts: artifact.counts,
        inputBytes: artifact.inputBytes,
      }
    : undefined,
  admissionRejection: rejectedCreate
    ? {
        status: rejectedCreate.status,
        code: rejectedCreate.body?.error?.code,
        retryable: rejectedCreate.body?.error?.retryable,
        details: rejectedCreate.body?.error?.details,
      }
    : undefined,
  inlineAdmissionRejection: inlineRejectedCreate
    ? {
        status: inlineRejectedCreate.status,
        code: inlineRejectedCreate.body?.error?.code,
        retryable: inlineRejectedCreate.body?.error?.retryable,
        details: inlineRejectedCreate.body?.error?.details,
      }
    : undefined,
  idempotentReplay: idempotentReplay
    ? {
        status: idempotentReplay.status,
        evaluationId: idempotentReplay.body?.evaluationId,
        code: idempotentReplay.body?.error?.code,
      }
    : undefined,
  artifactReuseCreate: artifactEvaluationCreate
    ? {
        status: artifactEvaluationCreate.status,
        evaluationId: artifactEvaluationCreate.body?.evaluationId,
        code: artifactEvaluationCreate.body?.error?.code,
      }
    : undefined,
  evaluations: terminalEvaluations.map((evaluation) => ({
    evaluationId: evaluation.evaluationId,
    status: evaluation.status,
    createdAt: evaluation.createdAt,
    startedAt: evaluation.startedAt,
    completedAt: evaluation.completedAt,
    elapsedSeconds:
      evaluation.createdAt && evaluation.completedAt
        ? (Date.parse(evaluation.completedAt) - Date.parse(evaluation.createdAt)) / 1000
        : undefined,
  })),
  serialization,
  interactiveSaturation,
  outcome: failures.length === 0 ? "pass" : "fail",
  failures,
  events,
};

mkdirSync(dirname(options.output), { recursive: true });
writeFileSync(options.output, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
chmodSync(options.output, 0o600);
console.log(JSON.stringify({ output: options.output, summary }, null, 2));
if (failures.length > 0) {
  process.exit(3);
}

async function probeInteractiveSaturation() {
  const responses = await Promise.all(
    Array.from({ length: 8 }, async (_, checkIndex) => {
      const request = checkRequestSchema.parse({
        schema: "language-tools/check-request@2",
        tenantNamespace,
        documentId: `interactive-${runId}-${checkIndex}`,
        unitRegistryRevision: "admission-probe-registry-2",
        lang: "de",
        detailLevel: "minimal",
        units: Array.from({ length: 6 }, (_, unitIndex) => ({
          unitId: `u${unitIndex + 1}`,
          text: `das ist satz ${unitIndex + 1} der interaktiven probe ${runId} nummer ${checkIndex}.`,
          unitKind: "sentence",
          analysisProfile: "prose",
        })),
      });
      const response = await postJson("/v1/check", request);
      return {
        checkIndex,
        status: response.status,
        code: response.body?.error?.code,
        retryable: response.body?.error?.retryable,
        details: response.body?.error?.details,
        resultCount: Array.isArray(response.body?.results)
          ? response.body.results.length
          : undefined,
      };
    }),
  );
  const counts = {
    requests: responses.length,
    succeeded: responses.filter((response) => response.status === 200).length,
    rateLimited: responses.filter(
      (response) => response.status === 429 && response.code === "rate_limited",
    ).length,
    unexpected: responses.filter(
      (response) =>
        response.status !== 200 && !(response.status === 429 && response.code === "rate_limited"),
    ).length,
  };
  return {
    counts,
    responses: responses.map((response) => ({
      checkIndex: response.checkIndex,
      status: response.status,
      code: response.code,
      retryable: response.retryable,
      details: response.details,
      resultCount: response.resultCount,
    })),
  };
}

function createInlineRequest(label) {
  return evaluationCreateRequestSchema.parse({
    schema: "language-tools/evaluation-create@2",
    tenantNamespace,
    detailLevel: "minimal",
    inputBundle,
    client: { name: "language-tools-admission-probe", version: "0.1.0" },
    idempotencyKey: `admission-inline-${label}-${runId}`,
  });
}

function createArtifactRequest(label) {
  return evaluationCreateRequestSchema.parse({
    schema: "language-tools/evaluation-create@2",
    tenantNamespace,
    detailLevel: "minimal",
    inputBundleRef: artifact.inputBundleRef,
    client: { name: "language-tools-admission-probe", version: "0.1.0" },
    idempotencyKey: `admission-artifact-use-${label}-${runId}`,
  });
}

async function waitForFirstTerminal(createdValues) {
  const deadline = Date.now() + timeoutMinutes * 60_000;
  while (Date.now() < deadline) {
    const current = await Promise.all(
      createdValues.map(async (created) => ({
        created,
        result: await getJson(created.statusUrl),
      })),
    );
    const terminal = current.find(({ result }) =>
      ["succeeded", "failed", "cancelled"].includes(result.status),
    );
    if (terminal) {
      return { ...terminal.result, evaluationId: terminal.created.evaluationId };
    }
    await sleep(1_000);
  }
  throw new Error("timed out waiting for the first admitted evaluation to finish");
}

async function waitForTerminal(created) {
  const deadline = Date.now() + timeoutMinutes * 60_000;
  while (Date.now() < deadline) {
    const current = await getJson(created.statusUrl);
    if (["succeeded", "failed", "cancelled"].includes(current.status)) {
      return { ...current, evaluationId: created.evaluationId };
    }
    await sleep(2_000);
  }
  failures.push(`timed out waiting for evaluation ${created.evaluationId}`);
  return { evaluationId: created.evaluationId, status: "timeout" };
}

function analyzeSerialization(evaluations) {
  const timed = evaluations.filter(
    (evaluation) =>
      evaluation.startedAt && evaluation.completedAt && evaluation.status !== "timeout",
  );
  const pairs = [];
  for (let leftIndex = 0; leftIndex < timed.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < timed.length; rightIndex += 1) {
      const left = timed[leftIndex];
      const right = timed[rightIndex];
      const overlap =
        Date.parse(left.startedAt) < Date.parse(right.completedAt) &&
        Date.parse(right.startedAt) < Date.parse(left.completedAt);
      pairs.push({
        left: left.evaluationId,
        right: right.evaluationId,
        overlap,
      });
    }
  }
  return {
    timedEvaluationCount: timed.length,
    nonOverlapping: timed.length >= 2 ? pairs.every((pair) => !pair.overlap) : undefined,
    pairs,
  };
}

async function postJson(path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

async function getJson(url) {
  const response = await fetch(url, { headers: withoutContentType(headers) });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} while polling ${url}`);
  }
  return response.json();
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

function withoutContentType(headers) {
  const copy = { ...headers };
  delete copy["content-type"];
  return copy;
}

function numberOption(value, fallback, name) {
  if (value === undefined) {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive number`);
  }
  return parsed;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseArgs(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith("--")) {
      throw new Error(`unexpected positional argument: ${key}`);
    }
    const name = key.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    result[name] = argv[index + 1];
    index += 1;
  }
  return result;
}
