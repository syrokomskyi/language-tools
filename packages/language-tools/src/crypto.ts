export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, entry]) => [key, canonicalize(entry)]),
    );
  }
  return value;
}

export async function sha256Hex(value: string | Uint8Array): Promise<string> {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function computeFindingFingerprint(parts: {
  tenantScope: string;
  documentId: string;
  segmentId: string;
  offsetStart: number;
  offsetEnd: number;
  ruleId: string;
  matchedTextHash: string;
}): Promise<string> {
  const canonical = [
    "language-tools/finding@1",
    parts.tenantScope,
    parts.documentId,
    parts.segmentId,
    String(parts.offsetStart),
    String(parts.offsetEnd),
    parts.ruleId,
    parts.matchedTextHash,
  ].join("\u001f");
  return `ltf_${(await sha256Hex(canonical)).slice(0, 32)}`;
}
