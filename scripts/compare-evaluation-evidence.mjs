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
  ["coverageFacts", (value) => value.coverage?.facts],
  ["coverageViolations", (value) => value.coverage?.violations],
  ["semanticDiff", (value) => value.semanticDiff],
  ["errors", (value) => value.errors],
  ["verdict", (value) => value.verdict],
];
const findingDiagnostics = compareFindingArrays(left.findings, right.findings);
const fingerprintTranslation = buildFingerprintTranslation(
  left.findings,
  right.findings,
  findingDiagnostics,
);
const baselineDiffDiagnostics = compareBaselineDiff(
  left.baselineDiff,
  right.baselineDiff,
  fingerprintTranslation,
);
const exactTenantBoundSemanticEvidenceComparison = {
  findings: compareValues(left.findings, right.findings),
  baselineDiff: compareValues(left.baselineDiff, right.baselineDiff),
  ...Object.fromEntries(
    semanticFields.map(([name, select]) => [name, compareValues(select(left), select(right))]),
  ),
};
const semanticEvidenceComparison = {
  findings: {
    equal: findingDiagnostics.tenantIndependent?.sequenceEqual === true,
    leftSha256: findingDiagnostics.tenantIndependent?.leftSha256,
    rightSha256: findingDiagnostics.tenantIndependent?.rightSha256,
    exactTenantBound: exactTenantBoundSemanticEvidenceComparison.findings,
    comparisonBasis:
      "exact sequence equality of all tenant-independent finding fields; finding.fingerprint is excluded here because it intentionally includes tenant scope",
  },
  baselineDiff: {
    equal: baselineDiffDiagnostics.translationAdjusted?.equal === true,
    leftSha256: baselineDiffDiagnostics.translationAdjusted?.leftTranslatedSha256,
    rightSha256: baselineDiffDiagnostics.translationAdjusted?.rightSha256,
    exactTenantBound: exactTenantBoundSemanticEvidenceComparison.baselineDiff,
    translation: fingerprintTranslation,
    comparisonBasis:
      "left tenant-bound fingerprints translated into right tenant fingerprint space through the exactly aligned finding sequence, then compared as exact ordered arrays",
  },
  ...Object.fromEntries(
    semanticFields.map(([name, select]) => [name, compareValues(select(left), select(right))]),
  ),
};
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
const semanticEquality = Object.values(semanticEvidenceComparison).every((entry) => entry.equal);
const exactTenantBoundSemanticEquality = Object.values(
  exactTenantBoundSemanticEvidenceComparison,
).every((entry) => entry.equal);
const semanticDiagnostics = {
  findings: findingDiagnostics,
  baselineDiff: baselineDiffDiagnostics,
};

const summary = {
  schema: "language-tools/evaluation-evidence-comparison@2",
  measuredAt: new Date().toISOString(),
  bucketName: options.bucketName,
  left: evidenceFacts(leftLabel, options.leftEvaluationId, leftKey, left),
  right: evidenceFacts(rightLabel, options.rightEvaluationId, rightKey, right),
  semanticEvidenceComparison,
  semanticDiagnostics,
  semanticEquality,
  exactTenantBoundSemanticEquality,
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
  note: "Evidence bodies are processed transiently. This artifact stores only schema facts, counters, equality booleans, revisions, and canonical SHA-256 digests; finding text, matched text, unit text, and raw evidence bodies are intentionally omitted.",
};

mkdirSync(dirname(options.output), { recursive: true });
writeFileSync(options.output, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
chmodSync(options.output, 0o600);
console.log(
  JSON.stringify(
    {
      output: options.output,
      semanticEquality,
      exactTenantBoundSemanticEquality,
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
if (!semanticEquality) {
  process.exit(3);
}

function readEvidence(bucketName, key) {
  const body = cfRaw(["r2", "objects", "get", key, "--bucket-name", bucketName, "--text"]);
  const parsed = JSON.parse(body);
  if (parsed.schema !== "language-tools/evaluation-evidence@2") {
    throw new Error(`${key} is not a language-tools/evaluation-evidence@2 object`);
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

function compareFindingArrays(leftValue, rightValue) {
  if (!Array.isArray(leftValue) || !Array.isArray(rightValue)) {
    return { available: false };
  }
  const leftCanonical = leftValue.map(canonicalJson);
  const rightCanonical = rightValue.map(canonicalJson);
  const leftKeys = leftValue.map(findingKeyDigest);
  const rightKeys = rightValue.map(findingKeyDigest);
  const mismatchIndexes = [];
  const sharedKeyDigestPairs = new Map();
  const length = Math.min(leftCanonical.length, rightCanonical.length);
  for (let index = 0; index < length; index += 1) {
    if (leftCanonical[index] !== rightCanonical[index]) {
      mismatchIndexes.push(index);
      if (leftKeys[index] === rightKeys[index] && !sharedKeyDigestPairs.has(leftKeys[index])) {
        sharedKeyDigestPairs.set(leftKeys[index], [leftValue[index], rightValue[index]]);
      }
    }
  }
  const firstPair = sharedKeyDigestPairs.values().next().value;
  const leftTenantIndependent = leftValue.map(stripFindingFingerprint);
  const rightTenantIndependent = rightValue.map(stripFindingFingerprint);
  const leftTenantIndependentCanonical = leftTenantIndependent.map(canonicalJson);
  const rightTenantIndependentCanonical = rightTenantIndependent.map(canonicalJson);
  const tenantIndependentMismatchCount =
    leftTenantIndependentCanonical.filter(
      (entry, index) =>
        index >= rightTenantIndependentCanonical.length ||
        entry !== rightTenantIndependentCanonical[index],
    ).length +
    Math.max(0, rightTenantIndependentCanonical.length - leftTenantIndependentCanonical.length);
  return {
    available: true,
    sameLength: leftValue.length === rightValue.length,
    lengths: [leftValue.length, rightValue.length],
    positionalMismatchCount:
      mismatchIndexes.length + Math.abs(leftValue.length - rightValue.length),
    firstMismatchIndex: mismatchIndexes[0],
    exactSortedMultisetEqual:
      canonicalJson([...leftCanonical].sort()) === canonicalJson([...rightCanonical].sort()),
    stableKeySequenceEqual: canonicalJson(leftKeys) === canonicalJson(rightKeys),
    firstMismatchEntryDigests:
      mismatchIndexes.length > 0
        ? {
            leftSha256: `sha256:${sha256Hex(leftCanonical[mismatchIndexes[0]])}`,
            rightSha256: `sha256:${sha256Hex(rightCanonical[mismatchIndexes[0]])}`,
            sameStableKeyDigest: leftKeys[mismatchIndexes[0]] === rightKeys[mismatchIndexes[0]],
          }
        : undefined,
    firstSameKeyFieldDiffs: firstPair ? redactedValueDiffs(firstPair[0], firstPair[1], 12) : [],
    tenantIndependent: {
      sequenceEqual: canonicalJson(leftTenantIndependent) === canonicalJson(rightTenantIndependent),
      sortedMultisetEqual:
        canonicalJson([...leftTenantIndependentCanonical].sort()) ===
        canonicalJson([...rightTenantIndependentCanonical].sort()),
      positionalMismatchCount: tenantIndependentMismatchCount,
      leftSha256: `sha256:${sha256Hex(canonicalJson(leftTenantIndependent))}`,
      rightSha256: `sha256:${sha256Hex(canonicalJson(rightTenantIndependent))}`,
      comparisonBasis:
        "all finding fields except finding.fingerprint, because fingerprints intentionally include the tenant scope and the cold-cache measurement deliberately used a fresh tenant namespace",
    },
    note: "Finding arrays are compared as exact sequences and as sorted exact-entry multisets. Stable key digests cover document/unit/lang/kind/profile/fingerprint/rule/offset/length without storing those values in this artifact.",
  };
}

function stripFindingFingerprint(value) {
  if (!value || typeof value !== "object" || !value.finding) {
    return value;
  }
  const { fingerprint, ...findingWithoutFingerprint } = value.finding;
  void fingerprint;
  return {
    ...value,
    finding: findingWithoutFingerprint,
  };
}

function buildFingerprintTranslation(leftValue, rightValue, diagnostics) {
  if (
    !Array.isArray(leftValue) ||
    !Array.isArray(rightValue) ||
    diagnostics?.tenantIndependent?.sequenceEqual !== true ||
    leftValue.length !== rightValue.length
  ) {
    return {
      available: false,
      consistent: false,
      reason:
        "tenant-independent finding sequences must be exactly aligned before tenant-bound fingerprints can be translated",
    };
  }
  const forward = new Map();
  const reverse = new Map();
  let forwardConflictCount = 0;
  let reverseConflictCount = 0;
  let invalidPairCount = 0;
  for (let index = 0; index < leftValue.length; index += 1) {
    const leftFingerprint = leftValue[index]?.finding?.fingerprint;
    const rightFingerprint = rightValue[index]?.finding?.fingerprint;
    if (typeof leftFingerprint !== "string" || typeof rightFingerprint !== "string") {
      invalidPairCount += 1;
      continue;
    }
    if (forward.has(leftFingerprint) && forward.get(leftFingerprint) !== rightFingerprint) {
      forwardConflictCount += 1;
    }
    if (reverse.has(rightFingerprint) && reverse.get(rightFingerprint) !== leftFingerprint) {
      reverseConflictCount += 1;
    }
    forward.set(leftFingerprint, rightFingerprint);
    reverse.set(rightFingerprint, leftFingerprint);
  }
  const consistent =
    forwardConflictCount === 0 && reverseConflictCount === 0 && invalidPairCount === 0;
  const result = {
    available: true,
    consistent,
    alignedPairs: leftValue.length,
    uniqueLeftFingerprints: forward.size,
    uniqueRightFingerprints: reverse.size,
    forwardConflictCount,
    reverseConflictCount,
    invalidPairCount,
    translationMapSha256: `sha256:${sha256Hex(canonicalJson([...forward.entries()].sort()))}`,
    note: "Only counts, consistency facts, and a digest of the fingerprint mapping are stored; raw tenant-bound fingerprints are not copied into this artifact.",
  };
  Object.defineProperty(result, "forwardMap", {
    value: forward,
    enumerable: false,
  });
  return result;
}

function compareBaselineDiff(leftValue, rightValue, translation) {
  const result = {};
  for (const key of ["new", "matched", "stale"]) {
    const leftArray = Array.isArray(leftValue?.[key]) ? leftValue[key] : [];
    const rightArray = Array.isArray(rightValue?.[key]) ? rightValue[key] : [];
    result[key] = {
      sameLength: leftArray.length === rightArray.length,
      lengths: [leftArray.length, rightArray.length],
      sequenceEqual: canonicalJson(leftArray) === canonicalJson(rightArray),
      sortedSetEqual:
        canonicalJson([...new Set(leftArray)].sort()) ===
        canonicalJson([...new Set(rightArray)].sort()),
      positionalMismatchCount:
        leftArray.filter(
          (entry, index) => index >= rightArray.length || entry !== rightArray[index],
        ).length + Math.max(0, rightArray.length - leftArray.length),
    };
  }
  result.countsEqual = canonicalJson(leftValue?.counts) === canonicalJson(rightValue?.counts);
  result.translationAdjusted = translateBaselineDiffInput(
    leftValue,
    rightValue,
    translation,
    result.countsEqual,
  );
  result.note =
    "Fingerprint arrays are ordering-sensitive insertion-order projections. Raw sortedSetEqual refers to tenant-bound values; translationAdjusted is the semantic cross-tenant comparison when available.";
  return result;
}

function translateBaselineDiffInput(leftValue, rightValue, translation, countsEqual) {
  if (!translation?.available || !translation.consistent) {
    return {
      available: false,
      equal: false,
      reason: "fingerprint translation is unavailable or inconsistent",
    };
  }
  const forward = translation.forwardMap;
  if (!(forward instanceof Map)) {
    return {
      available: false,
      equal: false,
      reason: "internal fingerprint mapping unavailable to comparator",
    };
  }
  let unknownLeftFingerprintCount = 0;
  const translateArray = (value) =>
    (Array.isArray(value) ? value : []).map((fingerprint) => {
      const translated = forward.get(fingerprint);
      if (translated === undefined) {
        unknownLeftFingerprintCount += 1;
      }
      return translated;
    });
  const translated = {
    new: translateArray(leftValue?.new),
    matched: translateArray(leftValue?.matched),
    stale: translateArray(leftValue?.stale),
    counts: leftValue?.counts,
  };
  const arrayComparisons = Object.fromEntries(
    ["new", "matched", "stale"].map((key) => [
      key,
      {
        sequenceEqual: canonicalJson(translated[key]) === canonicalJson(rightValue?.[key] ?? []),
        lengths: [
          translated[key].length,
          Array.isArray(rightValue?.[key]) ? rightValue[key].length : 0,
        ],
      },
    ]),
  );
  const arraysEqual = Object.values(arrayComparisons).every((entry) => entry.sequenceEqual);
  const equal = countsEqual && arraysEqual && unknownLeftFingerprintCount === 0;
  return {
    available: true,
    equal,
    countsEqual,
    arrays: arrayComparisons,
    unknownLeftFingerprintCount,
    leftTranslatedSha256: `sha256:${sha256Hex(canonicalJson(translated))}`,
    rightSha256: `sha256:${sha256Hex(canonicalJson(rightValue))}`,
    note: "The left tenant-bound fingerprint arrays are translated into right-tenant fingerprint space before exact ordered comparison. Raw fingerprints are used only in memory.",
  };
}

function findingKeyDigest(value) {
  return sha256Hex(
    canonicalJson({
      documentId: value?.documentId,
      unitId: value?.unitId,
      lang: value?.lang,
      unitKind: value?.unitKind,
      analysisProfile: value?.analysisProfile,
      fingerprint: value?.finding?.fingerprint,
      ruleId: value?.finding?.rule?.id,
      offset: value?.finding?.offset,
      length: value?.finding?.length,
    }),
  );
}

function redactedValueDiffs(leftValue, rightValue, limit) {
  const diffs = [];
  const visit = (left, right, path) => {
    if (diffs.length >= limit) {
      return;
    }
    if (canonicalJson(left) === canonicalJson(right)) {
      return;
    }
    if (
      left !== null &&
      right !== null &&
      typeof left === "object" &&
      typeof right === "object" &&
      Array.isArray(left) === Array.isArray(right)
    ) {
      const keys = Array.isArray(left)
        ? Array.from({ length: Math.max(left.length, right.length) }, (_, index) => String(index))
        : [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
      for (const key of keys) {
        visit(left?.[key], right?.[key], path ? `${path}.${key}` : key);
      }
      return;
    }
    diffs.push({
      path,
      leftType: Array.isArray(left) ? "array" : left === null ? "null" : typeof left,
      rightType: Array.isArray(right) ? "array" : right === null ? "null" : typeof right,
      leftSha256: `sha256:${sha256Hex(canonicalJson(left))}`,
      rightSha256: `sha256:${sha256Hex(canonicalJson(right))}`,
      leftLength: typeof left === "string" || Array.isArray(left) ? left.length : undefined,
      rightLength: typeof right === "string" || Array.isArray(right) ? right.length : undefined,
    });
  };
  visit(leftValue, rightValue, "");
  return diffs;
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
