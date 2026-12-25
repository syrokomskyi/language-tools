import { ServiceError } from "./service-error.js";

export function classifyWorkflowError(error: unknown): {
  code: string;
  message: string;
  retryable: boolean;
} {
  if (error instanceof ServiceError) {
    return {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
    };
  }
  const serialized = serializedServiceError(error);
  if (serialized) {
    return serialized;
  }
  return {
    code: "evaluation_failed",
    message: "Evaluation workflow failed without a typed error.",
    retryable: true,
  };
}

function serializedServiceError(error: unknown):
  | {
      code: string;
      message: string;
      retryable: boolean;
    }
  | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const candidate = error as Record<string, unknown>;
  if (typeof candidate.message !== "string") {
    return undefined;
  }

  if (typeof candidate.name === "string") {
    const direct = parseSerializedPrefix(candidate.name, candidate.message);
    if (direct) {
      return direct;
    }
  }

  if (candidate.name === "Error") {
    return parseFlattenedServiceErrorMessage(candidate.message);
  }
  return undefined;
}

function parseFlattenedServiceErrorMessage(message: string):
  | {
      code: string;
      message: string;
      retryable: boolean;
    }
  | undefined {
  let current = message;
  let parsed:
    | {
        code: string;
        message: string;
        retryable: boolean;
      }
    | undefined;
  for (let depth = 0; depth < 3; depth += 1) {
    const match = /^ServiceError:([a-z][a-z0-9_]{0,63}):(retryable|terminal): ([\s\S]+)$/.exec(
      current,
    );
    if (!match) {
      break;
    }
    const next = {
      code: match[1],
      retryable: match[2] === "retryable",
      message: match[3],
    };
    if (parsed && (parsed.code !== next.code || parsed.retryable !== next.retryable)) {
      return undefined;
    }
    parsed = next;
    current = next.message;
  }
  if (!parsed || parsed.message.length === 0 || parsed.message.length > 512) {
    return undefined;
  }
  return parsed;
}

function parseSerializedPrefix(
  name: string,
  message: string,
):
  | {
      code: string;
      message: string;
      retryable: boolean;
    }
  | undefined {
  const match = /^ServiceError:([a-z][a-z0-9_]{0,63}):(retryable|terminal)$/.exec(name);
  if (!match || message.length === 0 || message.length > 512) {
    return undefined;
  }
  return {
    code: match[1],
    message,
    retryable: match[2] === "retryable",
  };
}
