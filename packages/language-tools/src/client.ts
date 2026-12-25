import { LanguageToolsApiError, LanguageToolsTransportError } from "./errors.js";
import {
  apiErrorSchema,
  capabilitiesResponseSchema,
  checkRequestSchema,
  checkResponseSchema,
  evaluationCreateRequestSchema,
  evaluationCreatedResponseSchema,
  evaluationInputArtifactCreateRequestSchema,
  evaluationInputArtifactCreatedResponseSchema,
  evaluationResultResponseSchema,
  healthResponseSchema,
  type CapabilitiesResponse,
  type CheckRequest,
  type CheckResponse,
  type EvaluationCreateRequest,
  type EvaluationCreatedResponse,
  type EvaluationInputArtifactCreateRequest,
  type EvaluationInputArtifactCreatedResponse,
  type EvaluationResultResponse,
  type HealthResponse,
} from "./schemas.js";

export type LanguageToolsAuth = {
  clientId: string;
  clientSecret: string;
};

export type LanguageToolsClientOptions = {
  baseUrl: string;
  auth?: LanguageToolsAuth;
  fetch?: typeof fetch;
  defaultHeaders?: Record<string, string>;
  timeoutMs?: number;
};

export function cloudflareServiceTokenHeaders(auth: LanguageToolsAuth): Record<string, string> {
  return {
    "CF-Access-Client-Id": auth.clientId,
    "CF-Access-Client-Secret": auth.clientSecret,
  };
}

export class LanguageToolsClient {
  readonly #baseUrl: string;
  readonly #auth?: LanguageToolsAuth;
  readonly #fetch: typeof fetch;
  readonly #defaultHeaders: Record<string, string>;
  readonly #timeoutMs: number;

  constructor(options: LanguageToolsClientOptions) {
    this.#baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.#auth = options.auth;
    this.#fetch = options.fetch ?? fetch;
    this.#defaultHeaders = options.defaultHeaders ?? {};
    this.#timeoutMs = options.timeoutMs ?? 150_000;
  }

  async health(): Promise<HealthResponse> {
    return this.#request("/v1/health", { method: "GET" }, healthResponseSchema);
  }

  async capabilities(): Promise<CapabilitiesResponse> {
    return this.#request("/v1/capabilities", { method: "GET" }, capabilitiesResponseSchema);
  }

  async check(request: CheckRequest): Promise<CheckResponse> {
    const typedRequest = checkRequestSchema.parse(request);
    return this.#request(
      "/v1/check",
      {
        method: "POST",
        body: JSON.stringify(typedRequest),
      },
      checkResponseSchema,
    );
  }

  async createEvaluationInputArtifact(
    request: EvaluationInputArtifactCreateRequest,
  ): Promise<EvaluationInputArtifactCreatedResponse> {
    const typedRequest = evaluationInputArtifactCreateRequestSchema.parse(request);
    return this.#request(
      "/v1/evaluation-input-artifacts",
      {
        method: "POST",
        body: JSON.stringify(typedRequest),
      },
      evaluationInputArtifactCreatedResponseSchema,
    );
  }

  async createEvaluation(request: EvaluationCreateRequest): Promise<EvaluationCreatedResponse> {
    const typedRequest = evaluationCreateRequestSchema.parse(request);
    return this.#request(
      "/v1/evaluations",
      {
        method: "POST",
        body: JSON.stringify(typedRequest),
      },
      evaluationCreatedResponseSchema,
    );
  }

  async evaluation(evaluationId: string): Promise<EvaluationResultResponse> {
    return this.#request(
      `/v1/evaluations/${encodeURIComponent(evaluationId)}`,
      { method: "GET" },
      evaluationResultResponseSchema,
    );
  }

  async waitForEvaluation(
    evaluationId: string,
    options: { pollMs?: number; timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<EvaluationResultResponse> {
    const started = Date.now();
    const pollMs = options.pollMs ?? 2_000;
    const timeoutMs = options.timeoutMs ?? 10 * 60 * 1000;
    for (;;) {
      const result = await this.evaluation(evaluationId);
      if (
        result.status === "succeeded" ||
        result.status === "failed" ||
        result.status === "cancelled"
      ) {
        return result;
      }
      if (Date.now() - started >= timeoutMs) {
        throw new LanguageToolsTransportError("Timed out while waiting for evaluation completion");
      }
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, pollMs);
        options.signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(
              new LanguageToolsTransportError(
                "Evaluation wait was aborted",
                options.signal?.reason,
              ),
            );
          },
          { once: true },
        );
      });
    }
  }

  async #request<T>(
    path: string,
    init: RequestInit,
    parser: { parse(value: unknown): T },
  ): Promise<T> {
    const headers = new Headers(this.#defaultHeaders);
    if (this.#auth) {
      for (const [name, value] of Object.entries(cloudflareServiceTokenHeaders(this.#auth))) {
        headers.set(name, value);
      }
    }
    if (init.body && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    if (!headers.has("accept")) {
      headers.set("accept", "application/json");
    }

    let response: Response;
    try {
      response = await this.#fetch(`${this.#baseUrl}${path}`, {
        ...init,
        headers,
        signal: init.signal ?? AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (error) {
      throw new LanguageToolsTransportError("Language Tools request failed before response", error);
    }

    if (!response.ok) {
      throw await decodeApiError(response);
    }

    try {
      return parser.parse(await response.json());
    } catch (error) {
      throw new LanguageToolsTransportError(
        "Language Tools response did not match its typed contract",
        error,
      );
    }
  }
}

export async function decodeApiError(response: Response): Promise<LanguageToolsApiError> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }

  const parsed = apiErrorSchema.safeParse(body);
  if (parsed.success) {
    return new LanguageToolsApiError({
      status: response.status,
      code: parsed.data.error.code,
      message: parsed.data.error.message,
      retryable: parsed.data.error.retryable,
      details: parsed.data.error.details,
      traceId: parsed.data.error.traceId,
    });
  }

  return new LanguageToolsApiError({
    status: response.status,
    code: "transport_error",
    message: `Language Tools request failed with HTTP ${response.status}`,
    retryable: response.status >= 500,
  });
}
