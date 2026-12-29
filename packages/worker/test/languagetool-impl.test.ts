import { describe, expect, it } from "vitest";
import { normalizeLanguageToolResponseCanonical } from "../src/lib/languagetool.js";

// Implementation-owned regression pins for backend trust-boundary strictness:
// a malformed pinned-backend payload must fail closed instead of materializing
// as a clean zero-finding response.
describe("backend response contract strictness", () => {
  it("rejects a pinned-version payload missing the top-level matches array", async () => {
    await expect(
      normalizeLanguageToolResponseCanonical({
        payload: { software: { version: "6.8" } },
        text: "Feler Text",
      }),
    ).rejects.toMatchObject({ status: 503, code: "backend_unavailable" });
  });

  it("accepts an explicit empty matches array as a legitimate zero-finding response", async () => {
    const findings = await normalizeLanguageToolResponseCanonical({
      payload: { software: { version: "6.8" }, matches: [] },
      text: "Feler Text",
    });
    expect(findings).toEqual([]);
  });
});
