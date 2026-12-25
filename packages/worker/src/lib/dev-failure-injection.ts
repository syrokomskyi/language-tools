const ACTIVATION_VALUE = "ltfi-v1";
const FAILURE_MARKER_PATTERN = /ltfi1\.(saturation|unavailable)\.(\d{13,16})\.[a-f0-9]{32,128}/g;

export type InjectedBackendFailureCode = "backend_concurrency_saturated" | "backend_unavailable";

export function injectedBackendFailureCode(options: {
  control: string | undefined;
  body: string;
  nowMs?: number;
}): InjectedBackendFailureCode | undefined {
  if (options.control !== ACTIVATION_VALUE) {
    return undefined;
  }
  const nowMs = options.nowMs ?? Date.now();
  for (const match of options.body.matchAll(FAILURE_MARKER_PATTERN)) {
    const expiresAtMs = Number(match[2]);
    if (!Number.isSafeInteger(expiresAtMs) || expiresAtMs <= nowMs) {
      continue;
    }
    return match[1] === "saturation" ? "backend_concurrency_saturated" : "backend_unavailable";
  }
  return undefined;
}
