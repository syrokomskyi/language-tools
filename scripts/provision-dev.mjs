#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const workerDir = join(root, "packages/worker");
const provisioningDir = join(root, "artifacts", "provisioning");
const secretEnvPath = join(provisioningDir, "dev-service-token.env");
const workerSecretsPath = join(provisioningDir, "dev-worker-secrets.env");
const statePath = join(provisioningDir, "dev-access-state.json");
const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const ROTATION_GRACE_MS = 60 * 60 * 1000;

const config = {
  hostname: process.env.LANGUAGE_TOOLS_DEV_HOSTNAME ?? "dev.language.warpgogol.com",
  workerName: "language-tools-dev",
  appName: "language-tools-dev",
  policyName: "language-tools-dev-service-auth",
  tokenName: "language-tools-dev-consumer",
  tokenDuration: "8760h",
  tokenTags: {
    product: "language-tools",
    environment: "development",
  },
};

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const rotateSecret = args.includes("--rotate-secret");
const noDeploy = args.includes("--no-deploy");
const reconcile = args.includes("--reconcile");

main().catch((error) => {
  console.error(
    JSON.stringify(
      {
        schema: "language-tools/provision-dev-result@1",
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      },
      null,
      2,
    ),
  );
  process.exitCode = 1;
});

async function main() {
  if (!apply) {
    const plan = desiredPlan();
    const validations = validatePlanWithCf(plan);
    printResult({
      status: validations.every((entry) => entry.ok) ? "planned" : "plan-validation-error",
      mode: "dry-run",
      plan,
      validations,
      next:
        "Review the plan, authenticate cf, then run: pnpm provision:dev -- --apply. " +
        "Use --reconcile only after reviewing reported remote drift.",
    });
    if (!validations.every((entry) => entry.ok)) {
      process.exitCode = 1;
    }
    return;
  }

  const auth = cfJson(["auth", "whoami"]);
  if (!auth.authenticated) {
    throw new Error(
      "cf is not authenticated. Run cf auth login or provide a scoped CLOUDFLARE_API_TOKEN first.",
    );
  }

  const organization = cfJson(["zero-trust", "organization", "get"]);
  const authDomain = organization.auth_domain;
  const teamDomain = accessTeamDomain(authDomain);

  const tokenOutcome = await ensureServiceToken({ rotateSecret, reconcile });
  const policyOutcome = ensurePolicy(tokenOutcome.token, { reconcile });
  const appOutcome = ensureApplication(policyOutcome.policy, { reconcile });
  const workerSecretsOutcome = await ensureWorkerSecrets();

  await mkdir(provisioningDir, { recursive: true });
  const state = {
    schema: "language-tools/dev-access-state@1",
    generatedAt: new Date().toISOString(),
    hostname: config.hostname,
    workerName: config.workerName,
    authDomain,
    teamDomain,
    serviceToken: publicTokenFacts(tokenOutcome.token),
    serviceTokenSecret: tokenOutcome.secretArtifact ?? {
      status: tokenOutcome.secretAvailable ? "available-local-artifact" : "unavailable",
      path: tokenOutcome.secretAvailable ? secretEnvPath : undefined,
    },
    policy: publicPolicyFacts(policyOutcome.policy),
    application: publicApplicationFacts(appOutcome.application),
  };
  await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");

  const deployOutcome = noDeploy
    ? { status: "skipped", reason: "--no-deploy" }
    : deployDevWorker({ teamDomain, aud: appOutcome.application.aud, workerSecretsOutcome });
  const verification = noDeploy
    ? { status: "not-run", reason: "--no-deploy" }
    : deployOutcome.status !== "deployed"
      ? { status: "not-run", reason: "deployment did not complete" }
      : await verifyDevAccessSafely({
          teamDomain,
          aud: appOutcome.application.aud,
          clientId: tokenOutcome.clientId,
          clientSecret: tokenOutcome.clientSecret,
        });
  const rotationCompletion = completeRotationOverlap(tokenOutcome, verification);

  if (
    deployOutcome.status === "error" ||
    verification.status === "error" ||
    verification.status === "fail" ||
    rotationCompletion.status === "error"
  ) {
    process.exitCode = 1;
  }

  printResult({
    status:
      (verification.status === "pass" || verification.status === "partial") &&
      rotationCompletion.status !== "error"
        ? "applied"
        : "applied-with-verification-gap",
    mode: "apply",
    statePath,
    state,
    changes: {
      serviceToken: tokenOutcome.change,
      policy: policyOutcome.change,
      application: appOutcome.change,
      workerSecrets: workerSecretsOutcome.change,
    },
    deployment: deployOutcome,
    verification,
    rotationCompletion,
    workerSecrets: publicWorkerSecretsFacts(workerSecretsOutcome),
    warnings: tokenOutcome.warnings,
  });
}

function desiredPlan() {
  const tokenIdPlaceholder = "00000000-0000-4000-8000-000000000000";
  const policyIdPlaceholder = "00000000-0000-4000-8000-000000000001";
  return {
    schema: "language-tools/dev-provisioning-plan@1",
    hostname: config.hostname,
    publicSurface: {
      "/": "public static landing through Access public path override",
      "/v1/*": "protected by Cloudflare Access service authentication",
    },
    serviceToken: {
      name: config.tokenName,
      duration: config.tokenDuration,
      tags: config.tokenTags,
      secretHandling:
        "On create/rotate the secret is captured in memory and written only to the gitignored artifact dev-service-token.env with mode 0600.",
    },
    policy: {
      name: config.policyName,
      decision: "non_identity",
      include: [{ service_token: { token_id: tokenIdPlaceholder } }],
    },
    application: applicationBody(policyIdPlaceholder),
    deployment: {
      command: "cf deploy --mode development --secrets-file <gitignored dev-worker-secrets.env>",
      workerName: config.workerName,
      environmentInputs: [
        "LANGUAGE_TOOLS_ACCESS_TEAM_DOMAIN=<Zero Trust auth domain>",
        "LANGUAGE_TOOLS_ACCESS_POLICY_AUD=<Access application AUD>",
        "LANGUAGE_TOOLS_DEV_CRON_SCHEDULE=<optional isolated-dev verification cron override>",
        "LANGUAGE_TOOLS_DEV_INPUT_ARTIFACT_RETENTION_MS=<optional shorten-only verification override>",
        "LANGUAGE_TOOLS_DEV_RESULT_ARTIFACT_RETENTION_MS=<optional shorten-only verification override>",
        "LANGUAGE_TOOLS_DEV_CACHE_ARTIFACT_RETENTION_MS=<optional shorten-only verification override>",
        "LANGUAGE_TOOLS_DEV_FAILURE_INJECTION=ltfi-v1 <optional temporary isolated-dev fault-injection activation>",
      ],
      secrets: [
        "LANGUAGE_TOOLS_INPUT_KEK=v1.<random 32-byte base64 key; local artifact only>",
        "LANGUAGE_TOOLS_CACHE_KEY=v1.<random 32-byte base64 key; local artifact only>",
      ],
    },
    safety: {
      defaultMode: "dry-run",
      applyRequires: "--apply",
      driftRequires: "--reconcile",
      destructiveRotationRequires: "--rotate-secret",
    },
  };
}

function validatePlanWithCf(plan) {
  const tokenBody = {
    name: plan.serviceToken.name,
    duration: plan.serviceToken.duration,
    tags: plan.serviceToken.tags,
  };
  const policyBody = {
    name: plan.policy.name,
    decision: plan.policy.decision,
    include: plan.policy.include,
  };
  return [
    validateCf([
      "zero-trust",
      "access",
      "service-tokens",
      "create",
      "--body",
      JSON.stringify(tokenBody),
    ]),
    validateCf([
      "zero-trust",
      "access",
      "policies",
      "create",
      "--body",
      JSON.stringify(policyBody),
    ]),
    validateCf([
      "zero-trust",
      "access",
      "applications",
      "create",
      "--body",
      JSON.stringify(plan.application),
    ]),
  ];
}

function validateCf(args) {
  const result = cf([...args, "--dry-run"]);
  return {
    command: `cf ${args.join(" ")}`,
    ok: result.status === 0,
    request: result.status === 0 ? parseJson(result.stdout) : undefined,
    error: result.status === 0 ? undefined : redact(result.stderr || result.stdout),
  };
}

function accessTeamDomain(authDomain) {
  const host = String(authDomain ?? "")
    .replace(/^https?:\/\//, "")
    .replace(/\/+$/, "");
  if (!/^[a-z0-9][a-z0-9.-]*\.cloudflareaccess\.com$/.test(host)) {
    throw new Error("Zero Trust organization auth_domain is missing or unexpected.");
  }
  return `https://${host}`;
}

function cfListAll(args) {
  const perPage = 100;
  const results = [];
  for (let page = 1; page <= 100; page += 1) {
    const items = asArray(cfJson([...args, "--page", String(page), "--per-page", String(perPage)]));
    results.push(...items);
    if (items.length < perPage) {
      return results;
    }
  }
  throw new Error("Cloudflare resource listing exceeded the provisioning pagination guard.");
}

async function ensureServiceToken({ rotateSecret: shouldRotate, reconcile: canReconcile }) {
  const tokens = cfListAll(["zero-trust", "access", "service-tokens", "list"]);
  let token = tokens.find((entry) => entry.name === config.tokenName);
  let change = "unchanged";
  let createdSecret;
  let rotationOverlapExpiresAt;
  const warnings = [];

  if (!token) {
    token = cfJson([
      "zero-trust",
      "access",
      "service-tokens",
      "create",
      "--body",
      JSON.stringify({
        name: config.tokenName,
        duration: config.tokenDuration,
        tags: config.tokenTags,
      }),
    ]);
    createdSecret = token.client_secret;
    change = "created";
  } else if (shouldRotate) {
    rotationOverlapExpiresAt = new Date(Date.now() + ROTATION_GRACE_MS).toISOString();
    token = cfJson([
      "zero-trust",
      "access",
      "service-tokens",
      "rotate",
      token.id,
      "--body",
      JSON.stringify({
        previous_client_secret_expires_at: rotationOverlapExpiresAt,
      }),
    ]);
    createdSecret = token.client_secret;
    change = "rotated";
  } else {
    const desiredTags = canonicalJson(config.tokenTags);
    if (token.enabled === false) {
      throw new Error(
        `Service token ${config.tokenName} exists but is disabled. Not re-enabling automatically; review revocation intent.`,
      );
    }
    if (canonicalJson(token.tags ?? {}) !== desiredTags) {
      if (!canReconcile) {
        throw new Error(
          `Service token ${config.tokenName} has tag drift. Review and rerun with --reconcile if product-owned reconciliation is intended.`,
        );
      }
      token = cfJson([
        "zero-trust",
        "access",
        "service-tokens",
        "update",
        token.id,
        "--body",
        JSON.stringify({
          name: config.tokenName,
          enabled: token.enabled,
          tags: config.tokenTags,
        }),
      ]);
      change = "reconciled";
    }
  }

  const localSecret = await readSecretArtifact(token.client_id);
  const clientSecret = createdSecret ?? localSecret;
  let secretArtifact;
  if (createdSecret) {
    secretArtifact = await writeSecretArtifact(token.client_id, createdSecret);
  } else if (!clientSecret) {
    warnings.push(
      "Service token exists but its client secret is not available locally. Cloudflare does not expose existing secrets. " +
        "Use the operator secret store, or deliberately rerun with --apply --rotate-secret.",
    );
  }

  return {
    token,
    change,
    clientId: token.client_id,
    clientSecret,
    secretAvailable: Boolean(clientSecret),
    secretArtifact,
    rotationOverlapExpiresAt,
    warnings,
  };
}

function completeRotationOverlap(tokenOutcome, verification) {
  if (!tokenOutcome.rotationOverlapExpiresAt) {
    return { status: "not-required" };
  }
  if (verification.status !== "pass") {
    return {
      status: "overlap-retained",
      previousSecretExpiresAt: tokenOutcome.rotationOverlapExpiresAt,
      reason:
        "Authenticated verification did not pass, so the previous secret remains valid for the bounded rotation grace period.",
    };
  }

  try {
    const revokeAt = new Date(Date.now() - 1_000).toISOString();
    cfJson([
      "zero-trust",
      "access",
      "service-tokens",
      "update",
      tokenOutcome.token.id,
      "--body",
      JSON.stringify({
        name: config.tokenName,
        tags: config.tokenTags,
        previous_client_secret_expires_at: revokeAt,
      }),
    ]);
    return {
      status: "previous-secret-revoked",
      revokedAt: revokeAt,
    };
  } catch (error) {
    return {
      status: "error",
      previousSecretExpiresAt: tokenOutcome.rotationOverlapExpiresAt,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

function ensurePolicy(token, { reconcile: canReconcile }) {
  const policies = cfListAll(["zero-trust", "access", "policies", "list"]);
  const desired = {
    name: config.policyName,
    decision: "non_identity",
    include: [{ service_token: { token_id: token.id } }],
  };
  let policy = policies.find((entry) => entry.name === config.policyName);
  let change = "unchanged";
  if (!policy) {
    policy = cfJson([
      "zero-trust",
      "access",
      "policies",
      "create",
      "--body",
      JSON.stringify(desired),
    ]);
    change = "created";
  } else if (!policyMatches(policy, desired)) {
    if (!canReconcile) {
      throw new Error(
        `Access policy ${config.policyName} drifted from desired exact service-token policy. ` +
          "Review remote state; rerun with --apply --reconcile only if replacing it is intended.",
      );
    }
    policy = cfJson([
      "zero-trust",
      "access",
      "policies",
      "update",
      policy.id,
      "--body",
      JSON.stringify(desired),
    ]);
    change = "reconciled";
  }
  return { policy, change };
}

function ensureApplication(policy, { reconcile: canReconcile }) {
  const apps = cfListAll([
    "zero-trust",
    "access",
    "applications",
    "list",
    "--name",
    config.appName,
    "--exact",
  ]);
  const desired = applicationBody(policy.id);
  let application = apps.find((entry) => entry.name === config.appName);
  let change = "unchanged";
  if (!application) {
    application = cfJson([
      "zero-trust",
      "access",
      "applications",
      "create",
      "--body",
      JSON.stringify(desired),
    ]);
    change = "created";
  } else if (!applicationMatches(application, desired)) {
    if (!canReconcile) {
      throw new Error(
        `Access application ${config.appName} drifted from desired configuration. ` +
          "Review remote state; rerun with --apply --reconcile only if replacing it is intended.",
      );
    }
    application = cfJson([
      "zero-trust",
      "access",
      "applications",
      "update",
      application.id,
      "--body",
      JSON.stringify(desired),
    ]);
    change = "reconciled";
  }
  return { application, change };
}

function applicationBody(policyId) {
  return {
    name: config.appName,
    type: "self_hosted",
    domain: config.hostname,
    destinations: [
      {
        type: "public",
        uri: config.hostname,
        overrides: [{ behavior: "public", path_pattern: "/" }],
      },
    ],
    policies: [{ id: policyId, precedence: 1 }],
    session_duration: "24h",
    app_launcher_visible: false,
    service_auth_401_redirect: true,
  };
}

function policyMatches(actual, desired) {
  return (
    actual.name === desired.name &&
    actual.decision === desired.decision &&
    canonicalJson(normalizeRuleList(actual.include)) === canonicalJson(desired.include) &&
    canonicalJson(normalizeRuleList(actual.require)) === canonicalJson([]) &&
    canonicalJson(normalizeRuleList(actual.exclude)) === canonicalJson([])
  );
}

function applicationMatches(actual, desired) {
  const actualPolicies = (actual.policies ?? []).map((policy) => ({
    id: policy.id ?? policy.uid,
    precedence: policy.precedence,
  }));
  const actualDestinations = (actual.destinations ?? []).map((destination) => ({
    type: destination.type,
    uri: destination.uri,
    overrides: (destination.overrides ?? []).map((override) => ({
      behavior: override.behavior,
      path_pattern: override.path_pattern,
    })),
  }));
  return (
    actual.name === desired.name &&
    actual.type === desired.type &&
    actual.domain === desired.domain &&
    actual.session_duration === desired.session_duration &&
    actual.app_launcher_visible === desired.app_launcher_visible &&
    actual.service_auth_401_redirect === desired.service_auth_401_redirect &&
    canonicalJson(actualDestinations) === canonicalJson(desired.destinations) &&
    canonicalJson(actualPolicies) === canonicalJson(desired.policies)
  );
}

function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, canonicalize(entry)]),
    );
  }
  return value;
}

function normalizeRuleList(rules) {
  return (rules ?? []).map((rule) => {
    if (rule.service_token) {
      return { service_token: { token_id: rule.service_token.token_id } };
    }
    return rule;
  });
}

function deployDevWorker({ teamDomain, aud, workerSecretsOutcome }) {
  const result = spawnSync(
    pnpm,
    [
      "--dir",
      workerDir,
      "exec",
      "cf",
      "deploy",
      "--mode",
      "development",
      "--secrets-file",
      workerSecretsOutcome.path,
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        LANGUAGE_TOOLS_ACCESS_TEAM_DOMAIN: teamDomain,
        LANGUAGE_TOOLS_ACCESS_POLICY_AUD: aud,
      },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  return {
    status: result.status === 0 ? "deployed" : "error",
    exitCode: result.status,
    outputTail: redact(`${result.stdout}\n${result.stderr}`.split("\n").slice(-30).join("\n")),
  };
}

function validVersionedSecret(value) {
  if (!value?.startsWith("v1.")) {
    return false;
  }
  try {
    return Buffer.from(value.slice(3), "base64").length === 32;
  } catch {
    return false;
  }
}

function secretLine(existing, name) {
  return existing?.match(new RegExp(String.raw`^${name}=(\S+)\s*$`, "m"));
}

async function ensureWorkerSecrets() {
  const existing = await readFile(workerSecretsPath, "utf8").catch(() => undefined);
  const names = ["LANGUAGE_TOOLS_INPUT_KEK", "LANGUAGE_TOOLS_CACHE_KEY"];
  const values = new Map();
  const malformed = [];
  for (const name of names) {
    const match = secretLine(existing, name);
    if (match && validVersionedSecret(match[1])) {
      values.set(name, match[1]);
    } else if (match) {
      malformed.push(name);
    } else {
      values.set(name, `v1.${randomBytes(32).toString("base64")}`);
    }
  }
  if (malformed.length > 0) {
    throw new Error(
      `${workerSecretsPath} contains malformed ${malformed.join(", ")}; fix or remove it deliberately instead of rotating protected dev state silently`,
    );
  }

  const missing = names.filter((name) => !secretLine(existing, name));
  if (missing.length === 0) {
    return {
      status: "reused",
      change: "reused-existing-local-worker-secret-artifact",
      path: workerSecretsPath,
      keyVersion: "v1",
      cacheKeyVersion: "v1",
    };
  }

  const content = [
    "# Worker runtime secrets for isolated development. Never commit or copy into source files.",
    `LANGUAGE_TOOLS_INPUT_KEK=${values.get("LANGUAGE_TOOLS_INPUT_KEK")}`,
    `LANGUAGE_TOOLS_CACHE_KEY=${values.get("LANGUAGE_TOOLS_CACHE_KEY")}`,
    "",
  ].join("\n");
  await mkdir(provisioningDir, { recursive: true });
  await writeFile(workerSecretsPath, content, { mode: 0o600 });
  await chmod(workerSecretsPath, 0o600);
  return {
    status: existing ? "updated" : "generated",
    change: existing
      ? `added-missing-${missing.join("-and-")}-to-local-worker-secret-artifact`
      : "generated-new-local-worker-secret-artifact",
    path: workerSecretsPath,
    keyVersion: "v1",
    cacheKeyVersion: "v1",
  };
}

function publicWorkerSecretsFacts(outcome) {
  return {
    inputKek: {
      status: outcome.status,
      path: outcome.path,
      keyVersion: outcome.keyVersion,
      mode: "0600",
      deploymentUpload: "cf deploy --secrets-file",
    },
    cacheKey: {
      status: outcome.status,
      path: outcome.path,
      keyVersion: outcome.cacheKeyVersion,
      mode: "0600",
      deploymentUpload: "cf deploy --secrets-file",
    },
  };
}

async function verifyDevAccessSafely(options) {
  try {
    return await verifyDevAccess(options);
  } catch (error) {
    return {
      status: "error",
      message: redact(error instanceof Error ? error.message : String(error)),
    };
  }
}

async function verifyDevAccess({ clientId, clientSecret }) {
  const base = `https://${config.hostname}`;
  await waitFor(async () => {
    const landing = await probe(`${base}/`);
    return landing.status === 200;
  }, 90_000);

  const unauthenticated = await probe(`${base}/v1/health`);
  const unauthenticatedPass = [301, 302, 303, 307, 308, 401, 403].includes(unauthenticated.status);
  if (!clientId || !clientSecret) {
    return {
      status: "partial",
      landingPublic: true,
      unauthenticatedApi: {
        status: unauthenticated.status,
        pass: unauthenticatedPass,
      },
      authenticatedApi: {
        status: "not-run",
        reason: "service token client secret is unavailable locally",
      },
    };
  }

  const authenticated = await probe(`${base}/v1/health`, {
    "CF-Access-Client-Id": clientId,
    "CF-Access-Client-Secret": clientSecret,
  });
  return {
    status: unauthenticatedPass && authenticated.status === 200 ? "pass" : "fail",
    landingPublic: true,
    unauthenticatedApi: {
      status: unauthenticated.status,
      pass: unauthenticatedPass,
    },
    authenticatedApi: {
      status: authenticated.status,
      pass: authenticated.status === 200,
      schema: authenticated.json?.schema,
      backendMode: authenticated.json?.backend?.mode,
    },
  };
}

async function probe(url, headers = {}) {
  try {
    const response = await fetch(url, { headers, redirect: "manual" });
    const text = await response.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return {
      status: response.status,
      contentType: response.headers.get("content-type") ?? undefined,
      json,
    };
  } catch (error) {
    return { status: 0, error: error instanceof Error ? error.message : String(error) };
  }
}

async function waitFor(predicate, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error(`Timed out after ${timeoutMs}ms while waiting for deployed service readiness.`);
}

function cf(args) {
  return spawnSync(pnpm, ["--dir", workerDir, "exec", "cf", ...args], {
    cwd: root,
    env: process.env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function cfJson(args) {
  const result = cf(args);
  if (result.status !== 0) {
    throw new Error(`cf ${args.join(" ")} failed: ${redact(result.stderr || result.stdout)}`);
  }
  const parsed = parseJson(result.stdout);
  return parsed && typeof parsed === "object" && "result" in parsed ? parsed.result : parsed;
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function readSecretArtifact(expectedClientId) {
  return readFile(secretEnvPath, "utf8")
    .then((text) => {
      const values = Object.fromEntries(
        text
          .split("\n")
          .filter((line) => line && !line.startsWith("#"))
          .map((line) => {
            const index = line.indexOf("=");
            return [line.slice(0, index), line.slice(index + 1)];
          }),
      );
      return values.CF_ACCESS_CLIENT_ID === expectedClientId
        ? values.CF_ACCESS_CLIENT_SECRET
        : undefined;
    })
    .catch(() => undefined);
}

async function writeSecretArtifact(clientId, clientSecret) {
  if (!clientSecret) {
    return undefined;
  }
  const content = [
    "# Local development consumer credential. Never commit or copy into source files.",
    `CF_ACCESS_CLIENT_ID=${clientId}`,
    `CF_ACCESS_CLIENT_SECRET=${clientSecret}`,
    "",
  ].join("\n");
  await mkdir(provisioningDir, { recursive: true });
  await writeFile(secretEnvPath, content, { mode: 0o600 });
  await chmod(secretEnvPath, 0o600);
  return { status: "written", path: secretEnvPath, mode: "0600" };
}

function publicTokenFacts(token) {
  return {
    id: token.id,
    name: token.name,
    clientId: token.client_id,
    expiresAt: token.expires_at,
    duration: token.duration,
    tags: token.tags,
    enabled: token.enabled,
  };
}

function publicPolicyFacts(policy) {
  return {
    id: policy.id,
    name: policy.name,
    decision: policy.decision,
    include: normalizeRuleList(policy.include),
  };
}

function publicApplicationFacts(application) {
  return {
    id: application.id,
    name: application.name,
    type: application.type,
    domain: application.domain,
    aud: application.aud,
    destinations: application.destinations,
    serviceAuth401Redirect: application.service_auth_401_redirect,
  };
}

function printResult(value) {
  console.log(
    JSON.stringify(
      {
        schema: "language-tools/provision-dev-result@1",
        ...value,
      },
      null,
      2,
    ),
  );
}

function redact(text) {
  return String(text)
    .replace(/cfast_[A-Za-z0-9]{40}[A-Za-z0-9]{8}/g, "cfast_REDACTED")
    .replace(/v1\.[A-Za-z0-9+/=]{40,}/g, "v1.REDACTED");
}
