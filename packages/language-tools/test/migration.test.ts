import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  computeFindingFingerprint,
  inputBundleCounts,
  migrationExceptionLedgerSchema,
  shadowReconciliationReportSchema,
  sha256Hex,
  summarizeEvaluationInputBundle,
  type InputBundle,
} from "../src/index.js";

const digest = (letter: string) => `sha256:${letter.repeat(64)}`;

function bundle(): InputBundle {
  return {
    schema: "language-tools/input-bundle@1",
    bundleRevision: "bundle-1",
    tenantNamespace: "warpgogol",
    createdAt: "2026-12-26T00:00:00.000Z",
    corpus: {
      schema: "test/corpus@1",
      documents: [
        {
          documentId: "/docs",
          lang: "de",
          segments: [
            { segmentId: "html>body>p:0", text: "Eins." },
            { segmentId: "html>body>p:1", text: "Zwei." },
          ],
        },
      ],
    },
    policy: {
      schema: "language-tools/editorial-policy@1",
      allowTerms: [],
      disabledRules: [],
      coverage: [{ lang: "de", rule: "require-verified" }],
    },
    baseline: {
      schema: "test/baseline@1",
      entries: [],
    },
    editorial: { revision: "editorial-1" },
  };
}

describe("canonical migration helpers", () => {
  it("canonicalizes object keys recursively while preserving array order", async () => {
    const canonical = canonicalJson({ b: "x", a: [{ z: 1, a: 2 }] });
    expect(canonical).toBe('{"a":[{"a":2,"z":1}],"b":"x"}');
    expect(await sha256Hex(canonical)).toBe(
      "9f57c0dba055ce7e8016464389b57eefcf9beb6f9abce6e963d57ccb133e3222",
    );
  });

  it("sorts object keys by deterministic code-unit order rather than locale", () => {
    expect(canonicalJson({ ä: 1, z: 2, a: 3 })).toBe('{"a":3,"z":2,"ä":1}');
  });

  it("hashes empty input with the well-known SHA-256 value", async () => {
    expect(await sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });

  it("computes the versioned finding fingerprint exactly", async () => {
    expect(
      await computeFindingFingerprint({
        tenantScope: "consumer-1\u001fwarpgogol",
        documentId: "/docs",
        segmentId: "spabc",
        offsetStart: 4,
        offsetEnd: 9,
        ruleId: "TEST_RULE",
        matchedTextHash: "8810ad581e59f2bc3928b261707a71308f7e139eb04820366dc4d5c18d980225",
      }),
    ).toBe("ltf_757d6e8288e0e26f9610999c8fead9e5");
  });

  it("summarizes input bundle counts and canonical digests", async () => {
    const value = bundle();
    const summary = await summarizeEvaluationInputBundle(value);
    expect(inputBundleCounts(value)).toEqual({ documents: 1, segments: 2, chars: 10 });
    expect(summary.counts).toEqual({ documents: 1, segments: 2, chars: 10 });
    expect(summary.canonicalBundle).toBe(canonicalJson(value));
    expect(summary.digests.bundle).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(summary.inputBytes).toBe(new TextEncoder().encode(summary.canonicalBundle).byteLength);
  });
});

describe("shadow reconciliation contracts", () => {
  it("accepts a plaintext-free machine-readable reconciliation report", () => {
    const report = shadowReconciliationReportSchema.parse({
      schema: "language-tools/shadow-reconciliation-report@1",
      generatedAt: "2026-12-26T00:00:00.000Z",
      subject: {
        tenantNamespace: "warpgogol",
        accessConsumerDigest: digest("f"),
        systemId: "warpgogol",
        bundleRevision: "bundle-1",
        evaluationId: "eval_test",
      },
      inputs: [{ role: "evaluation-evidence", sha256: digest("a"), bytes: 10 }],
      summary: {
        totalEntries: 2,
        countsByClass: [
          { class: "identical", count: 1 },
          { class: "coverage-delta", count: 1 },
        ],
        countsByClassification: [
          { classification: "baseline-reproduced-exact", count: 1 },
          { classification: "foreign-island-now-uncovered", count: 1 },
        ],
      },
      entries: [
        {
          class: "identical",
          classification: "baseline-reproduced-exact",
          reason: "The legacy accepted finding reproduces under the shadow evaluation.",
          ruleId: "RULE",
          lang: "de",
          documentId: "/docs",
          segmentId: "html>body>p:0",
          legacyKeyDigest: digest("b"),
          evaluationFingerprint: "ltf_0123456789abcdef0123456789abcdef",
          baselineFingerprint: "ltf_0123456789abcdef0123456789abcdef",
        },
        {
          class: "coverage-delta",
          classification: "foreign-island-now-uncovered",
          reason: "A foreign-language island is not checked as the surrounding page language.",
          lang: "en",
          documentId: "/docs",
          segmentId: "html>body>p:1",
        },
      ],
      verdict: { status: "review-required", reasons: ["coverage deltas require review"] },
    });

    expect(report.entries).toHaveLength(2);
  });

  it("rejects a report whose class totals do not match", () => {
    const result = shadowReconciliationReportSchema.safeParse({
      schema: "language-tools/shadow-reconciliation-report@1",
      generatedAt: "2026-12-26T00:00:00.000Z",
      subject: { tenantNamespace: "warpgogol" },
      inputs: [{ role: "evaluation-evidence", sha256: digest("a"), bytes: 10 }],
      summary: {
        totalEntries: 2,
        countsByClass: [{ class: "identical", count: 1 }],
        countsByClassification: [],
      },
      entries: [],
      verdict: { status: "fail", reasons: ["fixture"] },
    });

    expect(result.success).toBe(false);
  });

  it("accepts an exception ledger and rejects backwards expiry", () => {
    const exception = {
      exceptionId: `mex_${"a".repeat(32)}`,
      status: "proposed",
      source: { kind: "legacy-baseline-entry", digest: digest("b") },
      reasonClass: "backend-no-longer-reports",
      reason: "The legacy key did not reproduce in the shadow evaluation.",
      owner: "operator",
      createdAt: "2026-12-26T00:00:00.000Z",
      expiresAt: "2027-03-26T00:00:00.000Z",
      reviewCadence: "before-cutover",
      evidenceRefs: [digest("c")],
      ruleId: "RULE",
      lang: "de",
    };
    const ledger = {
      schema: "language-tools/migration-exception-ledger@1",
      generatedAt: "2026-12-26T00:00:00.000Z",
      subject: { tenantNamespace: "warpgogol" },
      inputs: [{ role: "legacy-baseline", sha256: digest("a"), bytes: 10 }],
      policy: { status: "measurement-proposal" },
      exceptions: [exception],
    };

    expect(migrationExceptionLedgerSchema.parse(ledger).exceptions).toHaveLength(1);
    const duplicate = structuredClone(ledger);
    duplicate.exceptions.push(exception);
    expect(migrationExceptionLedgerSchema.safeParse(duplicate).success).toBe(false);
    const backwards = structuredClone(ledger);
    backwards.exceptions[0].expiresAt = "2026-12-25T00:00:00.000Z";
    expect(migrationExceptionLedgerSchema.safeParse(backwards).success).toBe(false);
  });
});
