export const CONTRACT_VERSION = "v1";
export const CLIENT_VERSION = "0.1.0";
export const LANGUAGETOOL_SERVER_VERSION = "6.8";
export const LANGUAGETOOL_UPSTREAM_COMMIT = "e807fcde6a6506191e1470744d2345da28c26be6";
export const BACKEND_SECURITY_OVERLAY_REVISION = "secoverlay-1";
export const BACKEND_BUILD_REVISION = "backend-build-1";
export const BACKEND_INVENTORY_REVISION = "languagetool-backend-inventory-1";
export const RULE_SELECTION_REVISION = "languagetool-default-rules-1";
export const CAPABILITY_MATRIX_REVISION = "capability-matrix-1";
export const NORMALIZATION_SEMANTICS_REVISION = "unicode-identity-1";
export const SEGMENTATION_SEMANTICS_REVISION = "segment-atomic-1";
export const CACHE_PARTITION_REVISION = "cache-2";
export const CAPABILITY_REVISION =
  "languagetool-6.8+e807fcde.secoverlay-1.segment-atomic-1.cache-2";

export const SYNC_CHECK_LIMITS = Object.freeze({
  maxPayloadBytes: 64 * 1024,
  maxSegments: 64,
  maxSegmentChars: 4_000,
  maxTotalChars: 32_000,
  maxReplacements: 5,
  maxMatchedTextChars: 256,
});

export const EVALUATION_LIMITS = Object.freeze({
  maxPayloadBytes: 8 * 1024 * 1024,
  maxDocuments: 256,
  maxSegments: 32_768,
  maxSegmentChars: 4_000,
  maxTotalChars: 1_000_000,
  maxFindings: 5_000,
});

export const EVALUATION_ADMISSION_LIMITS = Object.freeze({
  maxInflightEvaluationsPerTenant: 2,
  maxInflightEvaluationsGlobal: 4,
});

export const BACKEND_ADMISSION_LIMITS = Object.freeze({
  maxConcurrentRequests: 4,
  burstRequests: 4,
  sustainedRequestsPerSecond: 4,
});

export const RESULT_BYTE_LIMITS = Object.freeze({
  maxCheckResponseBytes: 1024 * 1024,
  maxEvaluationEvidenceBytes: 8 * 1024 * 1024,
  maxEvaluationResultBytes: 9 * 1024 * 1024,
});

export const PRODUCTION_CONTROL_POLICY_REVISION = "production-control-policy-1";

export const PRODUCTION_CONTROL_LIMITS = Object.freeze({
  maxEvaluationsPerTenantPerHour: 4,
  maxEvaluationsPerTenantPerDay: 12,
  backendCircuitFailureThreshold: 3,
  backendCircuitCooldownMs: 60_000,
});

export const INTERACTIVE_CHECK_METERING_REVISION = "interactive-check-metering-1";
export const INTERACTIVE_CHECK_METERING_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;

export const DETAIL_LEVELS = ["minimal", "standard", "diagnostic"] as const;
export const LANGUAGE_STATUSES = [
  "verified",
  "supported",
  "experimental",
  "spell-only",
  "unsupported",
] as const;
