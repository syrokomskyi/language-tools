import { z } from "zod";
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
    value.segments.forEach((segment, index) => {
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
  languages: z.array(capabilityLanguageSchema),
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
