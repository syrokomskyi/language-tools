export class LanguageToolsApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;
  readonly traceId?: string;

  constructor(options: {
    status: number;
    code: string;
    message: string;
    retryable: boolean;
    details?: Record<string, unknown>;
    traceId?: string;
  }) {
    super(options.message);
    this.name = "LanguageToolsApiError";
    this.status = options.status;
    this.code = options.code;
    this.retryable = options.retryable;
    this.details = options.details;
    this.traceId = options.traceId;
  }
}

export class LanguageToolsTransportError extends Error {
  readonly cause?: unknown;

  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "LanguageToolsTransportError";
    this.cause = cause;
  }
}
