import { describe, expect, it } from "vitest";
import { BackendRequestCadence } from "../src/lib/backend-cadence.js";

describe("BackendRequestCadence", () => {
  it("admits the configured burst and then enforces sustained cadence", () => {
    const cadence = new BackendRequestCadence({
      burstRequests: 2,
      sustainedRequestsPerSecond: 2,
      nowMs: 1_000,
    });

    expect(cadence.admit(1_000)).toEqual({ admitted: true });
    expect(cadence.admit(1_000)).toEqual({ admitted: true });
    expect(cadence.admit(1_000)).toEqual({ admitted: false, retryAfterMs: 500 });
    expect(cadence.admit(1_499)).toEqual({ admitted: false, retryAfterMs: 1 });
    expect(cadence.admit(1_500)).toEqual({ admitted: true });
  });

  it("refills no more than burst capacity and tolerates backward clock reads", () => {
    const cadence = new BackendRequestCadence({
      burstRequests: 4,
      sustainedRequestsPerSecond: 4,
      nowMs: 10_000,
    });

    expect(cadence.snapshot(20_000).availableTokens).toBe(4);
    expect(cadence.admit(20_000)).toEqual({ admitted: true });
    expect(cadence.snapshot(19_000).availableTokens).toBe(3);
    expect(cadence.snapshot(20_250).availableTokens).toBe(4);
  });

  it("fails closed for invalid policy values", () => {
    expect(
      () =>
        new BackendRequestCadence({
          burstRequests: 0,
          sustainedRequestsPerSecond: 1,
          nowMs: 0,
        }),
    ).toThrow();
    expect(
      () =>
        new BackendRequestCadence({
          burstRequests: 1,
          sustainedRequestsPerSecond: 0,
          nowMs: 0,
        }),
    ).toThrow();
  });
});
