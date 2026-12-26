import { z } from "zod";
import { capabilityCompositionSchema } from "./capability.js";
import { DETAIL_LEVELS, LANGUAGE_STATUSES } from "./constants.js";

export const languageCodeSchema = z
  .string()
  .regex(/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/, "expected lowercase short language id");

export const detailLevelSchema = z.enum(DETAIL_LEVELS);
export const languageStatusSchema = z.enum(LANGUAGE_STATUSES);

export const tenantNamespaceSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-z0-9][a-z0-9._-]*$/, "tenantNamespace must be lowercase opaque id");

export const opaqueIdSchema = z.string().min(1).max(256);

export const sha256DigestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/);

export const segmentKindSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9._-]*$/, "segment kind must be lowercase typed metadata");

export const checkSegmentSchema = z.strictObject({
  segmentId: opaqueIdSchema,
  text: z.string().min(1),
  lang: languageCodeSchema.optional(),
  kind: segmentKindSchema.optional(),
  locator: z
    .strictObject({
      label: z.string().min(1).max(256).optional(),
    })
    .optional(),
});

export const checkRequestSchema = z
  .strictObject({
    schema: z.literal("language-tools/check-request@1"),
    tenantNamespace: tenantNamespaceSchema,
    documentId: opaqueIdSchema,
    lang: languageCodeSchema.optional(),
    detailLevel: detailLevelSchema.optional(),
    profile: z.literal("proofread").optional(),
    segments: z.array(checkSegmentSchema).min(1),
  })
  .superRefine((value, ctx) => {
    const seenSegmentIds = new Set<string>();
    value.segments.forEach((segment, index) => {
      if (seenSegmentIds.has(segment.segmentId)) {
        ctx.addIssue({
          code: "custom",
          path: ["segments", index, "segmentId"],
          message: "segmentId must be unique within a document",
        });
      }
      seenSegmentIds.add(segment.segmentId);
      if (!segment.lang && !value.lang) {
        ctx.addIssue({
          code: "custom",
          path: ["segments", index, "lang"],
          message: "segment language is required when document lang is absent",
        });
      }
    });
  });

export const coverageFactSchema = z.object({
  segmentId: opaqueIdSchema,
  lang: languageCodeSchema,
  status: languageStatusSchema,
  checked: z.boolean(),
  reason: z.string().optional(),
});

export const coverageSchema = z.object({
  status: z.enum(["covered", "partially-covered", "uncovered"]),
  facts: z.array(coverageFactSchema),
});

export const findingSchema = z.object({
  fingerprint: z.string().min(1),
  rule: z.object({
    id: z.string().min(1),
    category: z.string().optional(),
  }),
  message: z.string(),
  issueType: z.string().optional(),
  offset: z.number().int().nonnegative(),
  length: z.number().int().nonnegative(),
  matchedText: z.string(),
  matchedTextTruncated: z.boolean().optional(),
  replacements: z.array(z.string()),
  provenance: z
    .object({
      backend: z.literal("languagetool"),
      serverVersion: z.string(),
    })
    .optional(),
});

export const cacheMetadataSchema = z.object({
  status: z.enum(["hit", "miss", "disabled"]),
  artifactId: z.string().optional(),
});

export const checkResultSchema = z.object({
  segmentId: opaqueIdSchema,
  lang: languageCodeSchema,
  capabilityRevision: z.string(),
  cache: cacheMetadataSchema,
  findings: z.array(findingSchema),
  diagnostics: z
    .object({
      timings: z
        .object({
          backendMs: z.number().nonnegative(),
          totalMs: z.number().nonnegative(),
        })
        .optional(),
      backend: z
        .object({
          instance: z.string().optional(),
          pool: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
});

export const checkResponseSchema = z.object({
  schema: z.literal("language-tools/check-response@1"),
  tenantNamespace: tenantNamespaceSchema,
  documentId: opaqueIdSchema,
  detailLevel: detailLevelSchema,
  coverage: coverageSchema,
  results: z.array(checkResultSchema),
});

export const healthResponseSchema = z.object({
  schema: z.literal("language-tools/health@1"),
  status: z.enum(["ok", "degraded", "error"]),
  service: z.literal("language-tools"),
  contractVersion: z.literal("v1"),
  productRevision: z.string(),
  backend: z.object({
    status: z.enum(["ok", "degraded", "error"]),
    mode: z.enum(["standby", "starting", "warm", "unknown"]).optional(),
    capabilityRevision: z.string(),
  }),
});

export const capabilityLanguageSchema = z.object({
  lang: languageCodeSchema,
  status: languageStatusSchema,
  backend: z
    .object({
      kind: z.literal("languagetool"),
      serverVersion: z.string(),
    })
    .optional(),
  supports: z.object({
    spelling: z.boolean(),
    grammar: z.boolean(),
    style: z.boolean(),
    punctuation: z.boolean(),
  }),
  evidence: z
    .object({
      publicGoldens: z.enum(["pass", "fail", "not-run"]),
      privateConformance: z.enum(["pass", "fail", "not-run", "not-applicable"]),
    })
    .optional(),
});

export const capabilitiesResponseSchema = z.object({
  schema: z.literal("language-tools/capabilities@1"),
  generatedAt: z.string(),
  capabilityRevision: z.string(),
  capabilityComposition: z.strictObject({
    digest: sha256DigestSchema,
    inputs: capabilityCompositionSchema,
  }),
  interactiveMetering: z.strictObject({
    revision: z.string().min(1),
    enforcement: z.literal("measurement-only"),
    metadataRetentionDays: z.number().int().positive(),
  }),
  productionControls: z.strictObject({
    revision: z.string().min(1),
    asynchronousEvaluations: z.strictObject({
      enforcement: z.literal("baseline-enforced"),
      maxInflightEvaluationsPerTenant: z.number().int().positive(),
      maxInflightEvaluationsGlobal: z.number().int().positive(),
      maxEvaluationsPerTenantPerHour: z.number().int().positive(),
      maxEvaluationsPerTenantPerDay: z.number().int().positive(),
    }),
    interactiveChecks: z.strictObject({
      meteringEnforcement: z.literal("measurement-only"),
      frequencyCapEnforcement: z.literal("not-configured"),
      costCapEnforcement: z.literal("not-configured"),
    }),
    backend: z.strictObject({
      maxConcurrentRequests: z.number().int().positive(),
      burstRequests: z.number().int().positive(),
      sustainedRequestsPerSecond: z.number().positive(),
      circuitFailureThreshold: z.number().int().positive(),
      circuitCooldownMs: z.number().int().positive(),
    }),
    resultBytes: z.strictObject({
      maxCheckResponseBytes: z.number().int().positive(),
      maxEvaluationEvidenceBytes: z.number().int().positive(),
      maxEvaluationResultBytes: z.number().int().positive(),
    }),
  }),
  languages: z.array(capabilityLanguageSchema),
});

export const evaluationDocumentSchema = z.strictObject({
  documentId: opaqueIdSchema,
  lang: languageCodeSchema.optional(),
  segments: z.array(checkSegmentSchema).min(1),
});

export const editorialPolicyScopeSchema = z.strictObject({
  lang: languageCodeSchema.optional(),
  ruleId: z.string().min(1).max(256).optional(),
  segmentKind: segmentKindSchema.optional(),
  documentGlob: z.string().min(1).max(512).optional(),
});

export const editorialPolicySchema = z.strictObject({
  schema: z.literal("language-tools/editorial-policy@1"),
  allowTerms: z
    .array(
      z.strictObject({
        term: z.string().min(1).max(256),
        reason: z.string().min(1).max(1024),
        scope: editorialPolicyScopeSchema.optional(),
      }),
    )
    .default([]),
  disabledRules: z
    .array(
      z.strictObject({
        ruleId: z.string().min(1).max(256),
        reason: z.string().min(1).max(1024),
        scope: editorialPolicyScopeSchema.optional(),
      }),
    )
    .default([])
    .refine(
      (entries) =>
        entries.every((entry) => !entry.scope?.ruleId || entry.scope.ruleId === entry.ruleId),
      {
        message: "disabledRules scope.ruleId must match the entry ruleId when present",
      },
    ),
  coverage: z
    .array(
      z
        .strictObject({
          lang: languageCodeSchema,
          rule: z.enum(["require-verified", "allow-spell-only", "allow-uncovered"]),
          expiresAt: z.string().datetime().optional(),
          reason: z.string().min(1).max(1024).optional(),
        })
        .superRefine((value, ctx) => {
          if (value.rule === "allow-uncovered") {
            if (!value.expiresAt) {
              ctx.addIssue({
                code: "custom",
                path: ["expiresAt"],
                message: "allow-uncovered requires an expiry date",
              });
            }
            if (!value.reason) {
              ctx.addIssue({
                code: "custom",
                path: ["reason"],
                message: "allow-uncovered requires an operator reason",
              });
            }
          }
        }),
    )
    .default([]),
});

export const evaluationBaselineEntrySchema = z.strictObject({
  fingerprint: z.string().min(1).max(256),
  note: z.string().min(1).max(1024).optional(),
});

export const inputBundleSchema = z
  .strictObject({
    schema: z.literal("language-tools/input-bundle@1"),
    bundleRevision: z.string().min(1).max(256),
    tenantNamespace: tenantNamespaceSchema,
    createdAt: z.string().datetime(),
    corpus: z.strictObject({
      schema: z.string().min(1).max(256),
      documents: z.array(evaluationDocumentSchema).min(1),
    }),
    policy: editorialPolicySchema,
    baseline: z.strictObject({
      schema: z.string().min(1).max(256),
      entries: z.array(evaluationBaselineEntrySchema).default([]),
    }),
    editorial: z.strictObject({
      revision: z.string().min(1).max(256),
    }),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    value.baseline.entries.forEach((entry, index) => {
      if (seen.has(entry.fingerprint)) {
        ctx.addIssue({
          code: "custom",
          path: ["baseline", "entries", index, "fingerprint"],
          message: "baseline fingerprints must be unique in v1",
        });
      }
      seen.add(entry.fingerprint);
    });
    const seenDocumentIds = new Set<string>();
    value.corpus.documents.forEach((document, documentIndex) => {
      if (seenDocumentIds.has(document.documentId)) {
        ctx.addIssue({
          code: "custom",
          path: ["corpus", "documents", documentIndex, "documentId"],
          message: "documentId must be unique within an input bundle",
        });
      }
      seenDocumentIds.add(document.documentId);
      const seenSegmentIds = new Set<string>();
      document.segments.forEach((segment, segmentIndex) => {
        if (seenSegmentIds.has(segment.segmentId)) {
          ctx.addIssue({
            code: "custom",
            path: ["corpus", "documents", documentIndex, "segments", segmentIndex, "segmentId"],
            message: "segmentId must be unique within a document",
          });
        }
        seenSegmentIds.add(segment.segmentId);
        if (!segment.lang && !document.lang) {
          ctx.addIssue({
            code: "custom",
            path: ["corpus", "documents", documentIndex, "segments", segmentIndex, "lang"],
            message: "segment language is required when document lang is absent",
          });
        }
      });
    });
  });

export const evaluationClientMetadataSchema = z.strictObject({
  name: z.string().min(1).max(128),
  version: z.string().min(1).max(64),
});

export const evaluationInputBundleReferenceSchema = z.strictObject({
  artifactId: z.string().min(1).max(128),
  bundleDigest: sha256DigestSchema,
});

export const evaluationInputArtifactCreateRequestSchema = z
  .strictObject({
    schema: z.literal("language-tools/evaluation-input-artifact-create@1"),
    tenantNamespace: tenantNamespaceSchema,
    inputBundle: inputBundleSchema,
    client: evaluationClientMetadataSchema.optional(),
    idempotencyKey: z.string().min(1).max(128).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.tenantNamespace !== value.inputBundle.tenantNamespace) {
      ctx.addIssue({
        code: "custom",
        path: ["inputBundle", "tenantNamespace"],
        message: "input bundle tenantNamespace must match the artifact request tenantNamespace",
      });
    }
  });

export const evaluationInputArtifactCreatedResponseSchema = z.object({
  schema: z.literal("language-tools/evaluation-input-artifact-created@1"),
  artifactId: z.string().min(1),
  tenantNamespace: tenantNamespaceSchema,
  createdAt: z.string(),
  expiresAt: z.string(),
  inputBundleRef: evaluationInputBundleReferenceSchema,
  inputDigests: z.object({
    bundle: sha256DigestSchema,
    corpus: sha256DigestSchema,
    policy: sha256DigestSchema,
    baseline: sha256DigestSchema,
  }),
  counts: z.object({
    documents: z.number().int().positive(),
    segments: z.number().int().positive(),
    chars: z.number().int().positive(),
  }),
  inputBytes: z.number().int().positive(),
});

export const evaluationCreateRequestSchema = z
  .strictObject({
    schema: z.literal("language-tools/evaluation-create@1"),
    tenantNamespace: tenantNamespaceSchema,
    detailLevel: detailLevelSchema.optional(),
    inputBundle: inputBundleSchema.optional(),
    inputBundleRef: evaluationInputBundleReferenceSchema.optional(),
    client: evaluationClientMetadataSchema.optional(),
    idempotencyKey: z.string().min(1).max(128).optional(),
  })
  .superRefine((value, ctx) => {
    const hasInlineBundle = value.inputBundle !== undefined;
    const hasReference = value.inputBundleRef !== undefined;
    if (hasInlineBundle === hasReference) {
      ctx.addIssue({
        code: "custom",
        path: ["inputBundle"],
        message: "exactly one of inputBundle or inputBundleRef is required",
      });
    }
    if (value.inputBundle && value.tenantNamespace !== value.inputBundle.tenantNamespace) {
      ctx.addIssue({
        code: "custom",
        path: ["inputBundle", "tenantNamespace"],
        message: "input bundle tenantNamespace must match the create request tenantNamespace",
      });
    }
  });

export const evaluationStatusSchema = z.enum([
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
]);

export const evaluationCreatedResponseSchema = z.object({
  schema: z.literal("language-tools/evaluation-created@1"),
  evaluationId: z.string().min(1),
  status: evaluationStatusSchema,
  statusUrl: z.string().min(1),
  inputDigests: z.object({
    bundle: sha256DigestSchema,
  }),
});

export const evaluationCoverageFactSchema = z.object({
  documentId: opaqueIdSchema,
  segmentId: opaqueIdSchema,
  lang: languageCodeSchema,
  status: languageStatusSchema,
  checked: z.boolean(),
  reason: z.string().optional(),
});

export const evaluationCoverageViolationSchema = z.object({
  segmentId: opaqueIdSchema,
  documentId: opaqueIdSchema,
  lang: languageCodeSchema,
  coverageRule: z.enum([
    "require-verified",
    "allow-spell-only",
    "allow-uncovered",
    "missing-policy",
  ]),
  capabilityStatus: languageStatusSchema,
  checked: z.boolean(),
  reason: z.string(),
});

export const evaluationFindingSchema = z.object({
  documentId: opaqueIdSchema,
  segmentId: opaqueIdSchema,
  lang: languageCodeSchema,
  kind: segmentKindSchema.optional(),
  finding: findingSchema,
});

export const evaluationEvidenceSchema = z.object({
  schema: z.literal("language-tools/evaluation-evidence@1"),
  evaluationId: z.string().min(1),
  tenantNamespace: tenantNamespaceSchema,
  detailLevel: detailLevelSchema,
  inputDigests: z.object({
    bundle: sha256DigestSchema,
    corpus: sha256DigestSchema,
    policy: sha256DigestSchema,
    baseline: sha256DigestSchema,
  }),
  coverage: z.object({
    status: z.enum(["covered", "partially-covered", "uncovered"]),
    facts: z.array(evaluationCoverageFactSchema),
    violations: z.array(evaluationCoverageViolationSchema),
  }),
  findings: z.array(evaluationFindingSchema),
  baselineDiff: z.object({
    new: z.array(z.string()),
    matched: z.array(z.string()),
    stale: z.array(z.string()),
    counts: z.object({
      newFindings: z.number().int().nonnegative(),
      matchedBaselineEntries: z.number().int().nonnegative(),
      staleBaselineEntries: z.number().int().nonnegative(),
      suppressedFindings: z.number().int().nonnegative(),
    }),
  }),
  semanticDiff: z.object({
    status: z.literal("not-requested"),
  }),
  cache: z.object({
    status: z.enum(["enabled", "disabled"]),
    hits: z.number().int().nonnegative(),
    misses: z.number().int().nonnegative(),
    writeFailures: z.number().int().nonnegative().optional(),
    invalidArtifacts: z.number().int().nonnegative().optional(),
    lookupFailures: z.number().int().nonnegative().optional(),
    artifactDigest: z
      .string()
      .regex(/^sha256:[a-f0-9]{64}$/)
      .optional(),
    artifactIds: z.array(sha256DigestSchema).max(16).optional(),
    artifactIdsTruncated: z.boolean().optional(),
  }),
  provenance: z.object({
    backend: z.literal("languagetool"),
    capabilityRevision: z.string(),
    capabilityCompositionDigest: sha256DigestSchema.optional(),
    productRevision: z.string(),
    bundleRevision: z.string(),
    corpusSchema: z.string(),
    policySchema: z.string(),
    baselineSchema: z.string(),
    editorialRevision: z.string(),
  }),
  errors: z.array(
    z.object({
      code: z.string(),
      message: z.string(),
      retryable: z.boolean(),
    }),
  ),
  verdict: z.object({
    status: z.enum(["pass", "fail-closed"]),
    summary: z.object({
      newFindings: z.number().int().nonnegative(),
      staleBaselineEntries: z.number().int().nonnegative(),
      coverageViolations: z.number().int().nonnegative(),
      suppressedFindings: z.number().int().nonnegative(),
    }),
  }),
});

export const evaluationResultResponseSchema = z.object({
  schema: z.literal("language-tools/evaluation-result@1"),
  evaluationId: z.string().min(1),
  tenantNamespace: tenantNamespaceSchema,
  status: evaluationStatusSchema,
  createdAt: z.string(),
  startedAt: z.string().optional(),
  completedAt: z.string().optional(),
  inputDigests: z.object({
    bundle: sha256DigestSchema,
  }),
  evidenceRef: z.string().optional(),
  mechanicalVerdict: z
    .object({
      status: z.enum(["pass", "fail-closed"]),
      summary: z.object({
        newFindings: z.number().int().nonnegative(),
        staleBaselineEntries: z.number().int().nonnegative(),
        coverageViolations: z.number().int().nonnegative(),
        suppressedFindings: z.number().int().nonnegative(),
      }),
    })
    .optional(),
  error: z
    .object({
      code: z.string(),
      message: z.string(),
      retryable: z.boolean(),
    })
    .optional(),
  evidence: evaluationEvidenceSchema.optional(),
});

export const apiErrorSchema = z.object({
  schema: z.literal("language-tools/error@1"),
  error: z.object({
    code: z.string(),
    message: z.string(),
    retryable: z.boolean(),
    details: z.record(z.string(), z.unknown()).optional(),
    traceId: z.string().optional(),
  }),
});

export type DetailLevel = z.infer<typeof detailLevelSchema>;
export type LanguageStatus = z.infer<typeof languageStatusSchema>;
export type CheckSegment = z.infer<typeof checkSegmentSchema>;
export type CheckRequest = z.infer<typeof checkRequestSchema>;
export type CoverageFact = z.infer<typeof coverageFactSchema>;
export type Coverage = z.infer<typeof coverageSchema>;
export type Finding = z.infer<typeof findingSchema>;
export type CheckResult = z.infer<typeof checkResultSchema>;
export type CheckResponse = z.infer<typeof checkResponseSchema>;
export type HealthResponse = z.infer<typeof healthResponseSchema>;
export type CapabilityLanguage = z.infer<typeof capabilityLanguageSchema>;
export type CapabilitiesResponse = z.infer<typeof capabilitiesResponseSchema>;
export type ApiErrorBody = z.infer<typeof apiErrorSchema>;
export type EvaluationDocument = z.infer<typeof evaluationDocumentSchema>;
export type EditorialPolicy = z.infer<typeof editorialPolicySchema>;
export type InputBundle = z.infer<typeof inputBundleSchema>;
export type EvaluationInputBundleReference = z.infer<typeof evaluationInputBundleReferenceSchema>;
export type EvaluationInputArtifactCreateRequest = z.infer<
  typeof evaluationInputArtifactCreateRequestSchema
>;
export type EvaluationInputArtifactCreatedResponse = z.infer<
  typeof evaluationInputArtifactCreatedResponseSchema
>;
export type EvaluationCreateRequest = z.infer<typeof evaluationCreateRequestSchema>;
export type EvaluationCreatedResponse = z.infer<typeof evaluationCreatedResponseSchema>;
export type EvaluationStatus = z.infer<typeof evaluationStatusSchema>;
export type EvaluationCoverageFact = z.infer<typeof evaluationCoverageFactSchema>;
export type EvaluationFinding = z.infer<typeof evaluationFindingSchema>;
export type EvaluationEvidence = z.infer<typeof evaluationEvidenceSchema>;
export type EvaluationResultResponse = z.infer<typeof evaluationResultResponseSchema>;
