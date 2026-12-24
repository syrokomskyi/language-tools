import { DurableObject } from "cloudflare:workers";
import {
  LANGUAGETOOL_SERVER_VERSION,
  LANGUAGETOOL_UPSTREAM_COMMIT,
} from "@warpgogol/language-tools";
import { jsonResponse } from "./lib/service-error.js";

const INACTIVITY_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_CONCURRENT_BACKEND_REQUESTS = 4;
const READINESS_ATTEMPTS = 120;
const READINESS_DELAY_MS = 500;
const READINESS_REQUEST_TIMEOUT_MS = 1_000;
const CONTAINER_PORT = 8010;

export class LanguageToolBackend extends DurableObject<Env> {
  private starting: Promise<void> | undefined;
  private activeRequests = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const container = ctx.container;
    if (container?.running) {
      void ctx.blockConcurrencyWhile(() => container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS));
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/__internal/status") {
      return this.statusResponse();
    }

    if (this.activeRequests >= MAX_CONCURRENT_BACKEND_REQUESTS) {
      return jsonResponse(
        {
          schema: "language-tools/backend-error@1",
          error: {
            code: "backend_concurrency_saturated",
            retryable: true,
          },
        },
        429,
      );
    }

    this.activeRequests += 1;
    try {
      this.starting ??= this.startAndWaitForPort().finally(() => {
        this.starting = undefined;
      });
      await this.starting;
      return await this.forwardToContainer(request);
    } catch {
      return jsonResponse(
        {
          schema: "language-tools/backend-error@1",
          error: {
            code: "backend_unavailable",
            retryable: true,
          },
        },
        503,
      );
    } finally {
      this.activeRequests -= 1;
    }
  }

  private statusResponse(): Response {
    const container = this.ctx.container;
    return jsonResponse({
      schema: "language-tools/backend-status@1",
      running: container?.running ?? false,
      starting: this.starting !== undefined,
      activeRequests: this.activeRequests,
      maxConcurrentRequests: MAX_CONCURRENT_BACKEND_REQUESTS,
      inactivityTimeoutMs: INACTIVITY_TIMEOUT_MS,
    });
  }

  private async forwardToContainer(request: Request): Promise<Response> {
    const container = this.containerOrThrow();
    const url = new URL(request.url);
    url.protocol = "http:";
    url.host = "container";
    const forwarded = new Request(url, request);
    forwarded.headers.delete("host");
    return container.getTcpPort(CONTAINER_PORT).fetch(forwarded);
  }

  private async startAndWaitForPort(): Promise<void> {
    const container = this.containerOrThrow();
    if (!container.running) {
      container.start({
        image: container.images.base,
        instance: "standard-2",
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
    const port = container.getTcpPort(CONTAINER_PORT);
    let lastError: unknown;

    for (let attempt = 0; attempt < READINESS_ATTEMPTS; attempt++) {
      try {
        const response = await port.fetch("http://container/v2/info", {
          signal: AbortSignal.timeout(READINESS_REQUEST_TIMEOUT_MS),
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error(`LanguageTool readiness returned HTTP ${response.status}`);
        }
        const payload = (await response.json()) as {
          software?: { commit?: unknown; version?: unknown };
        };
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

  private containerOrThrow() {
    const container = this.ctx.container;
    if (!container) {
      throw new Error("No container is configured for LanguageToolBackend");
    }
    return container;
  }
}
