#!/usr/bin/env node
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const options = parseArgs(process.argv.slice(2));
if (!options.baseUrl || !options.input || !options.output) {
  console.error(
    "Usage: node scripts/run-evaluation-measurement.mjs --base-url <url> --input <create-request.json> --output <summary.json> [--token-env <path>] [--timeout-minutes <n>] [--poll-interval-seconds <n>] [--transport inline|artifact]",
  );
  process.exit(2);
}

const timeoutMinutes = numberOption(options.timeoutMinutes, 240, "--timeout-minutes");
const pollIntervalSeconds = numberOption(options.pollIntervalSeconds, 5, "--poll-interval-seconds");
const transport = options.transport ?? "inline";
if (!["inline", "artifact"].includes(transport)) {
  throw new Error("--transport must be inline or artifact");
}
const inputBytes = readFileSync(options.input);
const inputDigest = `sha256:${createHash("sha256").update(inputBytes).digest("hex")}`;
const { evaluationCreateRequestSchema, evaluationInputArtifactCreateRequestSchema } = await import(
  new URL("../packages/language-tools/dist/index.js", import.meta.url)
);
const parsed = evaluationCreateRequestSchema.safeParse(JSON.parse(inputBytes.toString("utf8")));
if (!parsed.success) {
  throw new Error(
    `input does not match evaluationCreateRequestSchema: ${JSON.stringify(parsed.error.issues.slice(0, 5))}`,
  );
}

const defaultTokenEnv = fileURLToPath(
  new URL("../artifacts/provisioning/dev-service-token.env", import.meta.url),
);
const credentials = readAccessCredentials(options.tokenEnv ?? defaultTokenEnv);
const baseUrl = options.baseUrl.replace(/\/+$/, "");
const headers = {
  "content-type": "application/json",
  "user-agent": "language-tools-measurement-runner/0.1.0",
  ...(credentials
    ? {
        "CF-Access-Client-Id": credentials.clientId,
        "CF-Access-Client-Secret": credentials.clientSecret,
      }
    : {}),
};

const started = Date.now();
const events = [];
let createBody = inputBytes;
let artifact;
if (transport === "artifact") {
  if (!parsed.data.inputBundle) {
    throw new Error("--transport artifact requires an inline inputBundle in the input file");
  }
  const artifactRequest = stripUndefined({
    schema: "language-tools/evaluation-input-artifact-create@1",
    tenantNamespace: parsed.data.tenantNamespace,
    inputBundle: parsed.data.inputBundle,
    client: parsed.data.client,
    idempotencyKey: parsed.data.idempotencyKey,
  });
  const artifactParsed = evaluationInputArtifactCreateRequestSchema.safeParse(artifactRequest);
  if (!artifactParsed.success) {
    throw new Error(
      `derived artifact request does not match its schema: ${JSON.stringify(artifactParsed.error.issues.slice(0, 5))}`,
    );
  }
  const artifactBytes = new TextEncoder().encode(JSON.stringify(artifactParsed.data));
  record("artifact-create-start", { bytes: artifactBytes.byteLength });
  artifact = await fetchJson(`${baseUrl}/v1/evaluation-input-artifacts`, {
    method: "POST",
    headers,
    body: artifactBytes,
    timeoutMs: 120_000,
  });
  record("artifact-created", {
    artifactId: artifact.artifactId,
    expiresAt: artifact.expiresAt,
    inputBundleRef: artifact.inputBundleRef,
    counts: artifact.counts,
  });
  createBody = new TextEncoder().encode(
    JSON.stringify(
      evaluationCreateRequestSchema.parse(
        stripUndefined({
          schema: parsed.data.schema,
          tenantNamespace: parsed.data.tenantNamespace,
          detailLevel: parsed.data.detailLevel,
          inputBundleRef: artifact.inputBundleRef,
          client: parsed.data.client,
          idempotencyKey: parsed.data.idempotencyKey,
        }),
      ),
    ),
  );
}
record("create-start", {
  bytes: createBody.byteLength,
  inputDigest,
  transport,
  ...(artifact ? { artifactId: artifact.artifactId } : {}),
});
const created = await fetchJson(`${baseUrl}/v1/evaluations`, {
  method: "POST",
  headers,
  body: createBody,
  timeoutMs: 120_000,
});
record("created", {
  evaluationId: created.evaluationId,
  status: created.status,
  inputDigests: created.inputDigests,
});

let final;
let lastStatus;
const deadline = started + timeoutMinutes * 60_000;
while (Date.now() < deadline) {
  const current = await fetchJson(created.statusUrl, {
    headers: withoutContentType(headers),
    timeoutMs: 30_000,
  });
  if (current.status !== lastStatus) {
    record("status", { status: current.status });
    lastStatus = current.status;
  }
  if (["succeeded", "failed", "cancelled"].includes(current.status)) {
    final = current;
    break;
  }
  await sleep(pollIntervalSeconds * 1000);
}
if (!final) {
  throw new Error(`timed out after ${timeoutMinutes} minutes waiting for ${created.evaluationId}`);
}

const summary = summarize(final, events, inputDigest);
record("summary-written", { output: options.output });
mkdirSync(dirname(options.output), { recursive: true });
writeFileSync(options.output, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
chmodSync(options.output, 0o600);
console.log(`${JSON.stringify({ events, summary }, null, 2)}\n`);
if (final.status !== "succeeded") {
  process.exit(3);
}

function summarize(final, events, inputDigest) {
  const evidence = final.evidence ?? {};
  const cache = { ...(evidence.cache ?? {}) };
  delete cache.artifactIds;
  const findings = evidence.findings ?? [];
  const findingsByLanguage = countBy(findings, (finding) => finding.lang ?? "unknown");
  const findingsByRule = countBy(findings, (finding) => finding.finding?.rule?.id ?? "unknown");
  const coverageViolations = evidence.coverage?.violations ?? [];
  return {
    schema: "language-tools/evaluation-measurement-summary@1",
    measuredAt: new Date().toISOString(),
    transport,
    artifact: artifact
      ? {
          artifactId: artifact.artifactId,
          expiresAt: artifact.expiresAt,
          inputBundleRef: artifact.inputBundleRef,
          counts: artifact.counts,
          inputBytes: artifact.inputBytes,
        }
      : undefined,
    evaluationId: final.evaluationId,
    status: final.status,
    createdAt: final.createdAt,
    completedAt: final.completedAt,
    elapsedSeconds:
      final.createdAt && final.completedAt
        ? (Date.parse(final.completedAt) - Date.parse(final.createdAt)) / 1000
        : undefined,
    inputDigest,
    measuredElapsedSeconds: (Date.now() - started) / 1000,
    inputDigests: final.inputDigests,
    evidenceRef: final.evidenceRef,
    verdict: evidence.verdict,
    cache,
    counts: {
      coverageFacts: evidence.coverage?.facts?.length ?? 0,
      coverageViolations: coverageViolations.length,
      findings: findings.length,
      suppressedFindings: evidence.baselineDiff?.counts?.suppressedFindings ?? 0,
      newFindings: evidence.baselineDiff?.counts?.newFindings ?? 0,
      staleBaselineEntries: evidence.baselineDiff?.counts?.staleBaselineEntries ?? 0,
    },
    findingsByLanguage,
    topFindingRules: Object.entries(findingsByRule)
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
      .slice(0, 20)
      .map(([ruleId, count]) => ({ ruleId, count })),
    coverageViolationsByRule: countBy(
      coverageViolations,
      (violation) => violation.coverageRule ?? "unknown",
    ),
    error: final.error ?? null,
    events,
  };
}

function stripUndefined(value) {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
}

function countBy(values, keyOf) {
  const result = {};
  for (const value of values) {
    const key = keyOf(value);
    result[key] = (result[key] ?? 0) + 1;
  }
  return Object.fromEntries(
    Object.entries(result).sort(([left], [right]) => left.localeCompare(right)),
  );
}

async function fetchJson(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  try {
    const response = await fetch(url, {
      method: options.method ?? "GET",
      headers: options.headers,
      body: options.body,
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} from ${url}: ${text.slice(0, 1000)}`);
    }
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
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

function record(event, data) {
  const entry = {
    event,
    at: new Date().toISOString(),
    elapsedSeconds: (Date.now() - started) / 1000,
    ...data,
  };
  events.push(entry);
  console.error(JSON.stringify(entry));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseArgs(args) {
  const result = {};
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    if (!key.startsWith("--")) {
      throw new Error(`unexpected positional argument: ${key}`);
    }
    const name = key.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    const value = args[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`missing value for ${key}`);
    }
    result[name] = value;
    index += 1;
  }
  return result;
}
