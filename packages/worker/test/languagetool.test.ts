import { describe, expect, it } from "vitest";
import {
  backendLanguageCode,
  languageToolRequestBody,
  normalizeLanguageToolResponse,
  shapeFindingForDetailLevel,
} from "../src/lib/languagetool.js";
import type { Finding } from "@warpgogol/language-tools";

describe("backendLanguageCode", () => {
  it("maps only contract-level product language ids", () => {
    expect(backendLanguageCode("uk")).toBe("uk-UA");
    expect(backendLanguageCode("de")).toBe("de-DE");
    expect(backendLanguageCode("ru")).toBe("ru-RU");
    expect(backendLanguageCode("uz")).toBeUndefined();
    expect(backendLanguageCode("de-de")).toBeUndefined();
  });
});

describe("languageToolRequestBody", () => {
  it("constructs an upstream form request inside the internal adapter only", () => {
    const body = languageToolRequestBody("Das ist öäü.", "de-DE");
    const params = new URLSearchParams(body);
    expect(params.get("text")).toBe("Das ist öäü.");
    expect(params.get("language")).toBe("de-DE");
    expect([...params.keys()].sort()).toEqual(["language", "text"]);
  });
});

describe("normalizeLanguageToolResponse", () => {
  it("normalizes findings without sentence or upstream context", async () => {
    const text = "Das ist ein Beispiel.";
    const findings = await normalizeLanguageToolResponse({
      text,
      tenantScope: "consumer\u001fwarpgogol",
      documentId: "doc",
      segmentId: "segment",
      payload: {
        software: { version: "6.8" },
        matches: [
          {
            message: "Possible typo",
            shortMessage: "Typo",
            offset: 8,
            length: 3,
            sentence: text,
            context: { text, offset: 0, length: text.length },
            replacements: [{ value: "eine" }, { value: "einen" }],
            rule: {
              id: "TEST_RULE",
              category: { id: "TYPOS", name: "Typing" },
            },
            issueType: "misspelling",
          },
        ],
      },
    });

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      matchedText: "ein",
      replacements: ["eine", "einen"],
      issueType: "spelling",
      rule: { id: "TEST_RULE", category: "spelling" },
      provenance: { backend: "languagetool", serverVersion: "6.8" },
    });
    expect(findings[0].fingerprint).toMatch(/^ltf_[a-f0-9]{32}$/);
    expect(JSON.stringify(findings[0])).not.toContain("sentence");
    expect(JSON.stringify(findings[0])).not.toContain("context");
  });

  it("bounds matched text without weakening the full-match fingerprint input", async () => {
    const text = `prefix ${"a".repeat(400)} suffix`;
    const findings = await normalizeLanguageToolResponse({
      text,
      tenantScope: "consumer\u001fwarpgogol",
      documentId: "doc",
      segmentId: "segment",
      payload: {
        software: { version: "6.8" },
        matches: [
          {
            message: "Long match",
            offset: 7,
            length: 400,
            replacements: [],
            rule: { id: "LONG_RULE" },
          },
        ],
      },
    });

    const changedText = `prefix ${"a".repeat(399)}b suffix`;
    const changedFindings = await normalizeLanguageToolResponse({
      text: changedText,
      tenantScope: "consumer\u001fwarpgogol",
      documentId: "doc",
      segmentId: "segment",
      payload: {
        software: { version: "6.8" },
        matches: [
          {
            message: "Long match",
            offset: 7,
            length: 400,
            replacements: [],
            rule: { id: "LONG_RULE" },
          },
        ],
      },
    });

    expect(findings[0].length).toBe(400);
    expect(findings[0].matchedText).toHaveLength(256);
    expect(findings[0].matchedTextTruncated).toBe(true);
    expect(JSON.stringify(findings[0])).not.toContain("a".repeat(400));
    expect(changedFindings[0].matchedText).toBe(findings[0].matchedText);
    expect(changedFindings[0].fingerprint).not.toBe(findings[0].fingerprint);
  });

  it("produces deterministic tenant-scoped fingerprints", async () => {
    const payload = {
      software: { version: "6.8" },
      matches: [
        {
          message: "Typo",
          offset: 0,
          length: 3,
          replacements: [],
          rule: { id: "RULE" },
        },
      ],
    };
    const base = {
      payload,
      text: "abc",
      documentId: "doc",
      segmentId: "segment",
    };
    const first = await normalizeLanguageToolResponse({ ...base, tenantScope: "a\u001fsite" });
    const second = await normalizeLanguageToolResponse({ ...base, tenantScope: "a\u001fsite" });
    const otherTenant = await normalizeLanguageToolResponse({
      ...base,
      tenantScope: "b\u001fsite",
    });

    expect(first[0].fingerprint).toBe(second[0].fingerprint);
    expect(first[0].fingerprint).not.toBe(otherTenant[0].fingerprint);
  });

  it("fails closed on a backend version mismatch", async () => {
    await expect(
      normalizeLanguageToolResponse({
        payload: { software: { version: "6.7" }, matches: [] },
        text: "abc",
        tenantScope: "consumer\u001fwarpgogol",
        documentId: "doc",
        segmentId: "segment",
      }),
    ).rejects.toMatchObject({
      code: "backend_unavailable",
    });
  });
});

describe("shapeFindingForDetailLevel", () => {
  it("minimal omits provenance and category while keeping actionable fields", () => {
    const finding: Finding = {
      fingerprint: "fp",
      rule: { id: "RULE", category: "grammar" },
      message: "message",
      issueType: "grammar",
      offset: 0,
      length: 1,
      matchedText: "x",
      replacements: [],
      provenance: { backend: "languagetool", serverVersion: "6.8" },
    };

    const shaped = shapeFindingForDetailLevel(finding, "minimal");
    expect(shaped.rule.category).toBeUndefined();
    expect(shaped.issueType).toBeUndefined();
    expect(shaped.provenance).toBeUndefined();
    expect(shaped.matchedText).toBe("x");
  });
});
