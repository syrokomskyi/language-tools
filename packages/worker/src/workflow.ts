import { WorkflowEntrypoint, WorkflowStep } from "cloudflare:workers";
import type { WorkflowEvent } from "cloudflare:workers";
import {
  decryptEvaluationChunkResult,
  decryptEvaluationInputBundle,
  decryptEvaluationInputChunk,
  decryptEvaluationInputControl,
  encryptEvaluationChunkResult,
  prepareEncryptedEvaluationInput,
} from "./lib/evaluation-chunks.js";
import {
  analyzeEvaluationChunk,
  buildEvaluationEvidence,
  validateEvaluationInputBundle,
} from "./lib/evaluation-engine.js";
import {
  deleteArtifact,
  deleteArtifactsByPrefix,
  getEvaluationJobById,
  markEvaluationFailed,
  markEvaluationInputArtifactDeleted,
  markEvaluationRunning,
  markEvaluationSucceeded,
  putJsonArtifact,
  readJsonArtifact,
} from "./lib/evaluation-store.js";
import { mapWithConcurrency } from "./lib/concurrency.js";
import { classifyWorkflowError } from "./lib/workflow-error.js";
import {
  EVALUATION_CHUNK_SCHEDULING_ALGORITHM,
  scheduleEvaluationChunks,
} from "./lib/evaluation-schedule.js";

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

type PreparedInputMetadata = {
  controlArtifactKey: string;
  sealedSourceArtifactKey: string;
  managedInputArtifactId?: string;
  chunks: ChunkWorkItem[];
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

      const preparation = await step.do(
        "prepare-evaluation-input",
        {
          retries: {
            limit: 2,
            delay: "10 seconds",
            backoff: "exponential",
          },
          timeout: "15 minutes",
        },
        async (): Promise<PreparedInputMetadata> => {
          const job = await getEvaluationJobById(this.env, params.evaluationId);
          if (!job) {
            throw new Error("evaluation job metadata is missing");
          }
          const envelope = await readJsonArtifact(this.env, job.inputArtifactKey);
          if (!envelope) {
            throw new Error("encrypted input bundle artifact is missing");
          }
          const managedInputArtifactId = managedInputArtifactIdFromKey(job.inputArtifactKey);
          const { bundle } = await decryptEvaluationInputBundle({
            envelope,
            bundleDigest: job.inputDigest,
            expectedArtifactId: managedInputArtifactId ?? params.evaluationId,
            kekMaterial: this.env.LANGUAGE_TOOLS_INPUT_KEK,
          });
          if (bundle.tenantNamespace !== job.tenantNamespace) {
            throw new Error("decrypted input bundle tenant does not match the evaluation job");
          }
          validateEvaluationInputBundle(bundle);

          const controlArtifactKey = `${inputPrefix}control.encrypted.json`;
          const preparedInput = await prepareEncryptedEvaluationInput({
            bundle,
            evaluationId: params.evaluationId,
            inputDigest: job.inputDigest,
            inputChunkKeyPrefix: `${inputPrefix}chunks/`,
            resultChunkKeyPrefix: resultChunkPrefix,
            kekMaterial: this.env.LANGUAGE_TOOLS_INPUT_KEK,
          });
          await mapWithConcurrency(preparedInput.chunks, 8, async (chunk) => {
            await putJsonArtifact(this.env, chunk.descriptor.artifactKey, chunk.envelope);
          });
          await putJsonArtifact(this.env, controlArtifactKey, preparedInput.controlEnvelope);
          return {
            controlArtifactKey,
            sealedSourceArtifactKey: job.inputArtifactKey,
            ...(managedInputArtifactId ? { managedInputArtifactId } : {}),
            chunks: preparedInput.chunks.map((chunk) => ({
              index: chunk.descriptor.index,
              artifactKey: chunk.descriptor.artifactKey,
              resultArtifactKey: chunk.descriptor.resultArtifactKey,
              documentCount: chunk.descriptor.documentCount,
              segmentCount: chunk.descriptor.segmentCount,
              charCount: chunk.descriptor.charCount,
            })),
          };
        },
      );

      await step.do(
        "delete-sealed-input-bundle",
        {
          retries: {
            limit: 2,
            delay: "10 seconds",
            backoff: "exponential",
          },
          timeout: "5 minutes",
        },
        async () => {
          await deleteArtifact(this.env, preparation.sealedSourceArtifactKey);
          if (preparation.managedInputArtifactId) {
            await markEvaluationInputArtifactDeleted({
              env: this.env,
              artifactId: preparation.managedInputArtifactId,
              deletedAt: new Date().toISOString(),
            });
          }
        },
      );

      const scheduledLanes = scheduleEvaluationChunks(preparation.chunks, CHUNK_STEP_PARALLELISM);
      const laneOutcomes = await Promise.all(
        scheduledLanes.map(async (lane) => {
          const outcomes: Array<{
            chunkIndex: number;
            findings: number;
            cacheHits: number;
            cacheMisses: number;
          }> = [];
          for (const item of lane.chunks) {
            outcomes.push(
              await step.do(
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
                  const controlEnvelope = await readJsonArtifact(
                    this.env,
                    preparation.controlArtifactKey,
                  );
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
            );
          }
          return outcomes;
        }),
      );
      const chunkOutcomes = laneOutcomes
        .flat()
        .sort((left, right) => left.chunkIndex - right.chunkIndex);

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
          const controlEnvelope = await readJsonArtifact(this.env, preparation.controlArtifactKey);
          if (!controlEnvelope) {
            throw new Error("encrypted input control artifact is missing");
          }
          const { control, dekBytes } = await decryptEvaluationInputControl({
            envelope: controlEnvelope,
            evaluationId: params.evaluationId,
            inputDigest: job.inputDigest,
            kekMaterial: this.env.LANGUAGE_TOOLS_INPUT_KEK,
          });
          const chunkResults = await mapWithConcurrency(preparation.chunks, 8, async (item) => {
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
        scheduling: {
          algorithm: EVALUATION_CHUNK_SCHEDULING_ALGORITHM,
          parallelism: scheduledLanes.length,
          lanes: scheduledLanes.map((lane) => ({
            laneIndex: lane.laneIndex,
            estimatedChars: lane.estimatedChars,
            segmentCount: lane.segmentCount,
            chunkIndexes: lane.chunks.map((chunk) => chunk.index),
          })),
        },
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
          await cleanupFailedEphemeralArtifacts(this.env, params.evaluationId);
        })
        .catch(() => undefined);
      throw error;
    }
  }
}

async function cleanupFailedEphemeralArtifacts(env: Env, evaluationId: string): Promise<void> {
  const inputPrefix = `input/evaluations/${evaluationId}/`;
  const resultChunkPrefix = `results/evaluations/${evaluationId}/chunks/`;
  const job = await getEvaluationJobById(env, evaluationId).catch(() => undefined);
  await deleteArtifactsByPrefix(env, inputPrefix).catch(() => undefined);
  await deleteArtifactsByPrefix(env, resultChunkPrefix).catch(() => undefined);
  if (job && !job.inputArtifactKey.startsWith(inputPrefix)) {
    await deleteArtifact(env, job.inputArtifactKey).catch(() => undefined);
  }
  const managedInputArtifactId = job
    ? managedInputArtifactIdFromKey(job.inputArtifactKey)
    : undefined;
  if (managedInputArtifactId) {
    await markEvaluationInputArtifactDeleted({
      env,
      artifactId: managedInputArtifactId,
      deletedAt: new Date().toISOString(),
    }).catch(() => undefined);
  }
}

function managedInputArtifactIdFromKey(key: string): string | undefined {
  return /^input\/artifacts\/([^/]+)\.encrypted\.json$/.exec(key)?.[1];
}
