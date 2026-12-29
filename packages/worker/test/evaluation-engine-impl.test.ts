import { describe, expect, it, vi } from "vitest";
vi.mock("@warpgogol/language-tools", () => import("../../language-tools/src/index.js"));
import { inputBundleSchema } from "../../language-tools/src/schemas.js";
import { analyzeEvaluationBundle } from "../src/lib/evaluation-engine.js";

// Implementation-owned regression pins for exact editorial-term matching:
// policy compares the untruncated backend match reconstructed from the unit
// text and UTF-16 span, never the display-truncated public matchedText prefix.
function backendWithMatch(length: number) {
  const ctx = {
    exports: {
      LanguageToolBackend: {
        getByName: () => ({
          proxyLanguageToolCheck: async () => {
            return {
              ok: true,
              status: 200,
              body: JSON.stringify({
                software: { version: "6.8" },
                matches: [
                  {
                    message: "Long match",
                    offset: 0,
                    length,
                    rule: { id: "SPELLING" },
                    replacements: [],
                  },
                ],
              }),
            };
          },
        }),
      },
    },
  } as unknown as ExecutionContext;
  return { ctx };
}

function bundleWith(term: string | undefined, text: string) {
  return inputBundleSchema.parse({
    schema: "language-tools/input-bundle@2",
    bundleRevision: "impl-regression",
    tenantNamespace: "impl",
    createdAt: "2026-12-29T10:00:00Z",
    corpus: {
      schema: "inventory@1",
      documents: [
        {
          documentId: "catalog",
          unitRegistryRevision: "registry:impl",
          lang: "de",
          units: [{ unitId: "action.long", text, unitKind: "action", analysisProfile: "fragment" }],
        },
      ],
    },
    policy: {
      schema: "language-tools/editorial-policy@2",
      allowTerms: term === undefined ? [] : [{ term, reason: "exact exception" }],
      disabledRules: [],
      coverage: [{ lang: "de", rule: "allow-spell-only" }],
    },
    baseline: { schema: "language-tools/evaluation-baseline@2", entries: [] },
    editorial: { revision: "impl" },
  });
}

async function evaluate(
  bundle: ReturnType<typeof bundleWith>,
  lab: ReturnType<typeof backendWithMatch>,
) {
  return analyzeEvaluationBundle({
    evaluationId: "impl-probe",
    tenantNamespace: "impl",
    accessConsumerId: "impl",
    detailLevel: "diagnostic",
    inputDigest: `sha256:${"b".repeat(64)}`,
    bundle,
    productRevision: "impl",
    ctx: lab.ctx,
  });
}

describe("exact allowTerm matching over long backend matches", () => {
  it("does not suppress a 300-code-point match through its 256-code-point display prefix", async () => {
    const text = "x".repeat(300);
    const prefix = [...text].slice(0, 256).join("");
    const evidence = await evaluate(bundleWith(prefix, text), backendWithMatch(300));
    expect(evidence.findings).toHaveLength(1);
    expect(evidence.findings[0]?.finding.matchedTextTruncated).toBe(true);
    expect(evidence.baselineDiff.counts.suppressedFindings).toBe(0);
  });

  it("does not suppress a short exact match when the term is only a prefix of it", async () => {
    const text = "Feler";
    const evidence = await evaluate(bundleWith("Fele", text), backendWithMatch(5));
    expect(evidence.findings).toHaveLength(1);
    expect(evidence.baselineDiff.counts.suppressedFindings).toBe(0);
  });

  it("still suppresses an exact untruncated match", async () => {
    const text = "Feler";
    const evidence = await evaluate(bundleWith("Feler", text), backendWithMatch(5));
    expect(evidence.findings).toHaveLength(0);
    expect(evidence.baselineDiff.counts.suppressedFindings).toBe(1);
  });
});
