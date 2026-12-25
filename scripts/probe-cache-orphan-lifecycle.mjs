#!/usr/bin/env node
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";

const { CAPABILITY_REVISION, LanguageToolsClient, capabilitiesResponseSchema } = await import(
  new URL("../packages/language-tools/dist/index.js", import.meta.url)
);

const SEGMENT_CACHE_ARTIFACT_SCHEMA = "language-tools/segment-analysis-cache@2";
const CHUNK_CACHE_ARTIFACT_SCHEMA = "language-tools/chunk-analysis-cache@1";

const rawArgs = process.argv.slice(2);
const options = parseArgs(rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs);
if (!options.bucketName || !options.output) {
  if (!options.cleanupFixture) {
    console.error(
      "Usage: node scripts/probe-cache-orphan-lifecycle.mjs --bucket-name <bucket> --output <report.json> " +
        "[--base-url <url>] [--token-env <path>] [--fixture-tenant-digest <64-hex>] [--audit-only] [--cleanup-fixture]",
    );
    process.exit(2);
  }
}

const tenantDigest =
  options.fixtureTenantDigest ??
  `sha256:${createHash("sha256").update("language-tools/cache-orphan-lifecycle-probe@1").digest("hex")}`.slice(
    7,
  );
if (!/^[a-f0-9]{64}$/.test(tenantDigest)) {
  throw new Error("fixture tenant digest must be 64 lowercase hex characters");
}

const fixturePrefix = `cache/v1/tenants/${tenantDigest}/`;
const fixtures = [
  {
    id: "current",
    kind: "segments",
    cacheKeyDigest: sha256Hex(`current\0${tenantDigest}`),
    schema: SEGMENT_CACHE_ARTIFACT_SCHEMA,
    capabilityRevision: CAPABILITY_REVISION,
    body: undefined,
  },
  {
    id: "capability-drift",
    kind: "segments",
    cacheKeyDigest: sha256Hex(`capability-drift\0${tenantDigest}`),
    schema: SEGMENT_CACHE_ARTIFACT_SCHEMA,
    capabilityRevision: "cache-orphan-probe-old",
    body: undefined,
  },
  {
    id: "schema-drift",
    kind: "segments",
    cacheKeyDigest: sha256Hex(`schema-drift\0${tenantDigest}`),
    schema: "language-tools/segment-analysis-cache@1",
    capabilityRevision: CAPABILITY_REVISION,
    body: undefined,
  },
  {
    id: "malformed",
    kind: "segments",
    cacheKeyDigest: sha256Hex(`malformed\0${tenantDigest}`),
    schema: SEGMENT_CACHE_ARTIFACT_SCHEMA,
    capabilityRevision: CAPABILITY_REVISION,
    body: "{not-json",
  },
  {
    id: "fresh-orphan",
    kind: "chunks",
    cacheKeyDigest: sha256Hex(`fresh-orphan\0${tenantDigest}`),
    schema: CHUNK_CACHE_ARTIFACT_SCHEMA,
    capabilityRevision: "cache-orphan-probe-old",
    body: undefined,
  },
];

for (const fixture of fixtures) {
  if (fixture.body !== undefined) {
    continue;
  }
  fixture.body = JSON.stringify({
    schema: fixture.schema,
    cacheKeyDigest: fixture.cacheKeyDigest,
    keyInputs: {
      tenantDigest,
      capabilityRevision: fixture.capabilityRevision,
    },
  });
}

if (options.cleanupFixture) {
  const currentKey = objectKey(fixtures[0]);
  await cf(["r2", "objects", "delete", currentKey, "--bucket-name", options.bucketName, "--force"]);
  console.log(JSON.stringify({ cleanedFixtureKey: currentKey }, null, 2));
  process.exit(0);
}

let capabilityRevision = CAPABILITY_REVISION;
if (options.baseUrl) {
  const credentials = await readAccessCredentials(
    options.tokenEnv ?? join(root(), "artifacts/provisioning/dev-service-token.env"),
  );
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
  const capabilities = capabilitiesResponseSchema.parse(await client.capabilities());
  capabilityRevision = capabilities.capabilityRevision;
}

if (!options.auditOnly) {
  const tempDir = await mkdtemp(join(tmpdir(), "lt-cache-orphan-"));
  try {
    for (const fixture of fixtures) {
      const bodyPath = join(tempDir, `${fixture.id}.json`);
      await writeFile(bodyPath, fixture.body, "utf8");
      await cf([
        "r2",
        "objects",
        "put",
        objectKey(fixture),
        "--bucket-name",
        options.bucketName,
        "--content-type",
        "application/json; charset=utf-8",
        "--file",
        bodyPath,
      ]);
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

const before = await auditFixture();
const report = {
  schema: "language-tools/cache-orphan-lifecycle-probe@1",
  generatedAt: new Date().toISOString(),
  bucketName: options.bucketName,
  fixtureTenantDigest: tenantDigest,
  fixturePrefix,
  targetCapabilityRevision: capabilityRevision,
  fixtures: fixtures.map((fixture) => ({
    id: fixture.id,
    key: objectKey(fixture),
    artifactKind: fixture.kind,
    artifactSchema: fixture.schema,
    capabilityRevision: fixture.capabilityRevision,
    expectedClass:
      fixture.id === "current"
        ? "current"
        : fixture.id === "schema-drift"
          ? "orphan-schema-drift"
          : fixture.id === "malformed"
            ? "orphan-malformed-body"
            : "orphan-capability-drift",
  })),
  before,
  note: "The fixture tenant is isolated by digest. Current object is preserved; malformed/capability/schema-drift objects are unreachable by construction.",
};

await mkdirAndWrite(options.output, report);
console.log(JSON.stringify({ outputPath: resolve(options.output), before }, null, 2));

async function auditFixture() {
  const listed = await cfJson([
    "r2",
    "objects",
    "list",
    "--bucket-name",
    options.bucketName,
    "--prefix",
    fixturePrefix,
    "--per-page",
    "1000",
  ]);
  const objects = Array.isArray(listed) ? listed : (listed.objects ?? []);
  const entries = [];
  for (const object of objects) {
    let bodyText;
    try {
      bodyText = await cfRaw([
        "r2",
        "objects",
        "get",
        object.key,
        "--bucket-name",
        options.bucketName,
        "--text",
      ]);
    } catch {
      bodyText = undefined;
    }
    entries.push({
      key: object.key,
      bytes: object.size,
      uploaded: object.uploaded ?? object.last_modified,
      classification: classify(object.key, bodyText),
    });
  }
  return {
    objects: entries.length,
    bytes: entries.reduce((sum, entry) => sum + entry.bytes, 0),
    current: entries.filter((entry) => entry.classification === "current").length,
    orphan: entries.filter((entry) => entry.classification.startsWith("orphan-")).length,
    unknown: entries.filter((entry) => entry.classification === "unknown").length,
    entries,
  };
}

function classify(key, bodyText) {
  const keyMatch =
    /^cache\/v1\/tenants\/([a-f0-9]{64})\/(segments|chunks)\/([a-f0-9]{64})\.json$/.exec(key);
  if (!keyMatch) {
    return "unknown";
  }
  const [, objectTenantDigest, artifactKind, objectCacheKeyDigest] = keyMatch;
  if (bodyText === undefined) {
    return "unknown";
  }
  let parsed;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return "orphan-malformed-body";
  }
  if (
    parsed?.schema !==
    (artifactKind === "segments" ? SEGMENT_CACHE_ARTIFACT_SCHEMA : CHUNK_CACHE_ARTIFACT_SCHEMA)
  ) {
    return "orphan-schema-drift";
  }
  if (parsed?.keyInputs?.capabilityRevision !== capabilityRevision) {
    return "orphan-capability-drift";
  }
  if (
    parsed?.cacheKeyDigest !== objectCacheKeyDigest ||
    parsed?.keyInputs?.tenantDigest !== objectTenantDigest
  ) {
    return "orphan-key-input-mismatch";
  }
  return "current";
}

function objectKey(fixture) {
  return `cache/v1/tenants/${tenantDigest}/${fixture.kind}/${fixture.cacheKeyDigest}.json`;
}

function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

function root() {
  return new URL("..", import.meta.url).pathname;
}

function parseArgs(args) {
  const values = new Map();
  const booleanFlags = new Set(["audit-only", "cleanup-fixture"]);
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

async function mkdirAndWrite(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await chmod(path, 0o600);
}

function cf(args) {
  const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  const result = spawnSync(
    pnpm,
    ["--dir", join(root(), "packages/worker"), "exec", "cf", ...args],
    {
      cwd: root(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  if (result.status !== 0) {
    throw new Error(`cf ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

function cfRaw(args) {
  return cf(args).trim();
}

function cfJson(args) {
  return JSON.parse(cfRaw(args));
}
