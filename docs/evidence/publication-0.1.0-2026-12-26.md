# Initial typed-package publication evidence — 2026-12-26

Status: **publication evidence only; not production refresh, production-traffic validation, Werkstatt onboarding, tenant onboarding, or consumer cutover.**

This document records the first public source push and npm publication of the typed Language Tools contract/client package under `RELEASING.md`.

## Boundary

- No production Cloudflare resource was mutated.
- No isolated-development Cloudflare resource was mutated.
- Werkstatt, client sites, dp7, and the legacy local LanguageTool container/image were not mutated.
- The GitHub default branch was not changed. `main` remains the historical scaffold branch; `develop` is the authoritative public source branch for the current `0.x` line.
- Publication makes the typed client/source available. It is not production deployment, consumer authorization, shadow usage, or authoritative cutover.
- No secret values were printed or copied into evidence.

## Exact release identity

| Field               | Value                                                                             |
| ------------------- | --------------------------------------------------------------------------------- |
| package             | `@warpgogol/language-tools`                                                       |
| version             | `0.1.0`                                                                           |
| package path        | `packages/language-tools`                                                         |
| source branch       | `develop`                                                                         |
| exact source commit | `047f9534614cdf91101f4751e9dd785d65d53807`                                        |
| annotated tag       | `v0.1.0`                                                                          |
| tag object          | `e5a8ec6973fb8b21b474ef3f68f6f781e5c22e66`                                        |
| tag target          | `047f9534614cdf91101f4751e9dd785d65d53807`                                        |
| registry tarball    | `https://registry.npmjs.org/@warpgogol/language-tools/-/language-tools-0.1.0.tgz` |
| npm dist-tag        | `latest = 0.1.0`                                                                  |

Anonymous public-source verification succeeded before publication:

```text
refs/heads/develop      047f9534614cdf91101f4751e9dd785d65d53807
refs/tags/v0.1.0        e5a8ec6973fb8b21b474ef3f68f6f781e5c22e66
refs/tags/v0.1.0^{}     047f9534614cdf91101f4751e9dd785d65d53807
GitHub API commit check HTTP 200, sha 047f9534614cdf91101f4751e9dd785d65d53807
```

## Pre-push validation and secret scan

Post-integration validation in the primary checkout passed before publication:

```text
pnpm install --frozen-lockfile   pass
pnpm format:check                pass
pnpm types                       pass
pnpm build:check                 pass
pnpm test                        pass — 23 files / 156 tests
pnpm cf:build                    pass
pnpm deploy:dry-run              pass
pnpm provision:dev               pass — dry-run planning mode
pnpm provision:prod              pass — dry-run planning mode
```

The tracked working tree was clean. Full pre-push scanning covered:

```text
current tracked files:       163
reachable history blobs:     460
reachable commit messages:   162
bytes scanned:               6,525,836
```

Scan layers included exact private-key/token detectors, product `v1` key-envelope detection, targeted high-risk assignment detection, narrow bare bearer-token shapes, suspicious filenames, and exact equality checks against local ignored Access service-token and worker/prod encryption-key artifacts without printing values. No real secret material was found:

- targeted high-risk assignment candidates after placeholder/expression/identifier filtering: `0`;
- exact critical token/private-key findings: `0`;
- suspicious tracked/history filenames: only the documentation file `docs/runbooks/service-token-rotation.md`;
- local ignored `CF_ACCESS_CLIENT_ID`/`CF_ACCESS_CLIENT_SECRET` exact-equality hits in tracked tree/history/commit messages: none;
- the two unique `v1.` literals in worker unit tests occurred `37` times across history but had no exact or hash equality with any checked local dev/prod worker-secret artifact or `packages/worker/.dev.vars`; they are test-only fixtures, not operational secret material;
- two bare high-entropy candidates were artifact path/digest evidence strings, not bearer credentials.

The scan was a layered local scanner rather than a third-party scanner verdict. It was intentionally redacted and manually classified high-signal false positives such as public digests, artifact filenames, schema constants, and test fixtures. The redacted verdict is preserved in the local artifact directory named below. History rewriting was not needed and was not performed.

## Clean release build and tarball inspection

The package was built from a temporary `git archive` export of exact commit `047f9534614cdf91101f4751e9dd785d65d53807`, not from a dirty working tree:

```text
pnpm install --frozen-lockfile                         pass
pnpm --filter @warpgogol/language-tools build          pass
pnpm --filter @warpgogol/language-tools build:check    pass
pnpm --filter @warpgogol/language-tools test           pass — 4 files / 46 tests
npm publish --access public --dry-run --json           pass
```

Tarball inspection passed before publication. The tarball contains only `dist` JavaScript/type-declaration/map files plus `LICENSE`, `README.md`, and `package.json`. It contains no evidence directory, provisioning artifact, worker implementation, `.env`/`.dev.vars`, Access token, worker key, cache key, `.cloudflare` state, `node_modules`, or machine-local state. A tarball secret-shape scan found no private-key, GitHub/npm-token, Access-secret assignment, product `v1` key, or JWT-like hit.

Tarball identity:

| Field         | Value                                                                                                                              |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| filename      | `warpgogol-language-tools-0.1.0.tgz`                                                                                               |
| packed size   | `40,832` bytes                                                                                                                     |
| unpacked size | `241,632` bytes                                                                                                                    |
| file count    | `43`                                                                                                                               |
| npm shasum    | `26e1424b84b67d2d6145c625063a787451860367`                                                                                         |
| npm integrity | `sha512-g2ZGPjLaSXbVlRo/wcET+wHHZn7T1XwmESMRq47J6I9vFI6zHvmYplKcxodir26q6oVIn6idVQ2ioBbel/8gDQ==`                                  |
| sha256        | `98bdcb76ce2a02968940713f89c06fd0e4dde407c1d76d9a3cee415ba124eae8`                                                                 |
| sha512 hex    | `8366463e32da4976d5951a3fc1c113fb01c7667ed3d57c26112311ab8ec9e88f6f148eb31ef998a6529cc68762af6eaaea85489fa89d550da2a016de97ff200d` |

## npm publication and registry verification

Publication command timeline:

```text
publish start:   2026-12-26T20:48:38Z
publish command: npm publish --access public --json
publish end:     2026-12-26T20:48:40Z
```

npm accepted the package asynchronously. Registry metadata records:

```text
created:              2026-12-26T20:48:39.864Z
0.1.0 version time:   2026-12-26T20:49:55.836Z
modified:             2026-12-26T20:49:56.031Z
```

The first packument polling attempts returned `404` while npm processed the new package; the exact version endpoint and tarball became visible first. The normal `npm view @warpgogol/language-tools@0.1.0` packument path was first observed passing at `2026-12-26T20:53:30Z` with matching name, version, integrity, shasum, and unpacked size. No second publish was attempted.

Direct registry tarball download verification at `2026-12-26T20:52:12Z` returned HTTP `200`, `40,832` bytes, byte-identical content to the locally packed tarball, and the same integrity:

```text
sha512-g2ZGPjLaSXbVlRo/wcET+wHHZn7T1XwmESMRq47J6I9vFI6zHvmYplKcxodir26q6oVIn6idVQ2ioBbel/8gDQ==
```

A clean temporary consumer install check passed:

```text
npm install @warpgogol/language-tools@0.1.0 --ignore-scripts   pass — 2 packages added, 0 vulnerabilities reported
import { LanguageToolsClient, canonicalJson, sha256Hex }       pass
```

npm emitted a cosmetic warning that it normalized `repository.url` to `git+https://github.com/syrokomskyi/language-tools.git` in registry metadata. This did not change the source commit or tarball content and is not a publication failure.

## Local verification artifacts

Ignored local publication logs and tarball copies are preserved under:

```text
artifacts/measurements/publication-post-integration-20261226T202511Z/
```

Important files include validation logs, the redacted secret-scan verdict, public git-ref verification, clean-export build output, npm pack/publish output, tarball inspection, registry metadata, registry-download digest verification, and the install/import smoke output. These are machine-local evidence artifacts, not package inputs.

Managed documentation-session validation/build output for this evidence lane is preserved byte-identically under `artifacts/session-archives/auto-session-261226-01-publication-evidence/` with `SHA256SUMS.txt` before session-worktree teardown.

## Result and remaining adoption boundary

`@warpgogol/language-tools@0.1.0` is publicly visible on npm, and exact source commit `047f9534614cdf91101f4751e9dd785d65d53807` is publicly visible on `develop` with annotated tag `v0.1.0`.

Still not performed or authorized by this publication lane:

- production Worker/Container/D1 refresh;
- migration `0002` application in production;
- production observability scoped-access implementation/rehearsal;
- Werkstatt adapter implementation or tenant onboarding;
- production shadow traffic;
- resolution of gated shadow-migration classes;
- semantic release-diffing implementation;
- final numeric production capacity/cost/abuse thresholds;
- authoritative consumer cutover;
- dp7 onboarding;
- legacy container/image mutation.
