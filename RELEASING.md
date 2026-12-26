# Release and publication doctrine

Status: operator-approved pre-publication doctrine for the current semver `0.x` line. The typed package is not published yet at the time this document is introduced.

## Source-of-truth branches

- `develop` is the authoritative product integration branch and the public source branch for the current `0.x` line.
- Product changes reach `develop` through managed product sessions and integration evidence. Do not commit release-carrying changes directly to a local checkout outside that flow.
- `main` currently contains only the historical product scaffold. It is not the source of truth for the current implementation and must not be used to infer what an npm artifact contains.
- Whether `main` becomes a release branch at or after `1.0` is a separate future decision. Do not infer such a policy from the presence of the historical branch.

## npm package traceability

The publishable package is `packages/language-tools`, published as `@warpgogol/language-tools`.

Every publication must satisfy all of the following:

1. `packages/language-tools/package.json` contains the exact version being published.
2. The working tree is clean and the exact integrated commit is on `develop`.
3. The exact source commit is visible in the public `origin/develop` branch before publication.
4. The exact publication commit is tagged as an annotated tag named `v<version>` and the tag is pushed to the public remote.
5. The package is built from that exact clean checkout; no evidence, provisioning artifact, `.env`, Access token, worker key, cache key, or machine-local file may enter the tarball.
6. The generated tarball is inspected before `npm publish`.
7. The published version, source commit, tag, tarball integrity, and publication time are recorded in product evidence.

The initial intended public version is `0.1.0`, matching the package version at the time this doctrine is introduced. A version already present in `package.json` is not, by itself, evidence that the version was published.

## Semver `0.x` expectations

Until `1.0`:

- minor releases may contain breaking contract or client behavior changes;
- patch releases are intended for backward-compatible fixes, but consumers should still inspect the release diff before upgrading;
- additive schemas or optional response fields do not by themselves guarantee wire compatibility for every consumer validation mode;
- consumers should pin deliberately and upgrade through their own test/shadow evidence rather than floating blindly;
- the public HTTP deployment revision, Cloudflare version metadata, npm package version, git commit, and git tag are related but distinct identifiers.

A published npm version must never be republished with different content. If a release is defective, publish a new version and record the defect; do not mutate the existing tag or rewrite public history.

## First-push safety rule

Before the first public push of the implementation history, scan the full git history and tracked tree for real secret material. If real secret material is found, stop. History rewriting is destructive and requires a separate explicit operator decision; it is not part of routine release authority.
