import { describe, expect, it } from "vitest";
import { ServiceError } from "../src/lib/service-error.js";
import { classifyWorkflowError } from "../src/lib/workflow-error.js";

describe("classifyWorkflowError", () => {
  it("preserves a live typed service error", () => {
    const liveError = new ServiceError({
      status: 503,
      code: "backend_unavailable",
      message: "Language backend request failed.",
      retryable: true,
    });
    expect(liveError.name).toBe("ServiceError:backend_unavailable:retryable");
    expect(classifyWorkflowError(liveError)).toEqual({
      code: "backend_unavailable",
      message: "Language backend request failed.",
      retryable: true,
    });
  });

  it("preserves a workflow-serialized typed service error", () => {
    expect(
      classifyWorkflowError({
        name: "ServiceError:rate_limited:retryable",
        message: "Language backend concurrency limit is currently saturated.",
      }),
    ).toEqual({
      code: "rate_limited",
      message: "Language backend concurrency limit is currently saturated.",
      retryable: true,
    });
  });

  it("does not propagate ordinary exception messages", () => {
    expect(classifyWorkflowError(new Error("synthetic plaintext must not persist"))).toEqual({
      code: "evaluation_failed",
      message: "Evaluation workflow failed without a typed error.",
      retryable: true,
    });
  });

  it("uses the serialized name as authoritative when lossy custom fields survive partially", () => {
    expect(
      classifyWorkflowError({
        name: "ServiceError:backend_unavailable:retryable",
        code: "backend_unavailable",
        message: "Language backend request failed.",
      }),
    ).toEqual({
      code: "backend_unavailable",
      message: "Language backend request failed.",
      retryable: true,
    });
  });

  it("preserves a service error flattened across the workflow engine boundary", () => {
    expect(
      classifyWorkflowError({
        name: "Error",
        message: "ServiceError:backend_unavailable:retryable: Language backend request failed.",
      }),
    ).toEqual({
      code: "backend_unavailable",
      message: "Language backend request failed.",
      retryable: true,
    });
  });

  it("unwraps a repeatedly flattened service error only when the metadata is consistent", () => {
    expect(
      classifyWorkflowError({
        name: "Error",
        message:
          "ServiceError:backend_unavailable:retryable: ServiceError:backend_unavailable:retryable: Language backend request failed.",
      }),
    ).toEqual({
      code: "backend_unavailable",
      message: "Language backend request failed.",
      retryable: true,
    });
  });

  it("fails closed for malformed serialized service-error shapes", () => {
    for (const error of [
      { name: "ServiceError:backend_unavailable:retryable", message: 42 },
      { name: "ServiceError:not a code:retryable", message: "typed" },
      { name: "ServiceError:backend_unavailable:retryable", message: "" },
      { name: "ServiceError", code: "backend_unavailable", message: "typed", retryable: true },
      {
        name: "Error",
        message:
          "ServiceError:backend_unavailable:retryable: ServiceError:rate_limited:retryable: typed",
      },
    ]) {
      expect(classifyWorkflowError(error)).toEqual({
        code: "evaluation_failed",
        message: "Evaluation workflow failed without a typed error.",
        retryable: true,
      });
    }
  });
});
