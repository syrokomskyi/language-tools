#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const options = parseArgs(process.argv.slice(2));
if (
  !options.bucketName ||
  !options.leftEvaluationId ||
  !options.rightEvaluationId ||
  !options.output
) {
  console.error(
    "Usage: node scripts/compare-evaluation-evidence.mjs --bucket-name <name> --left-evaluation-id <id> --right-evaluation-id <id> --output <comparison.json> [--left-label <label>] [--right-label <label>]",
  );
  process.exit(2);
}

const leftLabel = options.leftLabel ?? "left";
const rightLabel = options.rightLabel ?? "right";
const leftKey = `results/evaluations/${options.leftEvaluationId}.json`;
const rightKey = `results/evaluations/${options.rightEvaluationId}.json`;
const left = readEvidence(options.bucketName, leftKey);
const right = readEvidence(options.bucketName, rightKey);

const semanticFields = [
  ["findings", (value) => value.findings],
  ["coverageFacts", (value) => value.coverage?.facts],
  ["coverageViolations", (value) => value.coverage?.violations],
  ["baselineDiff", (value) => value.baselineDiff],
  ["semanticDiff", (value) => value.semanticDiff],
  ["errors", (value) => value.errors],
  ["verdict", (value) => value.verdict],
];
const semanticEvidenceComparison = Object.fromEntries(
  semanticFields.map(([name, select]) => [name, compareValues(select(left), select(right))]),
);
const stableInputDigests = compareValues(
  pick(left.inputDigests, ["baseline", "corpus", "policy"]),
  pick(right.inputDigests, ["baseline", "corpus", "policy"]),
);
const stableProvenance = compareValues(
  pick(left.provenance, [
    "backend",
    "baselineSchema",
    "capabilityRevision",
    "corpusSchema",
    "policySchema",
  ]),
  pick(right.provenance, [
    "backend",
    "baselineSchema",
    "capabilityRevision",
    "corpusSchema",
    "policySchema",
  ]),
);
const exactSemanticEquality = Object.values(semanticEvidenceComparison).every(
  (entry) => entry.equal,
);

const summary = {
  schema: "language-tools/evaluation-evidence-comparison@1",
  measuredAt: new Date().toISOString(),
  bucketName: options.bucketName,
  left: evidenceFacts(leftLabel, options.leftEvaluationId, leftKey, left),
  right: evidenceFacts(rightLabel, options.rightEvaluationId, rightKey, right),
  semanticEvidenceComparison,
  exactSemanticEquality,
  detailLevelEqual: left.detailLevel === right.detailLevel,
  inputDigests: {
    stableComponents: stableInputDigests,
    bundleDigestEqual: left.inputDigests?.bundle === right.inputDigests?.bundle,
    leftBundle: left.inputDigests?.bundle,
    rightBundle: right.inputDigests?.bundle,
  },
  tenantNamespaces: {
    equal: left.tenantNamespace === right.tenantNamespace,
    left: left.tenantNamespace,
    right: right.tenantNamespace,
  },
  provenance: {
    stableComponents: stableProvenance,
    fullEqual: canonicalJson(left.provenance) === canonicalJson(right.provenance),
    leftProductRevision: left.provenance?.productRevision,
    rightProductRevision: right.provenance?.productRevision,
    leftBundleRevision: left.provenance?.bundleRevision,
    rightBundleRevision: right.provenance?.bundleRevision,
  },
  cacheCounters: {
    left: left.cache,
    right: right.cache,
    artifactDigestEqual: left.cache?.artifactDigest === right.cache?.artifactDigest,
  },
  counts: {
    leftFindings: left.findings?.length,
    rightFindings: right.findings?.length,
    leftCoverageFacts: left.coverage?.facts?.length,
    rightCoverageFacts: right.coverage?.facts?.length,
  },
  note: "Evidence bodies are processed transiently. This artifact stores only schema facts, counters, equality booleans, revisions, and canonical SHA-256 digests; finding text, matched text, segment text, and raw evidence bodies are intentionally omitted.",
};

mkdirSync(dirname(options.output), { recursive: true });
writeFileSync(options.output, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
chmodSync(options.output, 0o600);
console.log(
  JSON.stringify(
    {
      output: options.output,
      exactSemanticEquality,
      detailLevelEqual: summary.detailLevelEqual,
      stableInputDigestsEqual: stableInputDigests.equal,
      stableProvenanceEqual: stableProvenance.equal,
      leftFindings: summary.counts.leftFindings,
      rightFindings: summary.counts.rightFindings,
    },
    null,
    2,
  ),
);
if (!exactSemanticEquality) {
  process.exit(3);
}

function readEvidence(bucketName, key) {
  const body = cfRaw(["r2", "objects", "get", key, "--bucket-name", bucketName, "--text"]);
  const parsed = JSON.parse(body);
  if (parsed.schema !== "language-tools/evaluation-evidence@1") {
    throw new Error(`${key} is not a language-tools/evaluation-evidence@1 object`);
  }
  return parsed;
}

function evidenceFacts(label, evaluationId, key, evidence) {
  return {
    label,
    evaluationId,
    key,
    schema: evidence.schema,
    tenantNamespace: evidence.tenantNamespace,
    detailLevel: evidence.detailLevel,
    evidenceCanonicalSha256: `sha256:${sha256Hex(canonicalJson(evidence))}`,
  };
}

function compareValues(leftValue, rightValue) {
  const leftCanonical = canonicalJson(leftValue);
  const rightCanonical = canonicalJson(rightValue);
  return {
    equal: leftCanonical === rightCanonical,
    leftSha256: `sha256:${sha256Hex(leftCanonical)}`,
    rightSha256: `sha256:${sha256Hex(rightCanonical)}`,
  };
}

function pick(value, keys) {
  return Object.fromEntries((keys ?? []).map((key) => [key, value?.[key]]));
}

function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, canonicalize(entry)]),
    );
  }
  return value;
}

function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

function cfRaw(args) {
  const result = spawnSync(
    process.platform === "win32" ? "pnpm.cmd" : "pnpm",
    ["--dir", "packages/worker", "exec", "cf", ...args],
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: process.env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `cf ${args.join(" ")} failed: ${(result.stderr || result.stdout).slice(0, 800)}`,
    );
  }
  return result.stdout;
}

function parseArgs(args) {
  const result = {};
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    if (!key.startsWith("--")) {
      throw new Error(`unexpected positional argument: ${key}`);
    }
    result[toCamelCase(key.slice(2))] = args[index + 1];
    index += 1;
  }
  return result;
}

function toCamelCase(value) {
  return value.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}
