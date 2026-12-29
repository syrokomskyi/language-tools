import {
  aggregateExcludedUnitsAccounting,
  aggregateExcludedUnitsAccountingSchema,
  editorialPolicySchema,
  evaluationBaselineSchema,
  evaluationCoverageFactSchema,
  evaluationCoverageViolationSchema,
  evaluationDocumentSchema,
  evaluationFindingSchema,
  inputBundleCounts,
  inputBundleSchema,
  unitRegistryRevisionProvenanceSchema,
  type EditorialPolicy,
  type EvaluationCoverageFact,
  type EvaluationFinding,
  type InputBundle,
} from "@warpgogol/language-tools";
import { z } from "zod";
import {
  INPUT_BUNDLE_ENVELOPE_SCHEMA,
  canonicalJson,
  createWrappedInputKey,
  decryptPayloadWithDek,
  encryptPayloadWithDek,
  evaluationPayloadAad,
  inputBundlePayloadAad,
  sha256Hex,
  unwrapInputKey,
  type EncryptedInputBundleEnvelope,
  type EncryptedInputEnvelope,
  type EncryptedPayload,
} from "./evaluation-crypto.js";

export const EVALUATION_CHUNK_MAX_UNITS = 128;
export const EVALUATION_CHUNK_MAX_CHARS = 64_000;

const INPUT_CONTROL_SCHEMA = "language-tools/evaluation-input-control@2";
const INPUT_CHUNK_SCHEMA = "language-tools/evaluation-input-chunk@2";
const CHUNK_RESULT_SCHEMA = "language-tools/evaluation-chunk-result@2";

const digestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/);

export const evaluationInputChunkDescriptorSchema = z.strictObject({
  index: z.number().int().nonnegative(),
  artifactKey: z.string().min(1),
  resultArtifactKey: z.string().min(1),
  digest: digestSchema,
  documentCount: z.number().int().positive(),
  unitCount: z.number().int().positive(),
  charCount: z.number().int().positive(),
});

export const evaluationInputControlSchema = z.strictObject({
  schema: z.literal(INPUT_CONTROL_SCHEMA),
  bundleRevision: z.string().min(1).max(256),
  tenantNamespace: z.string().min(1).max(128),
  createdAt: z.string().datetime(),
  corpusSchema: z.string().min(1).max(256),
  policy: editorialPolicySchema,
  baseline: evaluationBaselineSchema,
  editorial: z.strictObject({
    revision: z.string().min(1).max(256),
  }),
  inputDigests: z.strictObject({
    bundle: digestSchema,
    corpus: digestSchema,
    policy: digestSchema,
    baseline: digestSchema,
  }),
  counts: z.strictObject({
    documents: z.number().int().positive(),
    evaluatedUnits: z.number().int().nonnegative(),
    excludedUnits: z.number().int().nonnegative(),
    chars: z.number().int().nonnegative(),
  }),
  excludedUnits: aggregateExcludedUnitsAccountingSchema,
  unitRegistryRevisions: z.array(unitRegistryRevisionProvenanceSchema).min(1),
  chunks: z.array(evaluationInputChunkDescriptorSchema),
});

export const evaluationInputChunkSchema = z.strictObject({
  schema: z.literal(INPUT_CHUNK_SCHEMA),
  chunkIndex: z.number().int().nonnegative(),
  totalChunks: z.number().int().positive(),
  documents: z.array(evaluationDocumentSchema).min(1),
});

export const evaluationChunkCacheEvidenceSchema = z.strictObject({
  status: z.enum(["enabled", "disabled"]),
  hits: z.number().int().nonnegative(),
  misses: z.number().int().nonnegative(),
  writeFailures: z.number().int().nonnegative(),
  invalidArtifacts: z.number().int().nonnegative(),
  lookupFailures: z.number().int().nonnegative(),
  artifactIds: z.array(z.string().regex(/^sha256:[a-f0-9]{64}$/)),
});

export const evaluationChunkResultSchema = z.strictObject({
  schema: z.literal(CHUNK_RESULT_SCHEMA),
  chunkIndex: z.number().int().nonnegative(),
  coverageFacts: z.array(evaluationCoverageFactSchema),
  coverageViolations: z.array(evaluationCoverageViolationSchema),
  findings: z.array(evaluationFindingSchema),
  suppressedFindings: z.number().int().nonnegative(),
  cache: evaluationChunkCacheEvidenceSchema,
});

export type EvaluationInputControl = z.infer<typeof evaluationInputControlSchema>;
export type EvaluationInputChunk = z.infer<typeof evaluationInputChunkSchema>;
export type EvaluationChunkResult = z.infer<typeof evaluationChunkResultSchema>;
export type EvaluationInputChunkDescriptor = z.infer<typeof evaluationInputChunkDescriptorSchema>;

export type PreparedEvaluationInput = {
  control: EvaluationInputControl;
  controlEnvelope: EncryptedInputEnvelope;
  chunks: Array<{
    descriptor: EvaluationInputChunkDescriptor;
    envelope: EncryptedInputEnvelope;
  }>;
};

export async function encryptEvaluationInputBundle(options: {
  bundle: InputBundle;
  artifactId: string;
  bundleDigest: string;
  kekMaterial: string;
}): Promise<EncryptedInputBundleEnvelope> {
  const { dekBytes, keyWrap } = await createWrappedInputKey(options.kekMaterial);
  const payload = await encryptPayloadWithDek({
    plaintext: canonicalJson(options.bundle),
    dekBytes,
    aad: inputBundlePayloadAad({
      artifactId: options.artifactId,
      bundleDigest: options.bundleDigest,
    }),
  });
  return {
    schema: INPUT_BUNDLE_ENVELOPE_SCHEMA,
    kekVersion: "v1",
    artifactId: options.artifactId,
    keyWrap,
    payload,
  };
}

export async function decryptEvaluationInputBundle(options: {
  envelope: unknown;
  bundleDigest: string;
  kekMaterial: string;
  expectedArtifactId?: string;
}): Promise<{ bundle: InputBundle; artifactId: string }> {
  const envelope = parseInputBundleEnvelope(options.envelope);
  if (options.expectedArtifactId && envelope.artifactId !== options.expectedArtifactId) {
    throw new Error(
      "encrypted input bundle artifact identity does not match the expected artifact",
    );
  }
  const dekBytes = await unwrapInputKey({
    keyWrap: envelope.keyWrap,
    kekMaterial: options.kekMaterial,
  });
  const plaintext = await decryptPayloadWithDek({
    payload: envelope.payload,
    dekBytes,
    aad: inputBundlePayloadAad({
      artifactId: envelope.artifactId,
      bundleDigest: options.bundleDigest,
    }),
  });
  const bundle = parseJsonWithSchema(plaintext, inputBundleSchema, "input bundle");
  const canonicalBundle = canonicalJson(bundle);
  const actualDigest = `sha256:${await sha256Hex(canonicalBundle)}`;
  if (actualDigest !== options.bundleDigest) {
    throw new Error("decrypted input bundle digest does not match the evaluated reference");
  }
  return { bundle, artifactId: envelope.artifactId };
}

export async function prepareEncryptedEvaluationInput(options: {
  bundle: InputBundle;
  evaluationId: string;
  inputDigest: string;
  inputChunkKeyPrefix: string;
  resultChunkKeyPrefix: string;
  kekMaterial: string;
}): Promise<PreparedEvaluationInput> {
  const chunkPayloads = createEvaluationInputChunks(options.bundle);
  const { dekBytes, keyWrap } = await createWrappedInputKey(options.kekMaterial);
  const encryptedChunks: PreparedEvaluationInput["chunks"] = [];

  for (const chunk of chunkPayloads) {
    const plaintext = canonicalJson(chunk);
    const digest = `sha256:${await sha256Hex(plaintext)}`;
    const artifactKey = `${options.inputChunkKeyPrefix}${String(chunk.chunkIndex).padStart(6, "0")}.encrypted.json`;
    const resultArtifactKey = `${options.resultChunkKeyPrefix}${String(chunk.chunkIndex).padStart(6, "0")}.encrypted.json`;
    const payload = await encryptPayloadWithDek({
      plaintext,
      dekBytes,
      aad: evaluationPayloadAad({
        purpose: "input-chunk",
        evaluationId: options.evaluationId,
        inputDigest: options.inputDigest,
        chunkIndex: chunk.chunkIndex,
      }),
    });
    encryptedChunks.push({
      descriptor: {
        index: chunk.chunkIndex,
        artifactKey,
        resultArtifactKey,
        digest,
        documentCount: chunk.documents.length,
        unitCount: chunk.documents.reduce((sum, document) => sum + document.units.length, 0),
        charCount: chunk.documents.reduce(
          (sum, document) =>
            sum + document.units.reduce((inner, unit) => inner + unit.text.length, 0),
          0,
        ),
      },
      envelope: {
        schema: "language-tools/encrypted-input@1",
        kekVersion: "v1",
        keyWrap,
        payload,
      },
    });
  }

  const [corpusDigest, policyDigest, baselineDigest, excludedUnits] = await Promise.all([
    sha256Hex(canonicalJson(options.bundle.corpus)),
    sha256Hex(canonicalJson(options.bundle.policy)),
    sha256Hex(canonicalJson(options.bundle.baseline)),
    aggregateExcludedUnitsAccounting(options.bundle.corpus.documents),
  ]);
  const counts = inputBundleCounts(options.bundle);
  const control: EvaluationInputControl = {
    schema: INPUT_CONTROL_SCHEMA,
    bundleRevision: options.bundle.bundleRevision,
    tenantNamespace: options.bundle.tenantNamespace,
    createdAt: options.bundle.createdAt,
    corpusSchema: options.bundle.corpus.schema,
    policy: options.bundle.policy,
    baseline: options.bundle.baseline,
    editorial: options.bundle.editorial,
    inputDigests: {
      bundle: options.inputDigest,
      corpus: `sha256:${corpusDigest}`,
      policy: `sha256:${policyDigest}`,
      baseline: `sha256:${baselineDigest}`,
    },
    counts,
    excludedUnits,
    unitRegistryRevisions: options.bundle.corpus.documents.map((document) => ({
      documentId: document.documentId,
      unitRegistryRevision: document.unitRegistryRevision,
    })),
    chunks: encryptedChunks.map((chunk) => chunk.descriptor),
  };
  // Fail preparation atomically: a control object that does not satisfy its
  // own schema must surface here, before encryption and before the sealed
  // source input can be consumed, never inside a later chunk or aggregate step.
  evaluationInputControlSchema.parse(control);
  const controlPayload = await encryptPayloadWithDek({
    plaintext: canonicalJson(control),
    dekBytes,
    aad: evaluationPayloadAad({
      purpose: "input-control",
      evaluationId: options.evaluationId,
      inputDigest: options.inputDigest,
    }),
  });

  return {
    control,
    controlEnvelope: {
      schema: "language-tools/encrypted-input@1",
      kekVersion: "v1",
      keyWrap,
      payload: controlPayload,
    },
    chunks: encryptedChunks,
  };
}

export function createEvaluationInputChunks(bundle: InputBundle): EvaluationInputChunk[] {
  type FlatUnit = {
    document: InputBundle["corpus"]["documents"][number];
    unit: InputBundle["corpus"]["documents"][number]["units"][number];
  };
  const flat: FlatUnit[] = [];
  for (const document of bundle.corpus.documents) {
    for (const unit of document.units) {
      flat.push({ document, unit });
    }
  }

  const groups: FlatUnit[][] = [];
  let current: FlatUnit[] = [];
  let currentChars = 0;
  const flush = () => {
    if (current.length > 0) {
      groups.push(current);
      current = [];
      currentChars = 0;
    }
  };
  for (const item of flat) {
    if (
      current.length > 0 &&
      (current.length >= EVALUATION_CHUNK_MAX_UNITS ||
        currentChars + item.unit.text.length > EVALUATION_CHUNK_MAX_CHARS)
    ) {
      flush();
    }
    current.push(item);
    currentChars += item.unit.text.length;
  }
  flush();

  return groups.map((entries, chunkIndex) => {
    const documents: EvaluationInputChunk["documents"] = [];
    for (const entry of entries) {
      const last = documents[documents.length - 1];
      if (last?.documentId === entry.document.documentId) {
        last.units.push(entry.unit);
      } else {
        documents.push({
          documentId: entry.document.documentId,
          unitRegistryRevision: entry.document.unitRegistryRevision,
          ...(entry.document.lang ? { lang: entry.document.lang } : {}),
          units: [entry.unit],
        });
      }
    }
    return {
      schema: INPUT_CHUNK_SCHEMA,
      chunkIndex,
      totalChunks: groups.length,
      documents,
    };
  });
}

export async function decryptEvaluationInputControl(options: {
  envelope: unknown;
  evaluationId: string;
  inputDigest: string;
  kekMaterial: string;
}): Promise<{ control: EvaluationInputControl; dekBytes: Uint8Array<ArrayBuffer> }> {
  const envelope = parseInputEnvelope(options.envelope);
  const dekBytes = await unwrapInputKey({
    keyWrap: envelope.keyWrap,
    kekMaterial: options.kekMaterial,
  });
  const plaintext = await decryptPayloadWithDek({
    payload: envelope.payload,
    dekBytes,
    aad: evaluationPayloadAad({
      purpose: "input-control",
      evaluationId: options.evaluationId,
      inputDigest: options.inputDigest,
    }),
  });
  return {
    control: parseJsonWithSchema(plaintext, evaluationInputControlSchema, "input control"),
    dekBytes,
  };
}

export async function decryptEvaluationInputChunk(options: {
  envelope: unknown;
  evaluationId: string;
  inputDigest: string;
  chunkIndex: number;
  kekMaterial: string;
}): Promise<{ chunk: EvaluationInputChunk; dekBytes: Uint8Array<ArrayBuffer> }> {
  const envelope = parseInputEnvelope(options.envelope);
  const dekBytes = await unwrapInputKey({
    keyWrap: envelope.keyWrap,
    kekMaterial: options.kekMaterial,
  });
  const plaintext = await decryptPayloadWithDek({
    payload: envelope.payload,
    dekBytes,
    aad: evaluationPayloadAad({
      purpose: "input-chunk",
      evaluationId: options.evaluationId,
      inputDigest: options.inputDigest,
      chunkIndex: options.chunkIndex,
    }),
  });
  const chunk = parseJsonWithSchema(plaintext, evaluationInputChunkSchema, "input chunk");
  if (chunk.chunkIndex !== options.chunkIndex) {
    throw new Error("decrypted input chunk index does not match the requested chunk");
  }
  return { chunk, dekBytes };
}

export async function encryptEvaluationChunkResult(options: {
  result: EvaluationChunkResult;
  evaluationId: string;
  inputDigest: string;
  chunkIndex: number;
  dekBytes: Uint8Array<ArrayBuffer>;
}): Promise<EncryptedPayload> {
  return encryptPayloadWithDek({
    plaintext: canonicalJson(options.result),
    dekBytes: options.dekBytes,
    aad: evaluationPayloadAad({
      purpose: "chunk-result",
      evaluationId: options.evaluationId,
      inputDigest: options.inputDigest,
      chunkIndex: options.chunkIndex,
    }),
  });
}

export async function decryptEvaluationChunkResult(options: {
  payload: unknown;
  evaluationId: string;
  inputDigest: string;
  chunkIndex: number;
  dekBytes: Uint8Array<ArrayBuffer>;
}): Promise<EvaluationChunkResult> {
  const plaintext = await decryptPayloadWithDek({
    payload: options.payload,
    dekBytes: options.dekBytes,
    aad: evaluationPayloadAad({
      purpose: "chunk-result",
      evaluationId: options.evaluationId,
      inputDigest: options.inputDigest,
      chunkIndex: options.chunkIndex,
    }),
  });
  const result = parseJsonWithSchema(plaintext, evaluationChunkResultSchema, "chunk result");
  if (result.chunkIndex !== options.chunkIndex) {
    throw new Error("decrypted chunk result index does not match the requested chunk");
  }
  return result;
}

function parseInputBundleEnvelope(value: unknown): EncryptedInputBundleEnvelope {
  const envelope = value as Partial<EncryptedInputBundleEnvelope> | undefined;
  if (
    !envelope ||
    envelope.schema !== INPUT_BUNDLE_ENVELOPE_SCHEMA ||
    envelope.kekVersion !== "v1" ||
    typeof envelope.artifactId !== "string" ||
    envelope.artifactId.length === 0
  ) {
    throw new Error("encrypted input bundle envelope is invalid or unsupported");
  }
  return envelope as EncryptedInputBundleEnvelope;
}

function parseInputEnvelope(value: unknown): EncryptedInputEnvelope {
  const envelope = value as Partial<EncryptedInputEnvelope> | undefined;
  if (
    !envelope ||
    envelope.schema !== "language-tools/encrypted-input@1" ||
    envelope.kekVersion !== "v1"
  ) {
    throw new Error("encrypted evaluation input envelope is invalid or unsupported");
  }
  return envelope as EncryptedInputEnvelope;
}

function parseJsonWithSchema<T>(plaintext: string, schema: z.ZodType<T>, label: string): T {
  let payload: unknown;
  try {
    payload = JSON.parse(plaintext);
  } catch {
    throw new Error(`decrypted ${label} is not valid JSON`);
  }
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new Error(`decrypted ${label} does not match the typed internal contract`);
  }
  return parsed.data;
}
