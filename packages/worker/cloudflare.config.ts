import process from "node:process";
import { bindings, defineConfig, defineContainer, exports, triggers } from "cf/config";

import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => {
  const production = mode === "production";
  const localAccessSimulation =
    !production && process.env.LANGUAGE_TOOLS_LOCAL_ACCESS_SIMULATION === "1";
  const workerName = production ? "language-tools" : "language-tools-dev";
  const hostname = production ? "language.warpgogol.com" : "dev.language.warpgogol.com";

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
      triggers: [triggers.scheduled({ schedule: "17 3 * * *" })],
      workersDev: false,
      previewUrls: false,
      limits: {
        subrequests: 200_000,
      },
      env: {
        CF_VERSION_METADATA: bindings.versionMetadata(),
        EVALUATION_DB: bindings.d1({
          name: `${workerName}-evaluations`,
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
      },
      observability: {
        enabled: true,
        redactQueryString: true,
        logs: {
          enabled: true,
          persist: true,
          invocationLogs: true,
        },
        traces: {
          enabled: true,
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
          concurrency: { limit: 2 },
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
