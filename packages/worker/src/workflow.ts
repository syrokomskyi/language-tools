import { WorkflowEntrypoint, WorkflowStep } from "cloudflare:workers";
import type { WorkflowEvent } from "cloudflare:workers";
import { decryptInputText } from "./lib/evaluation-crypto.js";
import { analyzeEvaluationBundle, parseStoredInputBundle } from "./lib/evaluation-engine.js";
import {
  deleteArtifact,
  markEvaluationFailed,
  markEvaluationRunning,
  markEvaluationSucceeded,
  putJsonArtifact,
  readJsonArtifact,
} from "./lib/evaluation-store.js";
import { ServiceError } from "./lib/service-error.js";

export type EvaluationWorkflowParams = {
  evaluationId: string;
  tenantScope: string;
  tenantNamespace: string;
  accessConsumerId: string;
  detailLevel: "minimal" | "standard" | "diagnostic";
  inputArtifactKey: string;
  resultArtifactKey: string;
  inputDigest: string;
};

export class EvaluationWorkflow extends WorkflowEntrypoint<Env, EvaluationWorkflowParams> {
  override async run(
    event: Readonly<WorkflowEvent<EvaluationWorkflowParams>>,
    step: WorkflowStep,
  ): Promise<unknown> {
    const params = event.payload;
    try {
      await step.do("mark-evaluation-running", async () => {
        await markEvaluationRunning(this.env, params.evaluationId);
      });

      const analysis = await step.do(
        "decrypt-validate-analyze-store-evidence",
        {
          retries: {
            limit: 2,
            delay: "10 seconds",
            backoff: "exponential",
          },
        },
        async () => {
          const envelope = await readJsonArtifact(this.env, params.inputArtifactKey);
          if (!envelope) {
            throw new Error("encrypted input artifact is missing");
          }
          const plaintext = await decryptInputText({
            envelope,
            evaluationId: params.evaluationId,
            inputDigest: params.inputDigest,
            kekMaterial: this.env.LANGUAGE_TOOLS_INPUT_KEK,
          });
          const bundle = parseStoredInputBundle(plaintext);
          const evidence = await analyzeEvaluationBundle({
            evaluationId: params.evaluationId,
            tenantNamespace: params.tenantNamespace,
            accessConsumerId: params.accessConsumerId,
            detailLevel: params.detailLevel,
            inputDigest: params.inputDigest,
            bundle,
            productRevision: this.env.CF_VERSION_METADATA.id,
            ctx: this.ctx,
          });
          const artifact = await putJsonArtifact(this.env, params.resultArtifactKey, evidence);
          return {
            evidenceRef: `sha256:${artifact.sha256}`,
            verdict: evidence.verdict,
            findings: evidence.findings.length,
            coverageViolations: evidence.coverage.violations.length,
          };
        },
      );

      await step.do("mark-evaluation-succeeded", async () => {
        await markEvaluationSucceeded({
          env: this.env,
          evaluationId: params.evaluationId,
          evidenceRef: analysis.evidenceRef,
          verdictJson: JSON.stringify(analysis.verdict),
        });
      });

      await step.do("delete-ephemeral-input", async () => {
        await deleteArtifact(this.env, params.inputArtifactKey);
      });

      return {
        evaluationId: params.evaluationId,
        status: "succeeded",
        evidenceRef: analysis.evidenceRef,
      };
    } catch (error) {
      const classified = classifyWorkflowError(error);
      await step
        .do("mark-evaluation-failed", async () => {
          await markEvaluationFailed({
            env: this.env,
            evaluationId: params.evaluationId,
            errorCode: classified.code,
            errorMessage: classified.message,
          });
        })
        .catch(() => undefined);
      await step
        .do("delete-failed-input-artifact", async () => {
          await deleteArtifact(this.env, params.inputArtifactKey);
        })
        .catch(() => undefined);
      throw error;
    }
  }
}

function classifyWorkflowError(error: unknown): {
  code: string;
  message: string;
  retryable: boolean;
} {
  if (error instanceof ServiceError) {
    return {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
    };
  }
  if (error instanceof Error) {
    return {
      code: "evaluation_failed",
      message: "Evaluation workflow failed without a typed error.",
      retryable: true,
    };
  }
  return {
    code: "evaluation_failed",
    message: "Evaluation workflow failed without a typed error.",
    retryable: true,
  };
}
