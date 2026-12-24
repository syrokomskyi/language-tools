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

Do not hard-code service-token secrets. Store them in the consumer's secret manager or a local, access-controlled environment file.
