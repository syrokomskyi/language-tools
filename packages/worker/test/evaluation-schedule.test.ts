import { describe, expect, it } from "vitest";
import { scheduleEvaluationChunks } from "../src/lib/evaluation-schedule.js";

function chunk(index: number, charCount: number, segmentCount = 128) {
  return { index, charCount, segmentCount };
}

describe("scheduleEvaluationChunks", () => {
  it("balances estimated chunk work across deterministic lanes in longest-first order", () => {
    const lanes = scheduleEvaluationChunks(
      [chunk(0, 100), chunk(1, 90), chunk(2, 80), chunk(3, 70), chunk(4, 60), chunk(5, 50)],
      2,
    );

    expect(lanes).toHaveLength(2);
    expect(lanes[0].chunks.map((item) => item.index)).toEqual([0, 3, 4]);
    expect(lanes[1].chunks.map((item) => item.index)).toEqual([1, 2, 5]);
    expect(lanes[0].estimatedChars).toBe(230);
    expect(lanes[1].estimatedChars).toBe(220);
  });

  it("uses deterministic index ordering for equal-cost chunks", () => {
    const lanes = scheduleEvaluationChunks(
      [chunk(3, 100), chunk(1, 100), chunk(2, 100), chunk(0, 100)],
      2,
    );

    expect(lanes[0].chunks.map((item) => item.index)).toEqual([0, 2]);
    expect(lanes[1].chunks.map((item) => item.index)).toEqual([1, 3]);
  });

  it("uses segment count as a deterministic secondary cost tie-breaker", () => {
    const lanes = scheduleEvaluationChunks(
      [chunk(0, 100, 20), chunk(1, 100, 30), chunk(2, 90, 1)],
      2,
    );

    expect(lanes[0].chunks.map((item) => item.index)).toEqual([1, 2]);
    expect(lanes[1].chunks.map((item) => item.index)).toEqual([0]);
  });

  it("preserves every chunk exactly once without mutating the input order", () => {
    const input = [chunk(2, 30), chunk(0, 100), chunk(1, 50)];
    const before = input.map((item) => item.index);
    const lanes = scheduleEvaluationChunks(input, 2);

    expect(input.map((item) => item.index)).toEqual(before);
    expect(
      lanes
        .flatMap((lane) => lane.chunks)
        .map((item) => item.index)
        .sort((left, right) => left - right),
    ).toEqual([0, 1, 2]);
  });

  it("does not create more lanes than chunks and rejects invalid parallelism", () => {
    expect(scheduleEvaluationChunks([chunk(0, 10)], 2)).toHaveLength(1);
    expect(scheduleEvaluationChunks([], 2)).toEqual([]);
    expect(() => scheduleEvaluationChunks([chunk(0, 10)], 0)).toThrow();
  });

  it("fails closed on duplicate indexes or invalid scheduling metadata", () => {
    expect(() => scheduleEvaluationChunks([chunk(0, 10), chunk(0, 20)], 2)).toThrow();
    expect(() => scheduleEvaluationChunks([chunk(0, Number.NaN)], 2)).toThrow();
    expect(() => scheduleEvaluationChunks([chunk(-1, 10)], 2)).toThrow();
    expect(() => scheduleEvaluationChunks([chunk(0, -1)], 2)).toThrow();
  });
});
