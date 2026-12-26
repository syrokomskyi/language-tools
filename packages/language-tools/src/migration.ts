import { z } from "zod";
import {
  languageCodeSchema,
  opaqueIdSchema,
  sha256DigestSchema,
  tenantNamespaceSchema,
} from "./schemas.js";

export const shadowDiffClassSchema = z.enum([
  "identical",
  "expected-semantic-diff",
  "unexplained-diff",
  "coverage-delta",
]);

export const migrationArtifactReferenceSchema = z.strictObject({
  role: z.string().min(1).max(128),
  sha256: sha256DigestSchema,
  bytes: z.number().int().nonnegative(),
  path: z.string().min(1).max(1024).optional(),
});

export const shadowReconciliationSubjectSchema = z.strictObject({
  tenantNamespace: tenantNamespaceSchema,
  accessConsumerDigest: sha256DigestSchema.optional(),
  systemId: z.string().min(1).max(256).optional(),
  bundleRevision: z.string().min(1).max(256).optional(),
  evaluationId: z.string().min(1).max(128).optional(),
});

export const shadowReconciliationEntrySchema = z.strictObject({
  class: shadowDiffClassSchema,
  classification: z.string().min(1).max(256),
  reason: z.string().min(1).max(1024),
  ruleId: z.string().min(1).max(256).optional(),
  lang: languageCodeSchema.optional(),
  documentId: opaqueIdSchema.optional(),
  segmentId: opaqueIdSchema.optional(),
  legacyKeyDigest: sha256DigestSchema.optional(),
  evaluationFingerprint: z.string().min(1).max(256).optional(),
  baselineFingerprint: z.string().min(1).max(256).optional(),
  occurrences: z.number().int().positive().optional(),
});

export const shadowClassCountSchema = z.strictObject({
  class: shadowDiffClassSchema,
  count: z.number().int().nonnegative(),
});

export const shadowClassificationCountSchema = z.strictObject({
  classification: z.string().min(1).max(256),
  count: z.number().int().nonnegative(),
});

export const shadowReasonClassCountSchema = z.strictObject({
  reasonClass: z.string().min(1).max(128),
  count: z.number().int().nonnegative(),
});

export const shadowReconciliationSummarySchema = z
  .strictObject({
    totalEntries: z.number().int().nonnegative(),
    countsByClass: z.array(shadowClassCountSchema).max(shadowDiffClassSchema.options.length),
    countsByClassification: z.array(shadowClassificationCountSchema).max(512),
    policySuppressedFindings: z.number().int().nonnegative().optional(),
    coverageDeltaCount: z.number().int().nonnegative().optional(),
    baseline: z
      .strictObject({
        inputEntries: z.number().int().nonnegative(),
        uniqueExactKeys: z.number().int().nonnegative(),
        duplicateExactEntries: z.number().int().nonnegative(),
        rekeyedLegacyKeys: z.number().int().nonnegative(),
        rekeyedBaselineEntries: z.number().int().nonnegative(),
        exceptionCount: z.number().int().nonnegative(),
      })
      .optional(),
    exceptionReasons: z.array(shadowReasonClassCountSchema).max(128).optional(),
    identity: z
      .strictObject({
        strategy: z.string().min(1).max(256),
        documents: z.number().int().nonnegative(),
        segments: z.number().int().nonnegative(),
        maxDocumentIdLength: z.number().int().nonnegative(),
        maxSegmentPathLength: z.number().int().nonnegative(),
        identityIssues: z.number().int().nonnegative(),
      })
      .optional(),
    adaptedInput: z
      .strictObject({
        digests: z.strictObject({
          bundle: sha256DigestSchema,
          corpus: sha256DigestSchema,
          policy: sha256DigestSchema,
          baseline: sha256DigestSchema,
        }),
        counts: z.strictObject({
          documents: z.number().int().nonnegative(),
          segments: z.number().int().nonnegative(),
          chars: z.number().int().nonnegative(),
        }),
        inputBytes: z.number().int().nonnegative(),
      })
      .optional(),
    policy: z
      .strictObject({
        allowTerms: z.number().int().nonnegative(),
        disabledRules: z.number().int().nonnegative(),
        coverageRules: z.number().int().nonnegative(),
      })
      .optional(),
    verification: z
      .strictObject({
        sourceBundleDigestMatchesEvidence: z.boolean(),
        corpusProjectionMatchesSource: z.boolean(),
        findingsReproduced: z.number().int().nonnegative(),
        fingerprintValidationFailures: z.number().int().nonnegative(),
      })
      .optional(),
  })
  .superRefine((value, ctx) => {
    const seenClasses = new Set<string>();
    value.countsByClass.forEach((entry, index) => {
      if (seenClasses.has(entry.class)) {
        ctx.addIssue({
          code: "custom",
          path: ["countsByClass", index, "class"],
          message: "countsByClass entries must be unique",
        });
      }
      seenClasses.add(entry.class);
    });
    const classTotal = value.countsByClass.reduce((sum, entry) => sum + entry.count, 0);
    if (classTotal !== value.totalEntries) {
      ctx.addIssue({
        code: "custom",
        path: ["totalEntries"],
        message: "totalEntries must equal the sum of countsByClass",
      });
    }
    const seenClassifications = new Set<string>();
    value.countsByClassification.forEach((entry, index) => {
      if (seenClassifications.has(entry.classification)) {
        ctx.addIssue({
          code: "custom",
          path: ["countsByClassification", index, "classification"],
          message: "countsByClassification entries must be unique",
        });
      }
      seenClassifications.add(entry.classification);
    });
    const classificationTotal = value.countsByClassification.reduce(
      (sum, entry) => sum + entry.count,
      0,
    );
    if (classificationTotal !== value.totalEntries) {
      ctx.addIssue({
        code: "custom",
        path: ["totalEntries"],
        message: "totalEntries must equal the sum of countsByClassification",
      });
    }
  });

export const shadowReconciliationReportSchema = z
  .strictObject({
    schema: z.literal("language-tools/shadow-reconciliation-report@1"),
    generatedAt: z.string().datetime(),
    subject: shadowReconciliationSubjectSchema,
    inputs: z.array(migrationArtifactReferenceSchema).min(1).max(16),
    summary: shadowReconciliationSummarySchema,
    entries: z.array(shadowReconciliationEntrySchema).max(50_000),
    notes: z.array(z.string().min(1).max(1024)).max(16).optional(),
    verdict: z.strictObject({
      status: z.enum(["pass", "review-required", "fail"]),
      reasons: z.array(z.string().min(1).max(1024)).max(64),
    }),
  })
  .superRefine((value, ctx) => {
    if (value.entries.length !== value.summary.totalEntries) {
      ctx.addIssue({
        code: "custom",
        path: ["summary", "totalEntries"],
        message: "summary.totalEntries must equal entries.length",
      });
    }
  });

export const migrationExceptionSchema = z
  .strictObject({
    exceptionId: z.string().regex(/^mex_[a-f0-9]{32}$/),
    status: z.enum(["proposed", "open", "accepted", "resolved", "expired"]),
    source: z.strictObject({
      kind: z.enum(["legacy-baseline-entry", "coverage-delta", "semantic-diff"]),
      digest: sha256DigestSchema,
    }),
    reasonClass: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[a-z0-9][a-z0-9-]*$/, "reasonClass must be lowercase kebab-case"),
    reason: z.string().min(1).max(1024),
    owner: z.string().min(1).max(256),
    createdAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
    reviewCadence: z.enum(["every-release", "before-cutover", "weekly", "monthly"]),
    evidenceRefs: z.array(sha256DigestSchema).max(16).default([]),
    ruleId: z.string().min(1).max(256).optional(),
    lang: languageCodeSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (Date.parse(value.expiresAt) <= Date.parse(value.createdAt)) {
      ctx.addIssue({
        code: "custom",
        path: ["expiresAt"],
        message: "expiresAt must be after createdAt",
      });
    }
  });

export const migrationExceptionLedgerSchema = z
  .strictObject({
    schema: z.literal("language-tools/migration-exception-ledger@1"),
    generatedAt: z.string().datetime(),
    subject: shadowReconciliationSubjectSchema,
    inputs: z.array(migrationArtifactReferenceSchema).min(1).max(16),
    policy: z.strictObject({
      status: z.enum(["measurement-proposal", "operator-approved"]),
      note: z.string().min(1).max(1024).optional(),
    }),
    exceptions: z.array(migrationExceptionSchema).max(20_000),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    value.exceptions.forEach((entry, index) => {
      if (seen.has(entry.exceptionId)) {
        ctx.addIssue({
          code: "custom",
          path: ["exceptions", index, "exceptionId"],
          message: "exceptionId must be unique within a migration exception ledger",
        });
      }
      seen.add(entry.exceptionId);
    });
  });

export type ShadowDiffClass = z.infer<typeof shadowDiffClassSchema>;
export type MigrationArtifactReference = z.infer<typeof migrationArtifactReferenceSchema>;
export type ShadowReconciliationSubject = z.infer<typeof shadowReconciliationSubjectSchema>;
export type ShadowReconciliationEntry = z.infer<typeof shadowReconciliationEntrySchema>;
export type ShadowReconciliationSummary = z.infer<typeof shadowReconciliationSummarySchema>;
export type ShadowReconciliationReport = z.infer<typeof shadowReconciliationReportSchema>;
export type MigrationException = z.infer<typeof migrationExceptionSchema>;
export type MigrationExceptionLedger = z.infer<typeof migrationExceptionLedgerSchema>;
