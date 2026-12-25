import { describe, expect, it } from "vitest";
import { mapWithConcurrency } from "../src/lib/concurrency.js";

describe("mapWithConcurrency", () => {
  it("preserves input ordering while bounding active work", async () => {
    let active = 0;
    let maxActive = 0;
    const result = await mapWithConcurrency([1, 2, 3, 4, 5], 2, async (value) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, value === 1 ? 8 : 1));
      active -= 1;
      return value * 10;
    });

    expect(result).toEqual([10, 20, 30, 40, 50]);
    expect(maxActive).toBe(2);
  });

  it("settles already-started lanes before surfacing a failure", async () => {
    let releaseSlowLane: (() => void) | undefined;
    const slowLane = new Promise<void>((resolve) => {
      releaseSlowLane = resolve;
    });
    let rejected = false;
    const promise = mapWithConcurrency([1, 2], 2, async (value) => {
      if (value === 1) {
        throw new Error("lane failed");
      }
      await slowLane;
      return value;
    });
    void promise.catch(() => {
      rejected = true;
    });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(rejected).toBe(false);
    releaseSlowLane?.();
    await expect(promise).rejects.toThrow("lane failed");
    expect(rejected).toBe(true);
  });
});
