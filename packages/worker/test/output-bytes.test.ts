import { describe, expect, it } from "vitest";
import { enforceJsonByteLimit, utf8JsonBytes } from "../src/lib/output-bytes.js";

describe("output byte limits", () => {
  it("counts UTF-8 JSON bytes rather than string code units", () => {
    expect(utf8JsonBytes({ text: "ä" })).toBe(new TextEncoder().encode('{"text":"ä"}').byteLength);
  });

  it("returns actual bytes below the limit and typed metadata above it", () => {
    expect(
      enforceJsonByteLimit({
        value: { ok: true },
        maxBytes: 100,
        limit: "test",
        message: "too large",
      }),
    ).toBe(utf8JsonBytes({ ok: true }));
    expect(() =>
      enforceJsonByteLimit({
        value: { fill: "x".repeat(128) },
        maxBytes: 16,
        limit: "test",
        message: "too large",
      }),
    ).toThrowError(
      expect.objectContaining({
        status: 413,
        code: "payload_too_large",
        retryable: false,
        details: expect.objectContaining({
          limit: "test",
          max: 16,
          policyRevision: "production-control-policy-1",
        }),
      }),
    );
  });
});
