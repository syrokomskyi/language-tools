#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createHash } from "node:crypto";

const options = parseArgs(process.argv.slice(2));
if (!options.corpus || !options.output || !options.bundleRevision) {
  console.error(
    "Usage: node scripts/build-werkstatt-evaluation-input.mjs --corpus <text-corpus.json> --output <create-request.json> --bundle-revision <revision> [--created-at <iso>] [--detail-level minimal|standard|diagnostic] [--idempotency-key <key>] [--coverage-expires-at <iso>] [--tenant-namespace <namespace>]",
  );
  process.exit(2);
}

if (!["minimal", "standard", "diagnostic"].includes(options.detailLevel ?? "diagnostic")) {
  throw new Error("--detail-level must be minimal, standard, or diagnostic");
}
if (options.idempotencyKey && options.idempotencyKey.length > 128) {
  throw new Error("--idempotency-key exceeds 128 characters");
}
const corpus = JSON.parse(readFileSync(options.corpus, "utf8"));
if (corpus.schema !== "werkstatt/text-corpus@1" || !Array.isArray(corpus.pages)) {
  throw new Error("input is not a werkstatt/text-corpus@1 artifact");
}
const tenantNamespace = options.tenantNamespace ?? corpus.systemId ?? "warpgogol";
if (!/^[a-z0-9][a-z0-9._-]*$/.test(tenantNamespace) || tenantNamespace.length > 128) {
  throw new Error("--tenant-namespace must be a lowercase opaque tenant id");
}

const documents = corpus.pages.map((page, pageIndex) => {
  if (!Array.isArray(page.segments) || page.segments.length === 0) {
    throw new Error(`corpus page ${pageIndex} has no segments`);
  }
  const documentId = page.route || page.file || `page-${pageIndex}`;
  if (documentId.length > 256) {
    throw new Error(`documentId exceeds 256 characters: ${documentId}`);
  }
  return {
    documentId,
    lang: page.lang,
    segments: page.segments.map((segment, segmentIndex) => {
      if (typeof segment.text !== "string" || segment.text.length === 0) {
        throw new Error(`empty segment text at ${documentId}#${segmentIndex}`);
      }
      return {
        segmentId: `s${String(segmentIndex).padStart(4, "0")}`,
        text: segment.text,
        ...(segment.lang ? { lang: segment.lang } : {}),
        kind: segment.kind,
        locator: {
          label: String(segment.path ?? "").slice(0, 256),
        },
      };
    }),
  };
});

const languages = [
  ...new Set(
    documents.flatMap((document) =>
      document.segments.map((segment) => segment.lang ?? document.lang),
    ),
  ),
].sort();
const expiresAt = options.coverageExpiresAt ?? "2027-01-01T00:00:00Z";
const coverage = languages.map((lang) =>
  lang === "de" || lang === "uk"
    ? { lang, rule: "allow-spell-only" }
    : {
        lang,
        rule: "allow-uncovered",
        expiresAt,
        reason:
          "Measurement-only coverage allowance; production coverage ownership remains with Werkstatt.",
      },
);

const request = {
  schema: "language-tools/evaluation-create@1",
  tenantNamespace,
  detailLevel: options.detailLevel ?? "diagnostic",
  inputBundle: {
    schema: "language-tools/input-bundle@1",
    bundleRevision: options.bundleRevision,
    tenantNamespace,
    createdAt: options.createdAt ?? new Date().toISOString(),
    corpus: {
      schema: corpus.schema,
      documents,
    },
    policy: {
      schema: "language-tools/editorial-policy@1",
      allowTerms: [],
      disabledRules: [],
      coverage,
    },
    baseline: {
      schema: "language-tools/evaluation-baseline@1",
      entries: [],
    },
    editorial: {
      revision: "measurement-no-editorial-1",
    },
  },
  client: {
    name: "language-tools-measurement",
    version: "0.1.0",
  },
  ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
};

const body = `${JSON.stringify(request)}\n`;
mkdirSync(dirname(options.output), { recursive: true });
writeFileSync(options.output, body, "utf8");

let segments = 0;
let chars = 0;
for (const document of documents) {
  for (const segment of document.segments) {
    segments += 1;
    chars += segment.text.length;
  }
}
console.log(
  JSON.stringify(
    {
      output: options.output,
      bytes: Buffer.byteLength(body),
      sha256: `sha256:${createHash("sha256").update(body).digest("hex")}`,
      systemId: corpus.systemId,
      documents: documents.length,
      segments,
      chars,
      languages,
      detailLevel: request.detailLevel,
    },
    null,
    2,
  ),
);

function parseArgs(args) {
  const result = {};
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    if (!key.startsWith("--")) {
      throw new Error(`unexpected positional argument: ${key}`);
    }
    const name = key.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    const value = args[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`missing value for ${key}`);
    }
    result[name] = value;
    index += 1;
  }
  return result;
}
