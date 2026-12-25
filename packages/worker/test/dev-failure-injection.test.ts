import { describe, expect, it } from "vitest";
import { injectedBackendFailureCode } from "../src/lib/dev-failure-injection.js";

function bodyWithMarker(marker: string): string {
  return `language=de-DE&text=${encodeURIComponent(`das ist ${marker} ein kontrollierter test`)}`;
}

describe("dev failure injection", () => {
  it("is disabled without the exact non-production activation value", () => {
    const marker = "ltfi1.unavailable.1798185000000.0123456789abcdef0123456789abcdef";
    for (const control of [undefined, "", "1", "true", "enabled", "ltfi-v2"]) {
      expect(
        injectedBackendFailureCode({
          control,
          body: bodyWithMarker(marker),
          nowMs: 1798184900000,
        }),
      ).toBeUndefined();
    }
  });

  it("injects backend unavailable while the marker is active", () => {
    const marker = "ltfi1.unavailable.1798185000000.0123456789abcdef0123456789abcdef";
    expect(
      injectedBackendFailureCode({
        control: "ltfi-v1",
        body: bodyWithMarker(marker),
        nowMs: 1798184999999,
      }),
    ).toBe("backend_unavailable");
  });

  it("injects backend concurrency saturation while the marker is active", () => {
    const marker = "ltfi1.saturation.1798185000000.0123456789abcdef0123456789abcdef";
    expect(
      injectedBackendFailureCode({
        control: "ltfi-v1",
        body: bodyWithMarker(marker),
        nowMs: 1798184900000,
      }),
    ).toBe("backend_concurrency_saturated");
  });

  it("fails closed for expired or malformed markers", () => {
    for (const marker of [
      "ltfi1.unavailable.1798185000000.0123456789abcdef0123456789abcdef",
      "ltfi1.unavailable.not-a-time.0123456789abcdef0123456789abcdef",
      "ltfi1.unavailable.1798185000000.short",
      "ltfi2.unavailable.1798185000000.0123456789abcdef0123456789abcdef",
    ]) {
      expect(
        injectedBackendFailureCode({
          control: "ltfi-v1",
          body: bodyWithMarker(marker),
          nowMs: 1798185000000,
        }),
      ).toBeUndefined();
    }
  });

  it("ignores expired markers and uses a later active marker", () => {
    const expired = "ltfi1.unavailable.1798184000000.0123456789abcdef0123456789abcdef";
    const active = "ltfi1.saturation.1798185000000.abcdef0123456789abcdef0123456789";
    expect(
      injectedBackendFailureCode({
        control: "ltfi-v1",
        body: bodyWithMarker(`${expired} ${active}`),
        nowMs: 1798184500000,
      }),
    ).toBe("backend_concurrency_saturated");
  });
});
