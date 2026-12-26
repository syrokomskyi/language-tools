import process from "node:process";
import { bindings, defineConfig, defineContainer, exports, triggers } from "cf/config";

import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => {
  const production = mode === "production";
  const localAccessSimulation =
    !production && process.env.LANGUAGE_TOOLS_LOCAL_ACCESS_SIMULATION === "1";
  const workerName = production ? "language-tools" : "language-tools-dev";
  const hostname = production ? "language.warpgogol.com" : "dev.language.warpgogol.com";
  const cronSchedule = production
    ? "17 3 * * *"
    : (process.env.LANGUAGE_TOOLS_DEV_CRON_SCHEDULE ?? "17 3 * * *");
  const devRetentionOverride = (name: string) => (production ? "" : (process.env[name] ?? ""));
  const d1DatabaseIdEnv = production
    ? "LANGUAGE_TOOLS_PROD_D1_DATABASE_ID"
    : "LANGUAGE_TOOLS_DEV_D1_DATABASE_ID";
  const d1DatabaseId = process.env[d1DatabaseIdEnv] ?? "";
  if (
    d1DatabaseId !== "" &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(d1DatabaseId)
  ) {
    throw new Error(`${d1DatabaseIdEnv} must be a UUID when set.`);
  }

  const languageToolContainer = defineContainer({
    name: production ? "language-tools-languagetool" : "language-tools-languagetool-dev",
    schedulingPolicy: "durable-object",
    images: {
      base: {
        dockerfile: "../../container/Dockerfile",
      },
    },
  });

  return {
    worker: {
      name: workerName,
      entrypoint,
      compatibilityDate: "2026-12-22",
      domains: [hostname],
      triggers: [triggers.scheduled({ schedule: cronSchedule })],
      workersDev: false,
      previewUrls: false,
      limits: {
        subrequests: 200_000,
      },
      env: {
        CF_VERSION_METADATA: bindings.versionMetadata(),
        EVALUATION_DB: bindings.d1({
          name: `${workerName}-evaluations`,
          ...(d1DatabaseId ? { id: d1DatabaseId } : {}),
        }),
        EVALUATION_ARTIFACTS: bindings.r2({
          name: `${workerName}-artifacts`,
        }),
        LANGUAGE_TOOLS_INPUT_KEK: bindings.secret(),
        LANGUAGE_TOOLS_CACHE_KEY: bindings.secret(),
        LANGUAGE_TOOLS_ACCESS_TEAM_DOMAIN: bindings.text(
          process.env.LANGUAGE_TOOLS_ACCESS_TEAM_DOMAIN ?? "",
        ),
        LANGUAGE_TOOLS_ACCESS_POLICY_AUD: bindings.text(
          process.env.LANGUAGE_TOOLS_ACCESS_POLICY_AUD ?? "",
        ),
        LANGUAGE_TOOLS_DEV_INPUT_ARTIFACT_RETENTION_MS: bindings.text(
          devRetentionOverride("LANGUAGE_TOOLS_DEV_INPUT_ARTIFACT_RETENTION_MS"),
        ),
        LANGUAGE_TOOLS_DEV_RESULT_ARTIFACT_RETENTION_MS: bindings.text(
          devRetentionOverride("LANGUAGE_TOOLS_DEV_RESULT_ARTIFACT_RETENTION_MS"),
        ),
        LANGUAGE_TOOLS_DEV_CACHE_ARTIFACT_RETENTION_MS: bindings.text(
          devRetentionOverride("LANGUAGE_TOOLS_DEV_CACHE_ARTIFACT_RETENTION_MS"),
        ),
        LANGUAGE_TOOLS_DEV_CACHE_ORPHAN_GRACE_MS: bindings.text(
          devRetentionOverride("LANGUAGE_TOOLS_DEV_CACHE_ORPHAN_GRACE_MS"),
        ),
        LANGUAGE_TOOLS_DEV_FAILURE_INJECTION: bindings.text(
          production ? "" : (process.env.LANGUAGE_TOOLS_DEV_FAILURE_INJECTION ?? ""),
        ),
      },
      observability: {
        enabled: true,
        headSamplingRate: 1,
        redactQueryString: true,
        logs: {
          enabled: true,
          headSamplingRate: 1,
          persist: true,
          invocationLogs: true,
        },
        traces: {
          enabled: true,
          headSamplingRate: 1,
          persist: true,
        },
      },
      access: localAccessSimulation
        ? {
            dev: {
              aud: "local-language-tools-dev",
              identity: {
                service_token_id: "local-service-token.access",
                service_token_status: true,
              },
            },
          }
        : undefined,
      exports: {
        LanguageToolBackend: exports.durableObject({
          storage: "sqlite",
          container: languageToolContainer,
        }),
        EvaluationWorkflow: exports.workflow({
          name: `${workerName}-evaluations`,
          limits: { steps: 1_000 },
          concurrency: { limit: 1 },
          defaultRetention: {
            successRetention: "3 days",
            errorRetention: "7 days",
          },
        }),
      },
    },
    containers: [languageToolContainer],
  };
});
