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

export const opaqueIdSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(
    /^[^\s\x00-\x1F\x7F]+$/u,
    "opaque identifiers must not contain ASCII control characters or whitespace",
  );

export const sha256DigestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/);
export const findingFingerprintSchema = z.string().regex(/^ltf2_[a-f0-9]{32}$/);

export const typedMetadataSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9._-]*$/, "typed metadata must be lowercase typed metadata");

export const unitKindSchema = typedMetadataSchema;
export const exclusionClassSchema = typedMetadataSchema;
export const unitRegistryRevisionSchema = opaqueIdSchema;

export const analysisProfileSchema = z.enum(["prose", "fragment"]);

export const exactRuleIdSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(
    /^[^\s\x00-\x1F\x7F*\\\[\]\(\)\{\}\^\$\+\?\|]+$/u,
    "rule identifiers must be exact backend identifiers, not wildcard or regex syntax",
  );

// @ai-invariant[INV-semantic-input-01]: Semantic evaluation input is strict, fail-closed, unit-identified, profile-explicit, and plaintext-free for excluded inventory. (checked-by: test:packages/language-tools/test/schemas.test.ts)
export const semanticTextUnitSchema = z.strictObject({
  unitId: opaqueIdSchema,
  text: z.string().min(1),
  lang: languageCodeSchema.optional(),
  unitKind: unitKindSchema,
  analysisProfile: analysisProfileSchema,
  locator: z
    .strictObject({
      label: z.string().min(1).max(256).optional(),
    })
    .optional(),
});

export const excludedUnitClassAccountingSchema = z.strictObject({
  exclusionClass: exclusionClassSchema,
  count: z.number().int().positive(),
  digest: sha256DigestSchema,
});

export const excludedUnitsAccountingSchema = z
  .strictObject({
    count: z.number().int().positive(),
    digest: sha256DigestSchema,
    classes: z.array(excludedUnitClassAccountingSchema).min(1).max(64),
  })
  .superRefine((value, ctx) => {
    const seenClasses = new Set<string>();
    let classCountTotal = 0;
    value.classes.forEach((entry, index) => {
      if (seenClasses.has(entry.exclusionClass)) {
        ctx.addIssue({
          code: "custom",
          path: ["classes", index, "exclusionClass"],
          message: "excludedUnits classes must contain at most one entry per exclusionClass",
        });
      }
      seenClasses.add(entry.exclusionClass);
      classCountTotal += entry.count;
    });
    if (classCountTotal !== value.count) {
      ctx.addIssue({
        code: "custom",
        path: ["count"],
        message: "excludedUnits count must equal the sum of class counts",
      });
    }
  });

function validateUnits(args: {
  units: readonly z.infer<typeof semanticTextUnitSchema>[];
  documentLang: string | undefined;
  path: readonly (string | number)[];
  ctx: z.RefinementCtx;
}): void {
  const seenUnitIds = new Set<string>();
  args.units.forEach((unit, index) => {
    if (seenUnitIds.has(unit.unitId)) {
      args.ctx.addIssue({
        code: "custom",
        path: [...args.path, index, "unitId"],
        message: "unitId must be unique within a document",
      });
    }
    seenUnitIds.add(unit.unitId);
    if (!unit.lang && !args.documentLang) {
      args.ctx.addIssue({
        code: "custom",
        path: [...args.path, index, "lang"],
        message: "unit language is required when document lang is absent",
      });
    }
  });
}

export const checkRequestSchema = z
  .strictObject({
    schema: z.literal("language-tools/check-request@2"),
    tenantNamespace: tenantNamespaceSchema,
    documentId: opaqueIdSchema,
    unitRegistryRevision: unitRegistryRevisionSchema,
    lang: languageCodeSchema.optional(),
    detailLevel: detailLevelSchema.optional(),
    units: z.array(semanticTextUnitSchema).min(1),
  })
  .superRefine((value, ctx) => {
    validateUnits({ units: value.units, documentLang: value.lang, path: ["units"], ctx });
  });

export const coverageFactSchema = z.object({
  unitId: opaqueIdSchema,
  lang: languageCodeSchema,
  unitKind: unitKindSchema,
  analysisProfile: analysisProfileSchema,
  status: languageStatusSchema,
  checked: z.boolean(),
  reason: z.string().optional(),
});

export const coverageSchema = z.object({
  status: z.enum(["covered", "partially-covered", "uncovered"]),
  facts: z.array(coverageFactSchema),
});

export const findingSchema = z.object({
  fingerprint: findingFingerprintSchema,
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
  unitId: opaqueIdSchema,
  lang: languageCodeSchema,
  unitKind: unitKindSchema,
  analysisProfile: analysisProfileSchema,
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
  schema: z.literal("language-tools/check-response@2"),
  tenantNamespace: tenantNamespaceSchema,
  documentId: opaqueIdSchema,
  unitRegistryRevision: unitRegistryRevisionSchema,
  detailLevel: detailLevelSchema,
  coverage: coverageSchema,
  results: z.array(checkResultSchema),
});

export const healthResponseSchema = z.object({
  schema: z.literal("language-tools/health@1"),
  status: z.enum(["ok", "degraded", "error"]),
  service: z.literal("language-tools"),
  contractVersion: z.literal("v2"),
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
  schema: z.literal("language-tools/capabilities@2"),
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

export const evaluationDocumentSchema = z
  .strictObject({
    documentId: opaqueIdSchema,
    unitRegistryRevision: unitRegistryRevisionSchema,
    lang: languageCodeSchema.optional(),
    units: z.array(semanticTextUnitSchema),
    excludedUnits: excludedUnitsAccountingSchema.optional(),
  })
  .superRefine((value, ctx) => {
    validateUnits({ units: value.units, documentLang: value.lang, path: ["units"], ctx });
    if (value.units.length === 0 && !value.excludedUnits) {
      ctx.addIssue({
        code: "custom",
        path: ["units"],
        message:
          "an evaluation document must contain evaluated units or positive excludedUnits accounting",
      });
    }
  });

export const editorialPolicyScopeSchema = z.strictObject({
  lang: languageCodeSchema.optional(),
  ruleId: exactRuleIdSchema.optional(),
  unitKind: unitKindSchema.optional(),
  analysisProfile: analysisProfileSchema.optional(),
  documentId: opaqueIdSchema.optional(),
  unitId: opaqueIdSchema.optional(),
});

// @ai-invariant[INV-unit-policy-schema-01]: Editorial-policy scopes are exact conjunctive semantic-unit fields; retired positional scopes and wildcard syntax have no meaning. (checked-by: test:packages/language-tools/test/schemas.test.ts, test:packages/worker/test/evaluation-engine.test.ts)
export const editorialPolicySchema = z.strictObject({
  schema: z.literal("language-tools/editorial-policy@2"),
  allowTerms: z
    .array(
      z.strictObject({
        term: z.string().min(1).max(256),
        reason: z.string().min(1).max(1024),
        scope: editorialPolicyScopeSchema.optional(),
      }),
    ),
  disabledRules: z
    .array(
      z.strictObject({
        ruleId: exactRuleIdSchema,
        reason: z.string().min(1).max(1024),
        scope: editorialPolicyScopeSchema.optional(),
      }),
    )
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
    ),
});

export const evaluationBaselineEntrySchema = z.strictObject({
  fingerprint: findingFingerprintSchema,
  note: z.string().min(1).max(1024).optional(),
});

export const evaluationBaselineSchema = z
  .strictObject({
    schema: z.literal("language-tools/evaluation-baseline@2"),
    entries: z.array(evaluationBaselineEntrySchema),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    value.entries.forEach((entry, index) => {
      if (seen.has(entry.fingerprint)) {
        ctx.addIssue({
          code: "custom",
          path: ["entries", index, "fingerprint"],
          message: "baseline fingerprints must be unique in a @2 baseline",
        });
      }
      seen.add(entry.fingerprint);
    });
  });

export const inputBundleSchema = z
  .strictObject({
    schema: z.literal("language-tools/input-bundle@2"),
    bundleRevision: z.string().min(1).max(256),
    tenantNamespace: tenantNamespaceSchema,
    createdAt: z.string().datetime(),
    corpus: z.strictObject({
      schema: z.string().min(1).max(256),
      documents: z.array(evaluationDocumentSchema).min(1),
    }),
    policy: editorialPolicySchema,
    baseline: evaluationBaselineSchema,
    editorial: z.strictObject({
      revision: z.string().min(1).max(256),
    }),
  })
  .superRefine((value, ctx) => {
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
    });
    const aggregateClasses = new Set<string>();
    value.corpus.documents.forEach((document) => {
      document.excludedUnits?.classes.forEach((entry) => {
        aggregateClasses.add(entry.exclusionClass);
      });
    });
    if (aggregateClasses.size > 64) {
      ctx.addIssue({
        code: "custom",
        path: ["corpus"],
        message:
          "aggregate distinct exclusion classes across one input bundle must not exceed 64, the evidence accounting bound",
      });
    }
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
    schema: z.literal("language-tools/evaluation-input-artifact-create@2"),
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
  schema: z.literal("language-tools/evaluation-input-artifact-created@2"),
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
    evaluatedUnits: z.number().int().nonnegative(),
    excludedUnits: z.number().int().nonnegative(),
    chars: z.number().int().nonnegative(),
  }),
  inputBytes: z.number().int().positive(),
});

export const evaluationCreateRequestSchema = z
  .strictObject({
    schema: z.literal("language-tools/evaluation-create@2"),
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
  schema: z.literal("language-tools/evaluation-created@2"),
  evaluationId: z.string().min(1),
  status: evaluationStatusSchema,
  statusUrl: z.string().min(1),
  inputDigests: z.object({
    bundle: sha256DigestSchema,
  }),
});

export const evaluationCoverageFactSchema = z.object({
  documentId: opaqueIdSchema,
  unitId: opaqueIdSchema,
  lang: languageCodeSchema,
  unitKind: unitKindSchema,
  analysisProfile: analysisProfileSchema,
  status: languageStatusSchema,
  checked: z.boolean(),
  reason: z.string().optional(),
});

export const evaluationCoverageViolationSchema = z.object({
  documentId: opaqueIdSchema,
  unitId: opaqueIdSchema,
  lang: languageCodeSchema,
  unitKind: unitKindSchema,
  analysisProfile: analysisProfileSchema,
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
  unitId: opaqueIdSchema,
  lang: languageCodeSchema,
  unitKind: unitKindSchema,
  analysisProfile: analysisProfileSchema,
  finding: findingSchema,
});

export const aggregateExclusionClassSchema = z.strictObject({
  exclusionClass: exclusionClassSchema,
  count: z.number().int().positive(),
});

export const aggregateExcludedUnitsAccountingSchema = z.strictObject({
  count: z.number().int().nonnegative(),
  classes: z.array(aggregateExclusionClassSchema).max(64),
  digest: sha256DigestSchema,
});

export const unitRegistryRevisionProvenanceSchema = z.strictObject({
  documentId: opaqueIdSchema,
  unitRegistryRevision: unitRegistryRevisionSchema,
});

// @ai-invariant[INV-unit-evidence-01]: Evaluation evidence identifies evaluated inventory by semantic unitId, carries producer registry provenance, and reconciles evaluated units with plaintext-free exclusion accounting. (checked-by: test:packages/worker/test/evaluation-engine.test.ts)
export const evaluationEvidenceSchema = z.object({
  schema: z.literal("language-tools/evaluation-evidence@2"),
  evaluationId: z.string().min(1),
  tenantNamespace: tenantNamespaceSchema,
  detailLevel: detailLevelSchema,
  inputDigests: z.object({
    bundle: sha256DigestSchema,
    corpus: sha256DigestSchema,
    policy: sha256DigestSchema,
    baseline: sha256DigestSchema,
  }),
  counts: z.object({
    documents: z.number().int().positive(),
    evaluatedUnits: z.number().int().nonnegative(),
    excludedUnits: z.number().int().nonnegative(),
    chars: z.number().int().nonnegative(),
  }),
  excludedUnits: aggregateExcludedUnitsAccountingSchema,
  unitRegistryRevisions: z.array(unitRegistryRevisionProvenanceSchema).min(1),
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
    capabilityCompositionDigest: sha256DigestSchema,
    analysisProfileMatrix: z.strictObject({
      revision: z.string().min(1).max(128),
    }),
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
  schema: z.literal("language-tools/evaluation-result@2"),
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
export type AnalysisProfile = z.infer<typeof analysisProfileSchema>;
export type SemanticTextUnit = z.infer<typeof semanticTextUnitSchema>;
export type ExcludedUnitClassAccounting = z.infer<typeof excludedUnitClassAccountingSchema>;
export type ExcludedUnitsAccounting = z.infer<typeof excludedUnitsAccountingSchema>;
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
export type EditorialPolicyScope = z.infer<typeof editorialPolicyScopeSchema>;
export type EditorialPolicy = z.infer<typeof editorialPolicySchema>;
export type EvaluationBaselineEntry = z.infer<typeof evaluationBaselineEntrySchema>;
export type EvaluationBaseline = z.infer<typeof evaluationBaselineSchema>;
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
export type AggregateExclusionClass = z.infer<typeof aggregateExclusionClassSchema>;
export type AggregateExcludedUnitsAccounting = z.infer<
  typeof aggregateExcludedUnitsAccountingSchema
>;
export type UnitRegistryRevisionProvenance = z.infer<typeof unitRegistryRevisionProvenanceSchema>;
export type EvaluationEvidence = z.infer<typeof evaluationEvidenceSchema>;
export type EvaluationResultResponse = z.infer<typeof evaluationResultResponseSchema>;
