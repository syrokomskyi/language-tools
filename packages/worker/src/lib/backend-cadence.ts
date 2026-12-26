export type BackendCadenceAdmission =
  { admitted: true } | { admitted: false; retryAfterMs: number };

export class BackendRequestCadence {
  readonly #capacity: number;
  readonly #sustainedRequestsPerSecond: number;
  #tokens: number;
  #updatedAtMs: number;

  constructor(options: {
    burstRequests: number;
    sustainedRequestsPerSecond: number;
    nowMs: number;
  }) {
    if (!Number.isInteger(options.burstRequests) || options.burstRequests < 1) {
      throw new Error("backend burst request capacity must be a positive integer");
    }
    if (
      !Number.isFinite(options.sustainedRequestsPerSecond) ||
      options.sustainedRequestsPerSecond <= 0
    ) {
      throw new Error("backend sustained request rate must be positive");
    }
    this.#capacity = options.burstRequests;
    this.#sustainedRequestsPerSecond = options.sustainedRequestsPerSecond;
    this.#tokens = options.burstRequests;
    this.#updatedAtMs = options.nowMs;
  }

  admit(nowMs: number): BackendCadenceAdmission {
    this.#refill(nowMs);
    if (this.#tokens >= 1) {
      this.#tokens -= 1;
      return { admitted: true };
    }
    return {
      admitted: false,
      retryAfterMs: Math.max(
        1,
        Math.ceil(((1 - this.#tokens) / this.#sustainedRequestsPerSecond) * 1_000 - 1e-9),
      ),
    };
  }

  snapshot(nowMs: number): { availableTokens: number; burstRequests: number } {
    return {
      availableTokens: this.#refilledTokens(nowMs),
      burstRequests: this.#capacity,
    };
  }

  #refill(nowMs: number): void {
    const effectiveNowMs = Math.max(nowMs, this.#updatedAtMs);
    this.#tokens = this.#refilledTokens(effectiveNowMs);
    this.#updatedAtMs = effectiveNowMs;
  }

  #refilledTokens(nowMs: number): number {
    const elapsedMs = Math.max(0, nowMs - this.#updatedAtMs);
    return Math.min(
      this.#capacity,
      this.#tokens + (elapsedMs * this.#sustainedRequestsPerSecond) / 1_000,
    );
  }
}
