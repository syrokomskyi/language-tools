import { describe, expect, it } from "vitest";
import {
  checkRequestSchema, inputBundleSchema, evaluationBaselineSchema,
  editorialPolicySchema, evaluationCoverageFactSchema, evaluationFindingSchema,
  unitRegistryRevisionProvenanceSchema,
} from "../src/schemas.js";
import { computeExcludedUnitsAccounting } from "../src/excluded-units.js";
import { canonicalJson, sha256Hex } from "../src/crypto.js";
import { summarizeEvaluationInputBundle } from "../src/input-bundle.js";

// Invariant binding: INV-semantic-input-01 — independent strict-input mutations,
// document-local identity checks, explicit profiles, and digest-only exclusions.
// Invariant binding: INV-unit-policy-schema-01 — exact opaque scope fields are
// accepted; contradictory rules and retired scope vocabulary are rejected.
const digest = `sha256:${"a".repeat(64)}`;
const policy = () => ({ schema: "language-tools/editorial-policy@2", allowTerms: [], disabledRules: [], coverage: [] });
const unit = () => ({ unitId: "catalog.action", text: "Mehr erfahren", unitKind: "action", analysisProfile: "fragment" });
const request = () => ({ schema: "language-tools/check-request@2", tenantNamespace: "verifier", documentId: "catalog", unitRegistryRevision: "registry:December", lang: "de", units: [unit()] });
const excluded = () => ({ count: 2, digest, classes: [{ exclusionClass: "machine", count: 1, digest }, { exclusionClass: "verbatim", count: 1, digest }] });
const document = () => ({ documentId: "catalog", unitRegistryRevision: "registry:December", lang: "de", units: [unit()] });
const bundle = () => ({ schema: "language-tools/input-bundle@2", bundleRevision: "December snapshot", tenantNamespace: "verifier", createdAt: "2026-12-29T10:00:00Z", corpus: { schema: "producer/inventory@7", documents: [document()] }, policy: policy(), baseline: { schema: "language-tools/evaluation-baseline@2", entries: [] }, editorial: { revision: "initial review" } });
function changed(value: unknown, path: string, replacement: unknown): unknown {
  const copy = structuredClone(value) as Record<string, any>;
  const keys = path.split(".");
  let node: any = copy;
  for (const key of keys.slice(0, -1)) node = node[key];
  if (replacement === undefined) delete node[keys.at(-1)!];
  else node[keys.at(-1)!] = replacement;
  return copy;
}

describe("RFC-0001 interactive semantic inventory", () => {
  it.each(["prose", "fragment"])("accepts explicit %s with inherited or unit language", (analysisProfile) => {
    const input = request();
    input.units[0].analysisProfile = analysisProfile;
    expect(checkRequestSchema.safeParse(input).success).toBe(true);
    expect(checkRequestSchema.safeParse({ ...input, lang: undefined, units: [{ ...input.units[0], lang: "uk" }] }).success).toBe(true);
    expect(checkRequestSchema.safeParse({ ...input, units: [{ ...unit(), locator: { label: "main > card:nth-child(4)" } }] }).success).toBe(true);
    expect(checkRequestSchema.safeParse({ ...input, units: [{ ...unit(), locator: {} }] }).success).toBe(true);
  });
  const invalid: [string, unknown][] = [
    ["schema", "language-tools/check-request@1"], ["schema", undefined],
    ["units", []], ["units.0.unitId", undefined], ["units.0.unitId", ""],
    ["units.0.unitId", "two words"], ["units.0.unitId", "a\u007fb"],
    ["units.0.unitId", "a\u0000b"], ["units.0.unitId", "x".repeat(257)],
    ["units.0.text", ""], ["units.0.analysisProfile", undefined],
    ["units.0.analysisProfile", "proofread"], ["units.0.analysisProfile", "verbatim"],
    ["units.0.unitKind", undefined], ["units.0.unitKind", "Heading"],
    ["units.0.unitKind", "a".repeat(65)], ["units.0.unitKind", "two words"],
    ["units.0.locator", { label: "" }], ["units.0.locator", { label: "x".repeat(257) }],
    ["units.0.locator", { route: "/catalog" }], ["units.0.lang", "DE"],
    ["lang", undefined], ["unitRegistryRevision", undefined],
    ["unitRegistryRevision", ""], ["unitRegistryRevision", "a b"],
    ["unitRegistryRevision", "r".repeat(257)], ["documentId", ""],
    ["extra", true], ["units.0.extra", true], ["profile", "proofread"],
    ["excludedUnits", excluded()],
  ];
  it.each(invalid)("rejects mutation %s = %j", (path, value) => {
    expect(checkRequestSchema.safeParse(changed(request(), path, value)).success).toBe(false);
  });
  it("rejects a duplicate even when its text, profile and language differ", () => {
    expect(checkRequestSchema.safeParse({ ...request(), units: [unit(), { ...unit(), text: "Anderer Text.", analysisProfile: "prose", lang: "uk" }] }).success).toBe(false);
  });
  it("accepts contractual identifier and kind upper bounds", () => {
    expect(checkRequestSchema.safeParse({ ...request(), documentId: "d".repeat(256), unitRegistryRevision: "r".repeat(256), units: [{ ...unit(), unitId: "u".repeat(256), unitKind: "k".repeat(64), locator: { label: "l".repeat(256) } }] }).success).toBe(true);
  });
  it("rejects the full retired segment shape", () => {
    expect(checkRequestSchema.safeParse({ schema: "language-tools/check-request@1", tenantNamespace: "verifier", documentId: "catalog", lang: "de", profile: "proofread", segments: [{ segmentId: "main/1", text: "Hallo", kind: "heading" }] }).success).toBe(false);
  });
});

describe("RFC-0001 asynchronous accounting and clean break", () => {
  it("accepts an exactly empty baseline and policy in a non-vacuous bundle", () => {
    const parsed = inputBundleSchema.parse(bundle());
    expect(parsed.baseline).toEqual({ schema: "language-tools/evaluation-baseline@2", entries: [] });
    expect(parsed.policy).toEqual(policy());
  });
  it("accepts zero evaluated units only with positive excluded inventory", () => {
    const input = { ...bundle(), corpus: { schema: "inventory@1", documents: [{ ...document(), lang: undefined, units: [], excludedUnits: excluded() }] } };
    expect(inputBundleSchema.safeParse(input).success).toBe(true);
    expect(inputBundleSchema.safeParse(changed(input, "corpus.documents.0.excludedUnits", undefined)).success).toBe(false);
  });
  it("allows the same logical slot in separate locale documents", () => {
    const input = bundle();
    input.corpus.documents.push({ ...document(), documentId: "catalog.uk", lang: "uk" });
    expect(inputBundleSchema.safeParse(input).success).toBe(true);
  });
  it.each([
    ["schema", "language-tools/input-bundle@1"], ["baseline.schema", "language-tools/evaluation-baseline@1"],
    ["baseline", undefined], ["corpus.documents", []], ["corpus.extra", true],
    ["corpus.documents.0.units", []], ["corpus.documents.0.lang", undefined],
    ["corpus.documents.0.unitRegistryRevision", undefined], ["corpus.documents.0.extra", true],
    ["editorial.extra", true], ["baseline.extra", true],
  ] as [string, unknown][])("rejects bundle mutation %s", (path, value) => {
    expect(inputBundleSchema.safeParse(changed(bundle(), path, value)).success).toBe(false);
  });
  it("rejects duplicate documents, units and baseline entries", () => {
    expect(inputBundleSchema.safeParse(changed(bundle(), "corpus.documents", [document(), document()])).success).toBe(false);
    expect(inputBundleSchema.safeParse(changed(bundle(), "corpus.documents.0.units", [unit(), unit()])).success).toBe(false);
    const entry = { fingerprint: `ltf2_${"a".repeat(32)}` };
    expect(inputBundleSchema.safeParse(changed(bundle(), "baseline.entries", [entry, entry])).success).toBe(false);
  });
  it.each(["ltf1_" + "a".repeat(32), "main/card/3", "arbitrary-fingerprint"])("rejects non-finding@2 baseline identity %s", (fingerprint) => {
    expect(inputBundleSchema.safeParse(changed(bundle(), "baseline.entries", [{ fingerprint }])).success).toBe(false);
  });
  it("accepts a finding@2 baseline entry", () => {
    expect(evaluationBaselineSchema.safeParse({ schema: "language-tools/evaluation-baseline@2", entries: [{ fingerprint: `ltf2_${"b".repeat(32)}` }] }).success).toBe(true);
  });
  it.each([
    ["count", 0], ["count", -1], ["count", 1.5], ["count", 3], ["digest", "a".repeat(64)],
    ["classes", []], ["classes", [excluded().classes[0], excluded().classes[0]]],
    ["classes.0.count", 0], ["classes.0.digest", "sha256:no"],
    ["classes.0.exclusionClass", "Verbatim"], ["classes.0.exclusionClass", "a".repeat(65)],
    ["text", "private inventory"], ["classes.0.text", "private inventory"],
  ] as [string, unknown][])("rejects malformed or plaintext-bearing exclusion %s", (path, value) => {
    const input = { ...bundle(), corpus: { schema: "inventory@1", documents: [{ ...document(), excludedUnits: changed(excluded(), path, value) }] } };
    expect(inputBundleSchema.safeParse(input).success).toBe(false);
  });
  it("hashes exact excluded UTF-8 text and canonical metadata without transmitting plaintext", async () => {
    const inputs = [
      { documentId: "catalog", unitId: "token.z", unitKind: "token", exclusionClass: "machine", lang: "de", text: "SECRET-β" },
      { documentId: "catalog", unitId: "quote.a", unitKind: "quote", exclusionClass: "verbatim", lang: "uk", text: "Цитата\n" },
    ];
    const entries = await Promise.all([...inputs].sort((a, b) => a.unitId < b.unitId ? -1 : 1).map(async ({ text, ...metadata }) => ({ ...metadata, textDigest: `sha256:${await sha256Hex(text)}` })));
    const accounting = await computeExcludedUnitsAccounting(inputs);
    expect(accounting.count).toBe(2);
    expect(accounting.digest).toBe(`sha256:${await sha256Hex(canonicalJson(entries))}`);
    for (const entry of accounting.classes) expect(entry.digest).toBe(`sha256:${await sha256Hex(canonicalJson(entries.filter((item) => item.exclusionClass === entry.exclusionClass)))}`);
    expect(await computeExcludedUnitsAccounting([...inputs].reverse())).toEqual(accounting);
    expect(JSON.stringify(accounting)).not.toContain("SECRET");
    await expect(computeExcludedUnitsAccounting([inputs[0], inputs[0]])).rejects.toThrow();
    await expect(computeExcludedUnitsAccounting([])).rejects.toThrow();
  });
  it("digests the complete canonical bundle and its exact component objects", async () => {
    const input = inputBundleSchema.parse(bundle());
    const summary = await summarizeEvaluationInputBundle(input);
    expect(summary.digests.bundle).toBe(`sha256:${await sha256Hex(canonicalJson(input))}`);
    for (const name of ["corpus", "policy", "baseline"] as const) expect(summary.digests[name]).toBe(`sha256:${await sha256Hex(canonicalJson(input[name]))}`);
  });
});

describe("RFC-0002 exact editorial schema", () => {
  const scope = { documentId: "catalog[*]?", unitId: "action[*]?", lang: "de", ruleId: "SPELLING", unitKind: "action", analysisProfile: "fragment" };
  it("accepts all conjunctive fields and literal glob-like identity characters", () => {
    expect(editorialPolicySchema.safeParse({ ...policy(), disabledRules: [{ ruleId: "SPELLING", reason: "accepted name", scope }], allowTerms: [{ term: "Warpgogol", reason: "name", scope }] }).success).toBe(true);
  });
  it.each([{ segmentKind: "heading" }, { documentGlob: "catalog*" }, { unitId: "" }, { unitId: "bad id" }, { unitKind: "Heading" }, { analysisProfile: "proofread" }])("rejects scope %j", (scope) => {
    for (const collection of ["allowTerms", "disabledRules"]) {
      const entry = collection === "allowTerms" ? { term: "Name", reason: "name", scope } : { ruleId: "SPELLING", reason: "name", scope };
      expect(editorialPolicySchema.safeParse({ ...policy(), [collection]: [entry] }).success).toBe(false);
    }
  });
  it("rejects contradictory rule scope and retired policy schema", () => {
    expect(editorialPolicySchema.safeParse({ ...policy(), disabledRules: [{ ruleId: "SPELLING", reason: "name", scope: { ruleId: "GRAMMAR" } }] }).success).toBe(false);
    expect(editorialPolicySchema.safeParse({ ...policy(), schema: "language-tools/editorial-policy@1" }).success).toBe(false);
  });
});

describe("RFC-0001 evidence identity contracts", () => {
  const fact = { documentId: "catalog", unitId: "catalog.action", lang: "de", unitKind: "action", analysisProfile: "fragment", status: "supported", checked: true };
  it("requires unitId in coverage and finding envelopes", () => {
    expect(evaluationCoverageFactSchema.safeParse(fact).success).toBe(true);
    expect(evaluationCoverageFactSchema.safeParse(changed(fact, "unitId", undefined)).success).toBe(false);
    expect(evaluationCoverageFactSchema.safeParse({ ...changed(fact, "unitId", undefined) as object, segmentId: "main/1" }).success).toBe(false);
    const finding = { ...fact, finding: { fingerprint: "ltf2_" + "a".repeat(32), rule: { id: "SPELLING" }, message: "Check", offset: 0, length: 4, matchedText: "Mehr", replacements: [] } };
    expect(evaluationFindingSchema.safeParse(finding).success).toBe(true);
    expect(evaluationFindingSchema.safeParse(changed(finding, "unitId", undefined)).success).toBe(false);
  });
  it("requires document-attributed producer registry provenance", () => {
    expect(unitRegistryRevisionProvenanceSchema.safeParse({ documentId: "catalog", unitRegistryRevision: "registry:December" }).success).toBe(true);
    expect(unitRegistryRevisionProvenanceSchema.safeParse({ documentId: "catalog" }).success).toBe(false);
  });
});
