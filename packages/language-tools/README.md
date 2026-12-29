# @warpgogol/language-tools

Typed TypeScript client and public contract schemas for Warpgogol Language Tools.

> Status: semver `0.x`. The API is intentionally small but may still make breaking changes before `1.0`.

The package contains no Cloudflare account credentials and no backend implementation. Runtime access is authenticated by Cloudflare Access service tokens.

## Semver `0.x` compatibility and upgrades

This is a `0.x` package. Minor releases may contain breaking contract or client behavior changes before `1.0`; patch releases are intended for backward-compatible fixes but should still be reviewed. Pin deliberately, upgrade through the consumer's own contract/shadow tests, and inspect the release diff or migration notes when present. Do not assume that additive schema fields guarantee compatibility with strict consumer-side validation.

## Install

```sh
pnpm add @warpgogol/language-tools
```

## Use

```ts
import { LanguageToolsClient } from "@warpgogol/language-tools";

const client = new LanguageToolsClient({
  baseUrl: process.env.LANGUAGE_TOOLS_BASE_URL ?? "https://language.warpgogol.com",
  auth: {
    clientId: process.env.CF_ACCESS_CLIENT_ID!,
    clientSecret: process.env.CF_ACCESS_CLIENT_SECRET!,
  },
});

const capabilities = await client.capabilities();
const result = await client.check({
  schema: "language-tools/check-request@2",
  tenantNamespace: "your-tenant-namespace",
  documentId: "opaque-document-id",
  unitRegistryRevision: "producer-unit-registry-revision",
  lang: "de",
  units: [
    {
      unitId: "opaque-unit-id",
      unitKind: "paragraph",
      analysisProfile: "prose",
      text: "Das ist ein Beispiel.",
    },
  ],
});
```

## Production-control and error metadata

`capabilities()` returns the service's machine-readable `productionControls` disclosure. The initial baseline includes asynchronous evaluation admission caps, backend concurrency/burst/cadence/circuit controls, and response/evidence byte caps. Interactive `/v1/check` usage/cost metering is measurement-only; numeric interactive frequency and cost `429` enforcement is explicitly disclosed as `not-configured`.

Failed API calls throw `LanguageToolsApiError` with typed `code`, `retryable`, and optional `details` metadata. For `429 rate_limited` responses, inspect `details.limit`, `details.scope` where present, `details.retryAfterMs`, and `details.policyRevision` instead of inferring policy from the status code or message. For `413 payload_too_large`, inspect `details.limit`, `details.max`, and `details.actual`; do not retry the same oversized output in a loop.

## Large asynchronous input bundles

Small asynchronous evaluations can still embed `inputBundle` directly in `createEvaluation`. Large or repeated corpus evaluations should upload the typed bundle once as an encrypted input artifact and then create the evaluation by reference:

```ts
const artifact = await client.createEvaluationInputArtifact({
  schema: "language-tools/evaluation-input-artifact-create@2",
  tenantNamespace: "your-tenant-namespace",
  inputBundle,
  client: { name: "your-consumer", version: "1.0" },
  idempotencyKey: "upload-key-unique-to-this-input",
});

const created = await client.createEvaluation({
  schema: "language-tools/evaluation-create@2",
  tenantNamespace: "your-tenant-namespace",
  detailLevel: "minimal",
  inputBundleRef: artifact.inputBundleRef,
  client: { name: "your-consumer", version: "1.0" },
  idempotencyKey: "evaluation-key-unique-to-this-evaluation",
});
```

Input artifacts are encrypted at rest, expire after one day, and are single-use. Replaying the same evaluation creation with the same idempotency key returns the original evaluation; deliberately reusing a consumed artifact for a different evaluation fails closed. Create a fresh artifact for each intentionally new evaluation.

Do not hard-code service-token secrets. Store them in the consumer's secret manager or a local, access-controlled environment file.

## Canonical digests and semantic input evidence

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

`canonicalJson`, `sha256Hex`, `inputBundleCounts`, `summarizeEvaluationInputBundle`, `computeExcludedUnitsAccounting`, and `computeFindingFingerprint` are exported contract helpers. Finding fingerprints are `language-tools/finding@2` values over semantic unit identity, effective language, analysis profile, matrix revision, exact span, rule, tenant scope, and matched-text digest. Callers must use the same logical tenant scope that the service derives for their Access consumer and tenant namespace.

The service does not accept positional locators as analysis identity. Producers must assign stable opaque `unitId` values, declare each unit's `unitKind` and `analysisProfile`, and bind every document or interactive request to a producer-owned `unitRegistryRevision`. Excluded units are represented only by count/class/digest accounting, never plaintext. Runtime evaluation evidence may still report `semanticDiff.status: "not-requested"` until the separate semantic-release-diff lane exists.
