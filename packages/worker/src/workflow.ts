import { WorkflowEntrypoint, WorkflowStep } from "cloudflare:workers";
import type { WorkflowEvent } from "cloudflare:workers";
import {
  decryptEvaluationChunkResult,
  decryptEvaluationInputChunk,
  decryptEvaluationInputControl,
  encryptEvaluationChunkResult,
} from "./lib/evaluation-chunks.js";
import { analyzeEvaluationChunk, buildEvaluationEvidence } from "./lib/evaluation-engine.js";
import {
  deleteArtifactsByPrefix,
  getEvaluationJobById,
  markEvaluationFailed,
  markEvaluationRunning,
  markEvaluationSucceeded,
  putJsonArtifact,
  readJsonArtifact,
} from "./lib/evaluation-store.js";
import { mapWithConcurrency } from "./lib/concurrency.js";
import { ServiceError } from "./lib/service-error.js";

export type EvaluationWorkflowParams = {
  evaluationId: string;
};

const CHUNK_STEP_PARALLELISM = 2;

type ChunkWorkItem = {
  index: number;
  artifactKey: string;
  resultArtifactKey: string;
  documentCount: number;
  segmentCount: number;
  charCount: number;
};

export class EvaluationWorkflow extends WorkflowEntrypoint<Env, EvaluationWorkflowParams> {
  override async run(
    event: Readonly<WorkflowEvent<EvaluationWorkflowParams>>,
    step: WorkflowStep,
  ): Promise<unknown> {
    const params = event.payload;
    const inputPrefix = `input/evaluations/${params.evaluationId}/`;
    const resultChunkPrefix = `results/evaluations/${params.evaluationId}/chunks/`;
    try {
      await step.do("mark-evaluation-running", async () => {
        await markEvaluationRunning(this.env, params.evaluationId);
      });

      const controlMetadata = await step.do(
        "read-input-control-metadata",
        {
          retries: {
            limit: 2,
            delay: "10 seconds",
            backoff: "exponential",
          },
          timeout: "5 minutes",
        },
        async (): Promise<{ chunks: ChunkWorkItem[] }> => {
          const job = await getEvaluationJobById(this.env, params.evaluationId);
          if (!job) {
            throw new Error("evaluation job metadata is missing");
          }
          const envelope = await readJsonArtifact(this.env, job.inputArtifactKey);
          if (!envelope) {
            throw new Error("encrypted input control artifact is missing");
          }
          const { control } = await decryptEvaluationInputControl({
            envelope,
            evaluationId: params.evaluationId,
            inputDigest: job.inputDigest,
            kekMaterial: this.env.LANGUAGE_TOOLS_INPUT_KEK,
          });
          return {
            chunks: control.chunks.map((chunk) => ({
              index: chunk.index,
              artifactKey: chunk.artifactKey,
              resultArtifactKey: chunk.resultArtifactKey,
              documentCount: chunk.documentCount,
              segmentCount: chunk.segmentCount,
              charCount: chunk.charCount,
            })),
          };
        },
      );

      const chunkOutcomes: Array<{
        chunkIndex: number;
        findings: number;
        cacheHits: number;
        cacheMisses: number;
      }> = [];
      for (
        let batchStart = 0;
        batchStart < controlMetadata.chunks.length;
        batchStart += CHUNK_STEP_PARALLELISM
      ) {
        const batch = controlMetadata.chunks.slice(batchStart, batchStart + CHUNK_STEP_PARALLELISM);
        const batchOutcomes = await Promise.all(
          batch.map((item) =>
            step.do(
              `analyze-input-chunk-${String(item.index).padStart(6, "0")}`,
              {
                retries: {
                  limit: 2,
                  delay: "10 seconds",
                  backoff: "exponential",
                },
                timeout: "15 minutes",
              },
              async () => {
                const job = await getEvaluationJobById(this.env, params.evaluationId);
                if (!job) {
                  throw new Error("evaluation job metadata is missing");
                }
                const controlEnvelope = await readJsonArtifact(this.env, job.inputArtifactKey);
                if (!controlEnvelope) {
                  throw new Error("encrypted input control artifact is missing");
                }
                const { control } = await decryptEvaluationInputControl({
                  envelope: controlEnvelope,
                  evaluationId: params.evaluationId,
                  inputDigest: job.inputDigest,
                  kekMaterial: this.env.LANGUAGE_TOOLS_INPUT_KEK,
                });
                const envelope = await readJsonArtifact(this.env, item.artifactKey);
                if (!envelope) {
                  throw new Error("encrypted input chunk artifact is missing");
                }
                const { chunk, dekBytes } = await decryptEvaluationInputChunk({
                  envelope,
                  evaluationId: params.evaluationId,
                  inputDigest: job.inputDigest,
                  chunkIndex: item.index,
                  kekMaterial: this.env.LANGUAGE_TOOLS_INPUT_KEK,
                });
                const result = await analyzeEvaluationChunk({
                  tenantScope: job.tenantScope,
                  policy: control.policy,
                  chunk,
                  ctx: this.ctx,
                  env: this.env,
                });
                const encryptedResult = await encryptEvaluationChunkResult({
                  result,
                  evaluationId: params.evaluationId,
                  inputDigest: job.inputDigest,
                  chunkIndex: item.index,
                  dekBytes,
                });
                await putJsonArtifact(this.env, item.resultArtifactKey, encryptedResult);
                return {
                  chunkIndex: item.index,
                  findings: result.findings.length,
                  cacheHits: result.cache.hits,
                  cacheMisses: result.cache.misses,
                };
              },
            ),
          ),
        );
        chunkOutcomes.push(...batchOutcomes);
      }

      const analysis = await step.do(
        "aggregate-encrypted-chunk-results",
        {
          retries: {
            limit: 2,
            delay: "10 seconds",
            backoff: "exponential",
          },
          timeout: "15 minutes",
        },
        async () => {
          const job = await getEvaluationJobById(this.env, params.evaluationId);
          if (!job) {
            throw new Error("evaluation job metadata is missing");
          }
          const controlEnvelope = await readJsonArtifact(this.env, job.inputArtifactKey);
          if (!controlEnvelope) {
            throw new Error("encrypted input control artifact is missing");
          }
          const { control, dekBytes } = await decryptEvaluationInputControl({
            envelope: controlEnvelope,
            evaluationId: params.evaluationId,
            inputDigest: job.inputDigest,
            kekMaterial: this.env.LANGUAGE_TOOLS_INPUT_KEK,
          });
          const chunkResults = await mapWithConcurrency(controlMetadata.chunks, 8, async (item) => {
            const encryptedResult = await readJsonArtifact(this.env, item.resultArtifactKey);
            if (!encryptedResult) {
              throw new Error("encrypted chunk result artifact is missing");
            }
            return decryptEvaluationChunkResult({
              payload: encryptedResult,
              evaluationId: params.evaluationId,
              inputDigest: job.inputDigest,
              chunkIndex: item.index,
              dekBytes,
            });
          });
          const evidence = await buildEvaluationEvidence({
            evaluationId: params.evaluationId,
            tenantNamespace: job.tenantNamespace,
            detailLevel: job.detailLevel,
            inputDigest: job.inputDigest,
            control,
            chunkResults,
            productRevision: this.env.CF_VERSION_METADATA.id,
          });
          const artifact = await putJsonArtifact(this.env, job.resultArtifactKey, evidence);
          return {
            evidenceRef: `sha256:${artifact.sha256}`,
            verdict: evidence.verdict,
            findings: evidence.findings.length,
            coverageViolations: evidence.coverage.violations.length,
            cache: {
              hits: evidence.cache.hits,
              misses: evidence.cache.misses,
            },
          };
        },
      );

      await step.do(
        "delete-ephemeral-input-and-chunk-results",
        {
          retries: {
            limit: 2,
            delay: "10 seconds",
            backoff: "exponential",
          },
          timeout: "5 minutes",
        },
        async () => {
          await deleteArtifactsByPrefix(this.env, inputPrefix);
          await deleteArtifactsByPrefix(this.env, resultChunkPrefix);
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

      return {
        evaluationId: params.evaluationId,
        status: "succeeded",
        evidenceRef: analysis.evidenceRef,
        chunks: chunkOutcomes.length,
        cache: analysis.cache,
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
        .do("delete-failed-ephemeral-artifacts", async () => {
          await deleteArtifactsByPrefix(this.env, inputPrefix);
          await deleteArtifactsByPrefix(this.env, resultChunkPrefix);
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
