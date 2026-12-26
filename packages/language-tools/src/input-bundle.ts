import { canonicalJson, sha256Hex } from "./crypto.js";
import type { InputBundle } from "./schemas.js";

export function inputBundleCounts(bundle: InputBundle): {
  documents: number;
  segments: number;
  chars: number;
} {
  let segments = 0;
  let chars = 0;
  for (const document of bundle.corpus.documents) {
    segments += document.segments.length;
    for (const segment of document.segments) {
      chars += segment.text.length;
    }
  }
  return {
    documents: bundle.corpus.documents.length,
    segments,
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
    segments: number;
    chars: number;
  };
}> {
  const canonicalBundle = canonicalJson(bundle);
  const [bundleDigest, corpusDigest, policyDigest, baselineDigest] = await Promise.all([
    sha256Hex(canonicalBundle),
    sha256Hex(canonicalJson(bundle.corpus)),
    sha256Hex(canonicalJson(bundle.policy)),
    sha256Hex(canonicalJson(bundle.baseline)),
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
  };
}
