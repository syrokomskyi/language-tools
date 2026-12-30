# Typed-package 0.2.0 publication evidence (retroactive reconstruction) — 2026-12-30

Status: **publication evidence only; not production refresh, production-traffic validation, Werkstatt onboarding, tenant onboarding, or consumer cutover.**

This document records the npm publication of `@warpgogol/language-tools@0.2.0` — the semantic text-unit contract/client line consumed by the werkstatt RFC-1704 implementation — under `RELEASING.md`.

**Reconstruction honesty note.** Unlike the 0.1.0 publication lane, no contemporaneous publication logs were preserved for 0.2.0: the publication was executed inside an operator-directed composite session whose artifact lane did not retain the publish command output. This document is therefore a retroactive reconstruction assembled on 2026-12-30 from registry metadata, anonymous public-source verification, byte-exact registry-download verification, tarball inspection, and a clean-export rebuild comparison. Every claim below is either a mechanically re-verified fact or explicitly marked as not re-verifiable.

## Boundary

- No production Cloudflare resource was mutated by the publication or by this evidence lane.
- No isolated-development Cloudflare resource was mutated.
- Werkstatt consumer migration is a separate governed wave (RFC-1704 implementation); this document does not authorize it.
- The GitHub default branch was not changed. `develop` is the authoritative public source branch for the current `0.x` line.
- Publication makes the typed client/source available. It is not production deployment, consumer authorization, shadow usage, or authoritative cutover.
- No secret values were printed or copied into evidence.

## Exact release identity

| Field               | Value                                                                             |
| ------------------- | --------------------------------------------------------------------------------- |
| package             | `@warpgogol/language-tools`                                                       |
| version             | `0.2.0`                                                                           |
| package path        | `packages/language-tools`                                                         |
| source branch       | `develop`                                                                         |
| exact source commit | `f7e0a44caf91756dfe30f9145341b1825a3c87ad`                                        |
| annotated tag       | `v0.2.0`                                                                          |
| tag object          | `1c1ae5776b61cd7983ded77ab1bfb9a2f3709195`                                        |
| tag target          | `f7e0a44caf91756dfe30f9145341b1825a3c87ad`                                        |
| registry tarball    | `https://registry.npmjs.org/@warpgogol/language-tools/-/language-tools-0.2.0.tgz` |
| npm dist-tag        | `latest = 0.2.0`                                                                  |

Anonymous public-source verification on 2026-12-30 succeeded:

```text
refs/heads/develop      f7e0a44caf91756dfe30f9145341b1825a3c87ad
refs/tags/v0.2.0        1c1ae5776b61cd7983ded77ab1bfb9a2f3709195
refs/tags/v0.2.0^{}     f7e0a44caf91756dfe30f9145341b1825a3c87ad
GitHub API commit check HTTP 200, sha f7e0a44caf91756dfe30f9145341b1825a3c87ad
```

The tag target is on `develop` (post-stamp freshness bridge), and the publishable `packages/language-tools/package.json` at that commit carries name `@warpgogol/language-tools` version `0.2.0`. The repository-root package remains private `0.1.0` by design; an initial root/subpackage version mismatch reading during reconstruction was verified to be a false alarm.

## Registry metadata and tarball identity

Registry metadata records:

```text
latest:               0.2.0
0.2.0 version time:   2026-12-30T15:21:02.531Z
modified:             2026-12-30T15:21:02.719Z
```

Direct registry tarball download verification on 2026-12-30 returned HTTP `200`, `83,004` bytes, byte-identical content to an independent `npm pack` retrieval, with exact identity:

| Field         | Value                                                                                                                       |
| ------------- | --------------------------------------------------------------------------------------------------------------------------- |
| filename      | `warpgogol-language-tools-0.2.0.tgz` / registry download                                                                    |
| packed size   | `83,004` bytes                                                                                                              |
| unpacked size | `434,306` bytes                                                                                                             |
| file count    | `51`                                                                                                                        |
| npm shasum    | `885d1e5f663fbac89e8d86cf7cfd113922e6d150` (exact match, recomputed sha1)                                                   |
| npm integrity | `sha512-IB/3GCHInEyFMjrRJ5+8athlpwvGf2PEGvmhEV6+MoIFrO9FG4MfRR4OEyn5DXrRDc7W7AD/wBrioRXvb4vzMA==` (exact match, recomputed) |
| sha256        | `f3b115a738c6b973709f51081b1fa62efd573534be23aa34a484ae1f0b443a07`                                                          |

## Tarball inspection

The tarball contains only `dist` JavaScript/type-declaration/map files (48 files) plus `LICENSE`, `README.md`, and `package.json`. It contains no evidence directory, provisioning artifact, worker implementation, `.env`/`.dev.vars`, Access token, worker key, cache key, `.cloudflare` state, `node_modules`, or machine-local state.

A tarball secret-shape scan on 2026-12-30 found no private-key, GitHub/npm-token, product `v1` key, or JWT-like hit. The single flagged candidate is the documentation usage-example line `clientSecret: process.env.CF_ACCESS_CLIENT_SECRET!` in `README.md` — an environment-variable _name_ reference in consumer documentation, not secret material (same classification as the 0.1.0 lane's documentation-only hits).

The published `.js.map` files reference sources but do not embed `sourcesContent`; content equivalence with the tagged source is therefore established by the clean-export rebuild comparison below rather than by source-map inspection.

## Clean-export rebuild comparison

The published tarball content was verified against a clean rebuild on 2026-12-30: the exact tag target `f7e0a44caf91756dfe30f9145341b1825a3c87ad` was exported via `git archive` into a scratch directory, installed with `pnpm install --frozen-lockfile`, and built with `pnpm --filter @warpgogol/language-tools build` (`tsc -p tsconfig.build.json`). Comparison of every published `dist` file against the rebuild result:

```text
differing-files: 0
pub-files:       48
built-files:     48
```

All 48 published `dist` files are byte-identical to the clean rebuild from the tagged source commit. The published package content is exactly reproducible from the public source.

## Consumer install smoke

A clean temporary consumer install check passed on 2026-12-30:

```text
npm install @warpgogol/language-tools@0.2.0 --ignore-scripts   pass
require('@warpgogol/language-tools')                           pass — 117 exports, LanguageToolsClient constructor present
```

The package is additionally already consumed as an exact-pinned dependency of the werkstatt product (RFC-1704 implementation wave), where the same 117-export surface loads and the service-response zod validation layer is exercised by the consumer test suites.

## Pre-publication validation lineage

The published content is the semantic text-unit contract/client wave, which passed the product's full governance chain before publication:

```text
8f3f01a implement: close round-1 review findings on semantic unit contracts
bbde38d review: close semantic unit implementation wave (round 2, pass)
2b80e35 stamp: RFC-0001 + RFC-0002 accepted -> implemented
f7e0a44 review: post-stamp freshness bridge for the semantic unit wave   <- tag target
```

The version bump to `0.2.0` entered in `7328e5f implement: semantic unit contract foundation` and is an ancestor of the tag target. In the publishing session, post-integration verification on the exact develop tip recorded `build:check` green and 244/244 tests passing before the publish command was run. Contemporaneous command transcripts of that verification are not preserved (see the reconstruction honesty note above); the governance-chain commits above are the durable, re-verifiable record.

## Local verification artifacts

Retroactive verification artifacts assembled on 2026-12-30 are preserved under:

```text
artifacts/measurements/publication-0.2.0-reconstruction-20261230/
```

They include the anonymous public-source verification output, registry metadata, registry-download digest verification, the tarball inventory and secret-shape scan output, the clean-export rebuild comparison log, and the consumer install smoke output. These are machine-local evidence artifacts, not package inputs.

## Result and remaining adoption boundary

`@warpgogol/language-tools@0.2.0` is publicly visible on npm, and exact source commit `f7e0a44caf91756dfe30f9145341b1825a3c87ad` is publicly visible on `develop` with annotated tag `v0.2.0`.

Still not performed or authorized by this publication lane:

- production Worker/Container/D1 refresh;
- production observability scoped-access implementation/rehearsal;
- production shadow traffic;
- authoritative consumer cutover beyond the separately governed werkstatt RFC-1704 implementation wave;
- dp7 onboarding;
- legacy container/image mutation.
