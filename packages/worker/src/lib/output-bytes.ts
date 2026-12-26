import { PRODUCTION_CONTROL_POLICY_REVISION } from "@warpgogol/language-tools";
import { serviceError } from "./service-error.js";

export function enforceJsonByteLimit(options: {
  value: unknown;
  maxBytes: number;
  limit: string;
  message: string;
  details?: Record<string, unknown>;
}): number {
  const actualBytes = utf8JsonBytes(options.value);
  if (actualBytes > options.maxBytes) {
    throw serviceError(413, "payload_too_large", options.message, false, {
      ...(options.details ?? {}),
      limit: options.limit,
      max: options.maxBytes,
      actual: actualBytes,
      policyRevision: PRODUCTION_CONTROL_POLICY_REVISION,
    });
  }
  return actualBytes;
}

export function utf8JsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}
