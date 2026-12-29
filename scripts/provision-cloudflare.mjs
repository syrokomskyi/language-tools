#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const workerDir = join(root, "packages/worker");
const d1MigrationsDir = join(workerDir, "migrations");
const provisioningDir = join(root, "artifacts", "provisioning");
const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const ROTATION_GRACE_MS = 60 * 60 * 1000;

const rawArgs = process.argv.slice(2);
const args = rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs;

function readEnvironmentOption(values) {
  let environment;
  const remaining = [];
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (value === "--environment") {
      if (environment !== undefined || index + 1 >= values.length) {
        throw new Error("--environment requires exactly one of: development, production");
      }
      environment = values[index + 1];
      index += 1;
    } else if (value.startsWith("--environment=")) {
      if (environment !== undefined) {
        throw new Error("--environment must be provided at most once");
      }
      environment = value.slice("--environment=".length);
    } else {
      remaining.push(value);
    }
  }
  if (environment !== "development" && environment !== "production") {
    throw new Error("provisioning requires --environment development or --environment production");
  }
  return { environment, args: remaining };
}

function readConsumerTokenIdOptions(values) {
  const consumerTokenIds = [];
  const remaining = [];
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    let id;
    if (value === "--consumer-token-id") {
      if (index + 1 >= values.length) {
        throw new Error("--consumer-token-id requires a service-token UUID value");
      }
      id = values[index + 1];
      index += 1;
    } else if (value.startsWith("--consumer-token-id=")) {
      id = value.slice("--consumer-token-id=".length);
    }
    if (id !== undefined) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
        throw new Error(`--consumer-token-id must be a UUID, got ${id}`);
      }
      if (!consumerTokenIds.includes(id)) {
        consumerTokenIds.push(id);
      }
    } else {
      remaining.push(value);
    }
  }
  return { consumerTokenIds, args: remaining };
}

const environmentOption = readEnvironmentOption(args);
const environment = environmentOption.environment;
args.length = 0;
args.push(...environmentOption.args);
const consumerTokenOption = readConsumerTokenIdOptions(args);
args.length = 0;
args.push(...consumerTokenOption.args);

const environmentConfigs = {
  development: {
    environment: "development",
    artifactPrefix: "dev",
    logicalEnvironmentName: "development",
    hostname: process.env.LANGUAGE_TOOLS_DEV_HOSTNAME ?? "dev.language.warpgogol.com",
    workerName: "language-tools-dev",
    d1DatabaseName: "language-tools-dev-evaluations",
    appName: "language-tools-dev",
    policyName: "language-tools-dev-service-auth",
    tokenName: "language-tools-dev-consumer",
    consumerTokenNamePrefix: "language-tools-dev-",
    tokenDuration: "8760h",
    tokenTags: {
      product: "language-tools",
      environment: "development",
    },
    deployMode: "development",
    d1DatabaseIdEnv: "LANGUAGE_TOOLS_DEV_D1_DATABASE_ID",
    deploymentEnvironmentInputs: [
      "LANGUAGE_TOOLS_ACCESS_TEAM_DOMAIN=<Zero Trust auth domain>",
      "LANGUAGE_TOOLS_ACCESS_POLICY_AUD=<Access application AUD>",
      "LANGUAGE_TOOLS_DEV_D1_DATABASE_ID=<resolved dev D1 database UUID>",
      "LANGUAGE_TOOLS_DEV_CRON_SCHEDULE=<optional isolated-dev verification cron override>",
      "LANGUAGE_TOOLS_DEV_INPUT_ARTIFACT_RETENTION_MS=<optional shorten-only verification override>",
      "LANGUAGE_TOOLS_DEV_RESULT_ARTIFACT_RETENTION_MS=<optional shorten-only verification override>",
      "LANGUAGE_TOOLS_DEV_CACHE_ARTIFACT_RETENTION_MS=<optional shorten-only verification override>",
      "LANGUAGE_TOOLS_DEV_FAILURE_INJECTION=ltfi-v1 <optional temporary isolated-dev fault-injection activation>",
    ],
    workerSecretsComment:
      "Worker runtime secrets for isolated development. Never commit or copy into source files.",
    serviceTokenComment:
      "Local development consumer credential. Never commit or copy into source files.",
  },
  production: {
    environment: "production",
    artifactPrefix: "prod",
    logicalEnvironmentName: "production",
    hostname: "language.warpgogol.com",
    workerName: "language-tools",
    d1DatabaseName: "language-tools-evaluations",
    appName: "language-tools",
    policyName: "language-tools-service-auth",
    tokenName: "language-tools-consumer",
    consumerTokenNamePrefix: "language-tools-prod-",
    tokenDuration: "8760h",
    tokenTags: {
      product: "language-tools",
      environment: "production",
    },
    deployMode: "production",
    d1DatabaseIdEnv: "LANGUAGE_TOOLS_PROD_D1_DATABASE_ID",
    deploymentEnvironmentInputs: [
      "LANGUAGE_TOOLS_ACCESS_TEAM_DOMAIN=<Zero Trust auth domain>",
      "LANGUAGE_TOOLS_ACCESS_POLICY_AUD=<Access application AUD>",
      "LANGUAGE_TOOLS_PROD_D1_DATABASE_ID=<resolved production D1 database UUID>",
    ],
    workerSecretsComment:
      "Worker runtime secrets for production. Never commit or copy into source files.",
    serviceTokenComment: "Production consumer credential. Never commit or copy into source files.",
  },
};

const config = environmentConfigs[environment];
const secretEnvPath = join(provisioningDir, `${config.artifactPrefix}-service-token.env`);
const workerSecretsPath = join(provisioningDir, `${config.artifactPrefix}-worker-secrets.env`);
const statePath = join(provisioningDir, `${config.artifactPrefix}-access-state.json`);

const expectedD1Schema = {
  tables: {
    evaluations: [
      "evaluation_id",
      "tenant_scope",
      "tenant_namespace",
      "status",
      "created_at",
      "started_at",
      "completed_at",
      "detail_level",
      "input_digest",
      "request_digest",
      "idempotency_key",
      "input_artifact_key",
      "result_artifact_key",
      "evidence_ref",
      "verdict_json",
      "error_code",
      "error_message",
      "input_bytes",
      "evaluated_unit_count",
      "document_count",
      "workflow_instance_id",
      "excluded_unit_count",
    ],
    evaluation_input_artifacts: [
      "artifact_id",
      "tenant_scope",
      "tenant_namespace",
      "status",
      "created_at",
      "expires_at",
      "deleted_at",
      "bundle_digest",
      "corpus_digest",
      "policy_digest",
      "baseline_digest",
      "request_digest",
      "idempotency_key",
      "artifact_key",
      "input_bytes",
      "evaluated_unit_count",
      "document_count",
      "char_count",
      "consumed_evaluation_id",
      "excluded_unit_count",
    ],
    interactive_check_metering: [
      "check_id",
      "tenant_scope",
      "tenant_namespace",
      "status",
      "created_at",
      "completed_at",
      "metering_revision",
      "contract_version",
      "capability_revision",
      "detail_level",
      "unit_count",
      "char_count",
      "checked_unit_count",
      "checked_char_count",
      "response_bytes",
      "finding_count",
      "backend_request_count",
      "backend_char_count",
      "backend_ms_total",
      "cache_hit_count",
      "cache_miss_count",
      "cache_disabled_count",
      "cache_write_failure_count",
      "cache_invalid_artifact_count",
      "cache_lookup_failure_count",
      "error_code",
    ],
  },
  indexes: [
    "evaluations_tenant_idempotency",
    "evaluations_tenant_created",
    "evaluations_status_tenant",
    "evaluation_input_artifacts_tenant_idempotency",
    "evaluation_input_artifacts_tenant_created",
    "interactive_check_metering_tenant_created",
    "interactive_check_metering_created",
  ],
};

const apply = args.includes("--apply");
const rotateSecret = args.includes("--rotate-secret");
const noDeploy = args.includes("--no-deploy");
const reconcile = args.includes("--reconcile");

main().catch((error) => {
  console.error(
    JSON.stringify(
      {
        schema: `language-tools/provision-${config.artifactPrefix}-result@1`,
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
        `Review the plan, authenticate cf, then run: pnpm provision:${config.artifactPrefix} -- --apply. ` +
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
  const policyOutcome = ensurePolicy(tokenOutcome.token, tokenOutcome.allTokens, {
    consumerTokenIds: consumerTokenOption.consumerTokenIds,
    reconcile,
  });
  const appOutcome = ensureApplication(policyOutcome.policy, { reconcile });
  const workerSecretsOutcome = await ensureWorkerSecrets();

  await mkdir(provisioningDir, { recursive: true });
  const state = {
    schema: `language-tools/${config.artifactPrefix}-access-state@1`,
    generatedAt: new Date().toISOString(),
    hostname: config.hostname,
    workerName: config.workerName,
    authDomain,
    teamDomain,
    serviceToken: publicTokenFacts(tokenOutcome.token),
    consumerServiceTokens: policyOutcome.consumerTokens.map(publicTokenFacts),
    serviceTokenSecret: tokenOutcome.secretArtifact ?? {
      status: tokenOutcome.secretAvailable ? "available-local-artifact" : "unavailable",
      path: tokenOutcome.secretAvailable ? secretEnvPath : undefined,
    },
    policy: publicPolicyFacts(policyOutcome.policy),
    application: publicApplicationFacts(appOutcome.application),
    d1Database: {
      name: config.d1DatabaseName,
      migrationsDirectory: "packages/worker/migrations",
    },
  };
  await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");

  const d1DatabaseOutcome = ensureD1Database();
  const d1MigrationOutcome = applyD1Migrations(d1DatabaseOutcome.database);
  const deployOutcome = noDeploy
    ? { status: "skipped", reason: "--no-deploy" }
    : deployWorker({
        teamDomain,
        aud: appOutcome.application.aud,
        workerSecretsOutcome,
        d1DatabaseId: d1DatabaseOutcome.database.uuid,
      });
  const verification = noDeploy
    ? { status: "not-run", reason: "--no-deploy" }
    : deployOutcome.status !== "deployed"
      ? { status: "not-run", reason: "deployment did not complete" }
      : await verifyAccessSafely({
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
      d1Database: d1DatabaseOutcome.change,
      d1Migrations: d1MigrationOutcome.status,
    },
    d1Database: d1DatabaseOutcome,
    d1Migrations: d1MigrationOutcome,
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
    schema: `language-tools/${config.artifactPrefix}-provisioning-plan@1`,
    hostname: config.hostname,
    publicSurface: {
      "/": "public static landing through Access public path override",
      "/v1/*": "protected by Cloudflare Access service authentication",
    },
    serviceToken: {
      name: config.tokenName,
      duration: config.tokenDuration,
      tags: config.tokenTags,
      secretHandling: `On create/rotate the secret is captured in memory and written only to the gitignored artifact ${config.artifactPrefix}-service-token.env with mode 0600.`,
    },
    policy: {
      name: config.policyName,
      decision: "non_identity",
      include: [{ service_token: { token_id: tokenIdPlaceholder } }],
      additionalConsumers:
        "consumer tokens are included only when explicitly passed with --consumer-token-id or already present in the policy; they must be enabled, correctly named, and carry exact product/environment/consumer tags",
      explicitlyAuthorizedConsumerTokenIds: consumerTokenOption.consumerTokenIds,
    },
    application: applicationBody(policyIdPlaceholder),
    d1Database: {
      name: config.d1DatabaseName,
      migrationsDirectory: "packages/worker/migrations",
      migrationTable: "d1_migrations",
      applyBeforeDeploy:
        "cf d1 migrations apply <resolved target database UUID> --dir packages/worker/migrations",
      existingRows:
        "preserved: the initial migration is adoptive and uses IF NOT EXISTS only for the pre-existing schema",
    },
    deployment: {
      command: `cf deploy --mode ${config.deployMode} --secrets-file <gitignored ${config.artifactPrefix}-worker-secrets.env>`,
      workerName: config.workerName,
      environmentInputs: config.deploymentEnvironmentInputs,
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
      workerSecretBootstrap:
        "new worker encryption secrets are generated only when both the target Worker and target artifact R2 bucket are absent; otherwise missing local secret artifacts fail closed",
      d1Preservation:
        "evaluation table counts are captured before and after migration application and any preexisting-count change fails closed",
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
    validateCf(["d1", "create", "--name", plan.d1Database.name]),
    validateCf([
      "d1",
      "migrations",
      "apply",
      "00000000-0000-4000-8000-000000000000",
      "--dir",
      d1MigrationsDir,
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
    allTokens: tokens,
    change,
    clientId: token.client_id,
    clientSecret,
    secretAvailable: Boolean(clientSecret),
    secretArtifact,
    rotationOverlapExpiresAt,
    warnings,
  };
}

function validConsumerToken(entry) {
  return (
    entry.enabled !== false &&
    typeof entry.name === "string" &&
    entry.name.startsWith(config.consumerTokenNamePrefix) &&
    entry.tags?.product === "language-tools" &&
    entry.tags?.environment === config.environment &&
    typeof entry.tags?.consumer === "string" &&
    /^[a-z0-9][a-z0-9-]*$/.test(entry.tags.consumer)
  );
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

function ensurePolicy(token, allTokens, { consumerTokenIds, reconcile: canReconcile }) {
  const policies = cfListAll(["zero-trust", "access", "policies", "list"]);
  let policy = policies.find((entry) => entry.name === config.policyName);
  const existingConsumerIds = new Set(
    normalizeRuleList(policy?.include)
      .map((rule) => rule.service_token?.token_id)
      .filter((id) => typeof id === "string" && id !== token.id),
  );
  for (const id of consumerTokenIds) {
    existingConsumerIds.add(id);
  }

  const consumerTokens = [...existingConsumerIds]
    .sort()
    .map((id) => {
      const entry = allTokens.find((candidate) => candidate.id === id);
      if (!entry) {
        if (consumerTokenIds.includes(id)) {
          throw new Error(`Explicitly authorized consumer service token ${id} does not exist.`);
        }
        return undefined;
      }
      if (!validConsumerToken(entry)) {
        if (consumerTokenIds.includes(id)) {
          throw new Error(
            `Explicitly authorized consumer service token ${id} is disabled, missing the ${config.consumerTokenNamePrefix}* naming convention, or missing exact product/environment/consumer tags.`,
          );
        }
        return undefined;
      }
      return entry;
    })
    .filter((entry) => entry !== undefined);

  const desired = {
    name: config.policyName,
    decision: "non_identity",
    include: normalizeRuleList(
      [token, ...consumerTokens].map((entry) => ({
        service_token: { token_id: entry.id },
      })),
    ),
  };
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
  return { policy, consumerTokens, change };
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
  return (rules ?? [])
    .map((rule) => {
      if (rule.service_token) {
        return { service_token: { token_id: rule.service_token.token_id } };
      }
      return rule;
    })
    .sort((left, right) => canonicalJson(left).localeCompare(canonicalJson(right)));
}

function ensureD1Database() {
  const databases = asArray(
    cfJson([
      "d1",
      "list",
      "--name",
      config.d1DatabaseName,
      "--fields",
      "uuid,name,jurisdiction,created_at",
    ]),
  );
  const exact = databases.filter((entry) => entry.name === config.d1DatabaseName);
  if (exact.length > 1) {
    throw new Error(
      `Expected at most one D1 database named ${config.d1DatabaseName}, found ${exact.length}. Review remote state manually.`,
    );
  }
  if (exact.length === 1) {
    return { database: exact[0], change: "unchanged" };
  }

  const created = cfJson(["d1", "create", "--name", config.d1DatabaseName]);
  if (!created?.uuid) {
    throw new Error(`cf d1 create did not return a UUID for ${config.d1DatabaseName}.`);
  }
  return { database: created, change: "created" };
}

function applyD1Migrations(database) {
  const preservationBefore = readD1PreservationSnapshot(database.uuid);
  const before = listUnappliedD1Migrations(database.uuid);
  if (before.length === 0) {
    verifyD1MigrationSchema(database.uuid);
    const preservationAfter = readD1PreservationSnapshot(database.uuid);
    const preservationVerification = verifyD1Preservation(preservationBefore, preservationAfter);
    if (preservationVerification.status !== "pass") {
      throw new Error(
        `D1 preservation verification failed: ${preservationVerification.failures.join("; ")}`,
      );
    }
    return {
      status: "already-current",
      databaseId: database.uuid,
      applied: [],
      remaining: [],
      schemaVerification: "pass",
      preservationBefore,
      preservationAfter,
      preservationVerification,
    };
  }

  const result = cf(["d1", "migrations", "apply", database.uuid, "--dir", d1MigrationsDir]);
  if (result.status !== 0) {
    throw new Error(`cf d1 migrations apply failed: ${redact(result.stderr || result.stdout)}`);
  }
  const remaining = listUnappliedD1Migrations(database.uuid);
  if (remaining.length > 0) {
    throw new Error(`D1 migrations remain unapplied after apply: ${remaining.join(", ")}`);
  }
  verifyD1MigrationSchema(database.uuid);
  const preservationAfter = readD1PreservationSnapshot(database.uuid);
  const preservationVerification = verifyD1Preservation(preservationBefore, preservationAfter);
  if (preservationVerification.status !== "pass") {
    throw new Error(
      `D1 preservation verification failed: ${preservationVerification.failures.join("; ")}`,
    );
  }
  return {
    status: "applied",
    databaseId: database.uuid,
    applied: before,
    remaining,
    schemaVerification: "pass",
    preservationBefore,
    preservationAfter,
    preservationVerification,
  };
}

function readD1PreservationSnapshot(databaseId) {
  const tableRows =
    queryD1Batch(databaseId, [
      {
        sql: 'SELECT name FROM sqlite_master WHERE type = "table" ORDER BY name',
      },
    ])[0]?.results ?? [];
  const tableNames = new Set(tableRows.map((row) => row.name));
  const countTables = ["evaluations", "evaluation_input_artifacts", "interactive_check_metering"];
  const statements = [];
  const statementKinds = [];
  for (const table of countTables) {
    if (tableNames.has(table)) {
      statements.push({ sql: `SELECT COUNT(*) AS count FROM ${table}` });
      statementKinds.push({ kind: "count", table });
    }
  }
  if (tableNames.has("d1_migrations")) {
    statements.push({ sql: "SELECT name, applied_at FROM d1_migrations ORDER BY name" });
    statementKinds.push({ kind: "migrations" });
  }
  const results = statements.length > 0 ? queryD1Batch(databaseId, statements) : [];
  const counts = Object.fromEntries(countTables.map((table) => [table, null]));
  let migrations = [];
  results.forEach((result, index) => {
    const kind = statementKinds[index];
    if (kind.kind === "count") {
      counts[kind.table] = result.results?.[0]?.count ?? null;
    } else if (kind.kind === "migrations") {
      migrations = result.results ?? [];
    }
  });
  return {
    capturedAt: new Date().toISOString(),
    tables: {
      evaluations: tableNames.has("evaluations"),
      evaluation_input_artifacts: tableNames.has("evaluation_input_artifacts"),
      interactive_check_metering: tableNames.has("interactive_check_metering"),
      d1_migrations: tableNames.has("d1_migrations"),
    },
    counts,
    migrations,
  };
}

function verifyD1Preservation(before, after) {
  const checks = [];
  const failures = [];
  for (const table of ["evaluations", "evaluation_input_artifacts", "interactive_check_metering"]) {
    const beforeCount = before.counts[table];
    const afterCount = after.counts[table];
    if (beforeCount === null) {
      checks.push({
        table,
        status: "not-applicable-no-preexisting-table",
        beforeCount,
        afterCount,
      });
      continue;
    }
    const pass = afterCount === beforeCount;
    checks.push({
      table,
      status: pass ? "pass" : "fail",
      beforeCount,
      afterCount,
    });
    if (!pass) {
      failures.push(`${table} count changed from ${beforeCount} to ${afterCount}`);
    }
  }
  return {
    status: failures.length === 0 ? "pass" : "fail",
    checks,
    failures,
  };
}

function queryD1Batch(databaseId, statements) {
  return asArray(cfJson(["d1", "query", databaseId, "--batch", JSON.stringify(statements)]));
}

function verifyD1MigrationSchema(databaseId) {
  const batch = [
    ...Object.keys(expectedD1Schema.tables).map((table) => ({
      sql: `PRAGMA table_info(${table})`,
    })),
    {
      sql: 'SELECT name FROM sqlite_master WHERE type = "index" ORDER BY name',
    },
  ];
  const results = asArray(cfJson(["d1", "query", databaseId, "--batch", JSON.stringify(batch)]));
  const failures = [];
  Object.entries(expectedD1Schema.tables).forEach(([table, expectedColumns], index) => {
    const columns = (results[index]?.results ?? []).map((column) => column.name);
    if (JSON.stringify(columns) !== JSON.stringify(expectedColumns)) {
      failures.push(
        `${table} columns differ: expected [${expectedColumns.join(", ")}], got [${columns.join(", ")}]`,
      );
    }
  });
  const indexRows = results[Object.keys(expectedD1Schema.tables).length]?.results ?? [];
  const indexes = new Set(indexRows.map((row) => row.name));
  const missingIndexes = expectedD1Schema.indexes.filter((name) => !indexes.has(name));
  if (missingIndexes.length > 0) {
    failures.push(`missing indexes: ${missingIndexes.join(", ")}`);
  }
  if (failures.length > 0) {
    throw new Error(`D1 migration schema verification failed: ${failures.join("; ")}`);
  }
}

function listUnappliedD1Migrations(databaseId) {
  const value = cfJson(["d1", "migrations", "list", databaseId, "--dir", d1MigrationsDir]);
  return asArray(value)
    .map((entry) => (typeof entry === "string" ? entry : (entry.Name ?? entry.name ?? undefined)))
    .filter((entry) => typeof entry === "string");
}

function deployWorker({ teamDomain, aud, workerSecretsOutcome, d1DatabaseId }) {
  const result = spawnSync(
    pnpm,
    [
      "--dir",
      workerDir,
      "exec",
      "cf",
      "deploy",
      "--mode",
      config.deployMode,
      "--secrets-file",
      workerSecretsOutcome.path,
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        LANGUAGE_TOOLS_ACCESS_TEAM_DOMAIN: teamDomain,
        LANGUAGE_TOOLS_ACCESS_POLICY_AUD: aud,
        [config.d1DatabaseIdEnv]: d1DatabaseId,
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

function remoteResourceExists(args, missingMarkers) {
  const result = cf(args);
  if (result.status === 0) {
    return true;
  }
  const output = `${result.stderr ?? ""}\n${result.stdout ?? ""}`;
  if (missingMarkers.some((marker) => output.includes(marker))) {
    return false;
  }
  throw new Error(`cf ${args.join(" ")} failed while checking remote state: ${redact(output)}`);
}

function encryptedStateResourcePresence() {
  const workerExists = remoteResourceExists(
    ["workers", "get", config.workerName],
    ["This Worker does not exist", "404 Not Found"],
  );
  const artifactBucketExists = remoteResourceExists(
    ["r2", "buckets", "get", `${config.workerName}-artifacts`],
    ["The specified bucket does not exist", "404 Not Found"],
  );
  return {
    workerExists,
    artifactBucketExists,
    any: workerExists || artifactBucketExists,
  };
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
      `${workerSecretsPath} contains malformed ${malformed.join(", ")}; fix or remove it deliberately instead of rotating protected encrypted state silently`,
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

  const encryptedStatePresence = encryptedStateResourcePresence();
  if (encryptedStatePresence.any) {
    throw new Error(
      `Refusing to generate replacement worker encryption secrets for ${config.workerName}: ` +
        `remote encrypted-state resources already exist (workerExists=${encryptedStatePresence.workerExists}, ` +
        `artifactBucketExists=${encryptedStatePresence.artifactBucketExists}), but ${workerSecretsPath} ` +
        `does not contain valid local copies of ${missing.join(", ")}. ` +
        "Copy the canonical ignored worker-secret artifact into this checkout deliberately, or perform a separate operator-approved encryption/caching migration. " +
        "Automatic replacement is refused because it would orphan existing encrypted input/cache artifacts.",
    );
  }

  const content = [
    `# ${config.workerSecretsComment}`,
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

async function verifyAccessSafely(options) {
  try {
    return await verifyAccess(options);
  } catch (error) {
    return {
      status: "error",
      message: redact(error instanceof Error ? error.message : String(error)),
    };
  }
}

async function verifyAccess({ clientId, clientSecret }) {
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
    `# ${config.serviceTokenComment}`,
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
        schema: `language-tools/provision-${config.artifactPrefix}-result@1`,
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
