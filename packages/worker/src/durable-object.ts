import { DurableObject } from "cloudflare:workers";
import {
  BACKEND_ADMISSION_LIMITS,
  LANGUAGETOOL_SERVER_VERSION,
  LANGUAGETOOL_UPSTREAM_COMMIT,
  PRODUCTION_CONTROL_LIMITS,
} from "@warpgogol/language-tools";
import { BackendRequestCadence } from "./lib/backend-cadence.js";
import { injectedBackendFailureCode } from "./lib/dev-failure-injection.js";

const INACTIVITY_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_CONCURRENT_BACKEND_REQUESTS = BACKEND_ADMISSION_LIMITS.maxConcurrentRequests;
const READINESS_ATTEMPTS = 120;
const READINESS_DELAY_MS = 500;
const READINESS_REQUEST_TIMEOUT_MS = 1_000;
const BACKEND_REQUEST_TIMEOUT_MS = 150_000;
const BACKEND_RESPONSE_MAX_BYTES = 1_048_576;
const CONTAINER_PORT = 8010;
const CIRCUIT_FAILURE_THRESHOLD = PRODUCTION_CONTROL_LIMITS.backendCircuitFailureThreshold;
const CIRCUIT_COOLDOWN_MS = PRODUCTION_CONTROL_LIMITS.backendCircuitCooldownMs;
const BACKEND_BURST_REQUESTS = BACKEND_ADMISSION_LIMITS.burstRequests;
const BACKEND_SUSTAINED_REQUESTS_PER_SECOND = BACKEND_ADMISSION_LIMITS.sustainedRequestsPerSecond;

export type LanguageToolBackendStatus = {
  schema: "language-tools/backend-status@1";
  running: boolean;
  starting: boolean;
  activeRequests: number;
  maxConcurrentRequests: number;
  backendBurstRequests: number;
  backendSustainedRequestsPerSecond: number;
  backendCadenceAvailableTokens: number;
  inactivityTimeoutMs: number;
  circuitOpen: boolean;
  circuitFailures: number;
  circuitFailureThreshold: number;
  circuitCooldownMs: number;
  circuitOpenedAt?: string;
  circuitRetryAt?: string;
};

export type LanguageToolBackendProbe = LanguageToolBackendStatus & {
  reachable: boolean;
  provenanceMatches: boolean;
};

export type LanguageToolProxyResult =
  | {
      ok: true;
      status: number;
      body: string;
    }
  | {
      ok: false;
      code: "backend_concurrency_saturated" | "backend_circuit_open" | "backend_unavailable";
    }
  | {
      ok: false;
      code: "backend_cadence_saturated";
      retryAfterMs: number;
    };

export class LanguageToolBackend extends DurableObject<Env> {
  private starting: Promise<void> | undefined;
  private activeRequests = 0;
  private readonly cadence = new BackendRequestCadence({
    burstRequests: BACKEND_BURST_REQUESTS,
    sustainedRequestsPerSecond: BACKEND_SUSTAINED_REQUESTS_PER_SECOND,
    nowMs: Date.now(),
  });
  private circuitFailures = 0;
  private circuitOpenedAtMs: number | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const container = ctx.container;
    if (container?.running) {
      void ctx.blockConcurrencyWhile(() => container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS));
    }
  }

  status(): LanguageToolBackendStatus {
    const container = this.ctx.container;
    const circuitOpen = this.circuitIsOpen();
    return {
      schema: "language-tools/backend-status@1",
      running: container?.running ?? false,
      starting: this.starting !== undefined,
      activeRequests: this.activeRequests,
      maxConcurrentRequests: MAX_CONCURRENT_BACKEND_REQUESTS,
      backendBurstRequests: BACKEND_BURST_REQUESTS,
      backendSustainedRequestsPerSecond: BACKEND_SUSTAINED_REQUESTS_PER_SECOND,
      backendCadenceAvailableTokens: this.cadence.snapshot(Date.now()).availableTokens,
      inactivityTimeoutMs: INACTIVITY_TIMEOUT_MS,
      circuitOpen,
      circuitFailures: this.circuitFailures,
      circuitFailureThreshold: CIRCUIT_FAILURE_THRESHOLD,
      circuitCooldownMs: CIRCUIT_COOLDOWN_MS,
      ...(this.circuitOpenedAtMs
        ? { circuitOpenedAt: new Date(this.circuitOpenedAtMs).toISOString() }
        : {}),
      ...(circuitOpen && this.circuitOpenedAtMs
        ? {
            circuitRetryAt: new Date(this.circuitOpenedAtMs + CIRCUIT_COOLDOWN_MS).toISOString(),
          }
        : {}),
    };
  }

  async probe(): Promise<LanguageToolBackendProbe> {
    const status = this.status();
    if (!status.running) {
      return {
        ...status,
        reachable: false,
        provenanceMatches: false,
      };
    }

    try {
      const payload = await this.readBackendInfo();
      const provenanceMatches =
        payload.software?.version === LANGUAGETOOL_SERVER_VERSION &&
        payload.software.commit === LANGUAGETOOL_UPSTREAM_COMMIT.slice(0, 7);
      return {
        ...status,
        reachable: true,
        provenanceMatches,
      };
    } catch {
      return {
        ...status,
        reachable: false,
        provenanceMatches: false,
      };
    }
  }

  async proxyLanguageToolCheck(body: string): Promise<LanguageToolProxyResult> {
    if (this.circuitIsOpen()) {
      return {
        ok: false,
        code: "backend_circuit_open",
      };
    }

    const injectedFailure = injectedBackendFailureCode({
      control: this.env.LANGUAGE_TOOLS_DEV_FAILURE_INJECTION,
      body,
    });
    if (injectedFailure) {
      this.recordBackendFailure();
      return {
        ok: false,
        code: injectedFailure,
      };
    }

    if (this.activeRequests >= MAX_CONCURRENT_BACKEND_REQUESTS) {
      return {
        ok: false,
        code: "backend_concurrency_saturated",
      };
    }

    const cadenceAdmission = this.cadence.admit(Date.now());
    if (!cadenceAdmission.admitted) {
      return {
        ok: false,
        code: "backend_cadence_saturated",
        retryAfterMs: cadenceAdmission.retryAfterMs,
      };
    }

    this.activeRequests += 1;
    try {
      this.starting ??= this.startAndWaitForPort().finally(() => {
        this.starting = undefined;
      });
      await this.starting;
      const result = await this.forwardCheck(body);
      if (result.ok) {
        this.recordBackendSuccess();
      } else {
        this.recordBackendFailure();
      }
      return result;
    } catch {
      this.recordBackendFailure();
      return {
        ok: false,
        code: "backend_unavailable",
      };
    } finally {
      this.activeRequests -= 1;
    }
  }

  private circuitIsOpen(): boolean {
    if (this.circuitOpenedAtMs === undefined) {
      return false;
    }
    return Date.now() < this.circuitOpenedAtMs + CIRCUIT_COOLDOWN_MS;
  }

  private recordBackendSuccess(): void {
    this.circuitFailures = 0;
    this.circuitOpenedAtMs = undefined;
  }

  private recordBackendFailure(): void {
    this.circuitFailures += 1;
    if (this.circuitFailures >= CIRCUIT_FAILURE_THRESHOLD) {
      this.circuitOpenedAtMs = Date.now();
    }
  }

  private async forwardCheck(body: string): Promise<LanguageToolProxyResult> {
    const container = this.containerOrThrow();
    const response = await container.getTcpPort(CONTAINER_PORT).fetch("http://container/v2/check", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded; charset=utf-8",
        accept: "application/json",
      },
      body,
      signal: AbortSignal.timeout(BACKEND_REQUEST_TIMEOUT_MS),
    });
    return {
      ok: true,
      status: response.status,
      body: await readBoundedResponseText(response, BACKEND_RESPONSE_MAX_BYTES),
    };
  }

  private async startAndWaitForPort(): Promise<void> {
    const container = this.containerOrThrow();
    if (!container.running) {
      container.start({
        image: container.images.base,
        instance: {
          vcpu: MAX_CONCURRENT_BACKEND_REQUESTS,
          memoryMib: 6 * 1024,
          diskMb: 12_000,
        },
        enableInternet: false,
        env: {
          LANGTOOL_XMS: "512m",
          LANGTOOL_XMX: "4g",
        },
        labels: {
          backend: "languagetool",
          version: "6.8",
        },
      });
    }

    await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);
    let lastError: unknown;

    for (let attempt = 0; attempt < READINESS_ATTEMPTS; attempt++) {
      try {
        const payload = await this.readBackendInfo();
        if (
          payload.software?.version !== LANGUAGETOOL_SERVER_VERSION ||
          payload.software.commit !== LANGUAGETOOL_UPSTREAM_COMMIT.slice(0, 7)
        ) {
          throw new Error("LanguageTool readiness returned unexpected backend provenance");
        }
        return;
      } catch (error) {
        lastError = error;
        await scheduler.wait(READINESS_DELAY_MS);
      }
    }

    throw new Error("LanguageTool container did not become ready", { cause: lastError });
  }

  private async readBackendInfo(): Promise<{
    software?: { commit?: unknown; version?: unknown };
  }> {
    const port = this.containerOrThrow().getTcpPort(CONTAINER_PORT);
    const response = await port.fetch("http://container/v2/info", {
      signal: AbortSignal.timeout(READINESS_REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`LanguageTool info returned HTTP ${response.status}`);
    }
    return (await response.json()) as {
      software?: { commit?: unknown; version?: unknown };
    };
  }

  private containerOrThrow() {
    const container = this.ctx.container;
    if (!container) {
      throw new Error("No container is configured for LanguageToolBackend");
    }
    return container;
  }
}

async function readBoundedResponseText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    return "";
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (!value) {
      continue;
    }
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error("Language backend response exceeded the internal bounded size");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}
