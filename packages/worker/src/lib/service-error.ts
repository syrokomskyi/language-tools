export class ServiceError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;

  constructor(options: {
    status: number;
    code: string;
    message: string;
    retryable: boolean;
    details?: Record<string, unknown>;
  }) {
    super(options.message);
    this.name = `ServiceError:${options.code}:${options.retryable ? "retryable" : "terminal"}`;
    this.status = options.status;
    this.code = options.code;
    this.retryable = options.retryable;
    this.details = options.details;
  }
}

export function serviceError(
  status: number,
  code: string,
  message: string,
  retryable = false,
  details?: Record<string, unknown>,
): ServiceError {
  return new ServiceError({ status, code, message, retryable, details });
}

export function errorResponse(error: ServiceError, traceId: string): Response {
  return jsonResponse(
    {
      schema: "language-tools/error@1",
      error: {
        code: error.code,
        message: error.message,
        retryable: error.retryable,
        ...(error.details ? { details: error.details } : {}),
        traceId,
      },
    },
    error.status,
  );
}

export function internalErrorResponse(traceId: string): Response {
  return errorResponse(
    serviceError(500, "internal_error", "Unexpected Language Tools service failure.", true),
    traceId,
  );
}

export function jsonResponse(value: unknown, status = 200, headers?: HeadersInit): Response {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("content-type", "application/json; charset=utf-8");
  responseHeaders.set("cache-control", "no-store");
  responseHeaders.set("x-content-type-options", "nosniff");
  return new Response(JSON.stringify(value), {
    status,
    headers: responseHeaders,
  });
}
