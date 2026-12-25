export const EVALUATION_CHUNK_SCHEDULING_ALGORITHM = "greedy-char-lpt-v1";

export type EvaluationChunkSchedulingInput = {
  index: number;
  segmentCount: number;
  charCount: number;
};

export type EvaluationChunkLane<T extends EvaluationChunkSchedulingInput> = {
  laneIndex: number;
  estimatedChars: number;
  segmentCount: number;
  chunks: T[];
};

export function scheduleEvaluationChunks<T extends EvaluationChunkSchedulingInput>(
  chunks: readonly T[],
  parallelism: number,
): EvaluationChunkLane<T>[] {
  if (!Number.isInteger(parallelism) || parallelism < 1) {
    throw new Error("evaluation chunk scheduling parallelism must be a positive integer");
  }
  const laneCount = Math.min(parallelism, chunks.length);
  if (laneCount === 0) {
    return [];
  }
  const seenIndexes = new Set<number>();
  for (const chunk of chunks) {
    if (
      !Number.isInteger(chunk.index) ||
      chunk.index < 0 ||
      !Number.isFinite(chunk.charCount) ||
      chunk.charCount < 0 ||
      !Number.isFinite(chunk.segmentCount) ||
      chunk.segmentCount < 0
    ) {
      throw new Error(
        "evaluation chunk scheduling metadata must contain non-negative finite counts",
      );
    }
    if (seenIndexes.has(chunk.index)) {
      throw new Error(
        "evaluation chunk scheduling metadata must not contain duplicate chunk indexes",
      );
    }
    seenIndexes.add(chunk.index);
  }

  const lanes = Array.from({ length: laneCount }, (_, laneIndex) => ({
    laneIndex,
    estimatedChars: 0,
    segmentCount: 0,
    chunks: [] as T[],
  }));
  const ordered = [...chunks].sort(
    (left, right) =>
      right.charCount - left.charCount ||
      right.segmentCount - left.segmentCount ||
      left.index - right.index,
  );
  for (const chunk of ordered) {
    let selected = lanes[0];
    for (const lane of lanes.slice(1)) {
      if (lane.estimatedChars < selected.estimatedChars) {
        selected = lane;
      }
    }
    selected.chunks.push(chunk);
    selected.estimatedChars += chunk.charCount;
    selected.segmentCount += chunk.segmentCount;
  }
  return lanes;
}
