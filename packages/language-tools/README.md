# @warpgogol/language-tools

Typed TypeScript client and public contract schemas for Warpgogol Language Tools.

> Status: semver `0.x`. The API is intentionally small but may still make breaking changes before `1.0`.

The package contains no Cloudflare account credentials and no backend implementation. Runtime access is authenticated by Cloudflare Access service tokens.

## Install

```sh
pnpm add @warpgogol/language-tools
```

## Use

```ts
import { LanguageToolsClient } from "@warpgogol/language-tools";

const client = new LanguageToolsClient({
  baseUrl: "https://dev.language.warpgogol.com",
  auth: {
    clientId: process.env.CF_ACCESS_CLIENT_ID!,
    clientSecret: process.env.CF_ACCESS_CLIENT_SECRET!,
  },
});

const capabilities = await client.capabilities();
const result = await client.check({
  schema: "language-tools/check-request@1",
  tenantNamespace: "your-tenant-namespace",
  documentId: "opaque-document-id",
  lang: "de",
  segments: [{ segmentId: "opaque-segment-id", text: "Das ist ein Beispiel." }],
});
```

## Large asynchronous input bundles

Small asynchronous evaluations can still embed `inputBundle` directly in `createEvaluation`. Large or repeated corpus evaluations should upload the typed bundle once as an encrypted input artifact and then create the evaluation by reference:

```ts
const artifact = await client.createEvaluationInputArtifact({
  schema: "language-tools/evaluation-input-artifact-create@1",
  tenantNamespace: "your-tenant-namespace",
  inputBundle,
  client: { name: "your-consumer", version: "1.0" },
  idempotencyKey: "upload-key-unique-to-this-input",
});

const created = await client.createEvaluation({
  schema: "language-tools/evaluation-create@1",
  tenantNamespace: "your-tenant-namespace",
  detailLevel: "minimal",
  inputBundleRef: artifact.inputBundleRef,
  client: { name: "your-consumer", version: "1.0" },
  idempotencyKey: "evaluation-key-unique-to-this-evaluation",
});
```

Input artifacts are encrypted at rest, expire after one day, and are single-use. Replaying the same evaluation creation with the same idempotency key returns the original evaluation; deliberately reusing a consumed artifact for a different evaluation fails closed. Create a fresh artifact for each intentionally new evaluation.

Do not hard-code service-token secrets. Store them in the consumer's secret manager or a local, access-controlled environment file.

## Canonical digests and migration evidence

Consumers that construct or migrate immutable input bundles can use the package helpers rather than reimplementing product digest semantics:

```ts
import {
  computeFindingFingerprint,
  sha256Hex,
  summarizeEvaluationInputBundle,
} from "@warpgogol/language-tools";

const summary = await summarizeEvaluationInputBundle(inputBundle);
// summary.digests.bundle is the canonical digest that artifact upload returns.
```

`canonicalJson`, `sha256Hex`, `inputBundleCounts`, `summarizeEvaluationInputBundle`, and `computeFindingFingerprint` are exported contract helpers. Finding fingerprints remain tenant-scoped: callers must use the same logical tenant scope that the service derives for their Access consumer and tenant namespace.

The package also carries versioned plaintext-minimized migration evidence schemas:

- `language-tools/shadow-reconciliation-report@1` classifies shadow differences as `identical`, `expected-semantic-diff`, `unexplained-diff`, or `coverage-delta`;
- `language-tools/migration-exception-ledger@1` records non-mechanical migration exceptions with owner, evidence references, expiry, and review cadence.

These schemas are migration/evidence contracts, not permission to bypass editorial or operator acceptance. Ambiguous legacy baseline identity must enter the exception ledger rather than being silently rewritten.
