import { canonicalJson, sha256Hex } from "./crypto.js";
import { aggregateExcludedUnitsAccounting } from "./excluded-units.js";
import type { AggregateExcludedUnitsAccounting, InputBundle } from "./schemas.js";

export function inputBundleCounts(bundle: InputBundle): {
  documents: number;
  evaluatedUnits: number;
  excludedUnits: number;
  chars: number;
} {
  let evaluatedUnits = 0;
  let excludedUnits = 0;
  let chars = 0;
  for (const document of bundle.corpus.documents) {
    evaluatedUnits += document.units.length;
    excludedUnits += document.excludedUnits?.count ?? 0;
    for (const unit of document.units) {
      chars += unit.text.length;
    }
  }
  return {
    documents: bundle.corpus.documents.length,
    evaluatedUnits,
    excludedUnits,
    chars,
  };
}

export async function summarizeEvaluationInputBundle(bundle: InputBundle): Promise<{
  canonicalBundle: string;
  inputBytes: number;
  digests: {
    bundle: string;
    corpus: string;
    policy: string;
    baseline: string;
  };
  counts: {
    documents: number;
    evaluatedUnits: number;
    excludedUnits: number;
    chars: number;
  };
  excludedUnits: AggregateExcludedUnitsAccounting;
}> {
  const canonicalBundle = canonicalJson(bundle);
  const [bundleDigest, corpusDigest, policyDigest, baselineDigest, excludedUnits] =
    await Promise.all([
      sha256Hex(canonicalBundle),
      sha256Hex(canonicalJson(bundle.corpus)),
      sha256Hex(canonicalJson(bundle.policy)),
      sha256Hex(canonicalJson(bundle.baseline)),
      aggregateExcludedUnitsAccounting(bundle.corpus.documents),
    ]);
  const counts = inputBundleCounts(bundle);
  return {
    canonicalBundle,
    inputBytes: new TextEncoder().encode(canonicalBundle).byteLength,
    digests: {
      bundle: `sha256:${bundleDigest}`,
      corpus: `sha256:${corpusDigest}`,
      policy: `sha256:${policyDigest}`,
      baseline: `sha256:${baselineDigest}`,
    },
    counts,
    excludedUnits,
  };
}
