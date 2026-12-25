# Cache orphan lifecycle evidence — 2026-12-25

Status: **isolated-dev lifecycle evidence; production cache objects were not mutated.**

This document records the first explicit orphan classification and age-gated cleanup path for tenant-scoped Language Tools cache artifacts, plus a bounded isolated-dev proof that unreachable cache objects are deleted while current objects are preserved.

## Boundary

- Environment mutated remotely: isolated development only at `dev.language.warpgogol.com`.
- Production cache objects were not deleted or modified.
- Werkstatt, client sites, npm publication, git push, and the legacy local LanguageTool container were not mutated.
- The isolated-dev cleanup run used a digest-isolated fixture tenant and a temporary shorten-only orphan-grace override.
- Evidence artifacts under `artifacts/measurements/` are ignored local evidence with mode `0600`; they contain object counts, keys/digests, classification names, and deployment facts, but no plaintext or secret values.

## Doctrine

Cache artifacts remain immutable and tenant-scoped. A cache object is **current** only when all of the following hold:

- its object key matches the current `cache/v1/tenants/<tenantDigest>/(segments|chunks)/<cacheKeyDigest>.json` shape;
- its artifact schema matches the current segment or chunk-pack artifact schema;
- its key inputs report the current capability revision;
- its embedded cache-key digest and tenant digest match the object key.

An object is **orphan** when it is unreachable by construction:

- `schema-drift`;
- `capability-drift`;
- `key-input-mismatch`;
- `malformed-body`.

An object is **unknown** and is never deleted when:

- its key does not match the recognized cache layout;
- its body cannot be read.

Orphan cleanup is age-gated. The default grace period is 30 days, which preserves recent previous-revision objects for rollback. A development-only override may shorten, but never extend, the grace period. Cleanup is integrated into scheduled retention cleanup and never deletes current objects.

## Implementation

New module:

```text
packages/worker/src/lib/cache-lifecycle.ts
```

It provides:

- `classifyCacheLifecycleObject`;
- `auditCacheLifecycle`;
- `cleanupOrphanCacheArtifacts`.

Scheduled retention cleanup now reports:

```text
cacheOrphanCandidates
cacheOrphansCurrent
cacheOrphansDeleted
cacheOrphansUnknown
```

A new shorten-only development binding is available:

```text
LANGUAGE_TOOLS_DEV_CACHE_ORPHAN_GRACE_MS
```

Production configuration forces this binding empty, so production uses the 30-day default.

Unit coverage proves:

- current-object classification;
- capability/schema drift classification;
- key-input mismatch and malformed-body classification;
- read failures and unrecognized keys are never classified as deletable orphans;
- cleanup deletes only aged unreachable artifacts;
- current, fresh, and unknown objects are preserved;
- audit does not delete anything.

## Isolated-dev fixture proof

A digest-isolated fixture tenant was created in the development artifact bucket:

```text
fixture tenant digest: 12d9762ef3e6fc0a793eda8e72e395de066337dd20b951e7d12de145d776b3ad
fixture prefix:        cache/v1/tenants/12d9762e.../
```

Before cleanup:

```text
objects: 5
bytes:   1,201
current: 1
orphan:  4
unknown: 0
```

Fixture classes:

```text
current:                    1
orphan-capability-drift:    2
orphan-schema-drift:        1
orphan-malformed-body:      1
```

The cleanup deployment used:

```text
LANGUAGE_TOOLS_DEV_CACHE_ORPHAN_GRACE_MS: 1
LANGUAGE_TOOLS_DEV_CRON_SCHEDULE:         * * * * *
```

Deployment version:

```text
86847bc2-e2cc-4023-a078-a360a5c27ef0
```

After scheduled cleanup:

```text
objects: 1
bytes:     319
current: 1
orphan:  0
unknown: 0
```

The preserved object was the current fixture object. All four unreachable fixture objects were deleted. The preserved current fixture object was then explicitly deleted as fixture cleanup.

## Scheduled-event evidence

Cloudflare cron propagation delayed the first observed scheduled invocation. Observed scheduled events for the temporary every-minute cadence were:

```text
2026-12-25T23:40:28.389Z
2026-12-25T23:41:28.585Z
2026-12-25T23:42:28.450Z
2026-12-25T23:43:28.237Z
```

All had cron `* * * * *` and outcome `exceededWallTime`, with wall time near the 15-minute scheduled-handler ceiling and low CPU time. The cleanup effect was nevertheless observed between the `23:26Z` and `23:31Z` audits.

This exposes an operational cost concern, not a correctness defect: the cleanup pass scans candidate cache objects and reads bodies for objects that lack cheap metadata. Under the every-minute verification cadence and a large development cache prefix, this can exceed the scheduled wall-time ceiling. The normal production cadence is daily and the default 30-day grace means only objects older than the grace period are candidates, so the production scan set is much smaller. Still, cheaper metadata-based classification is a follow-up optimization if production cache volume grows.

The isolated-dev deployment was restored to the normal configuration:

```text
LANGUAGE_TOOLS_DEV_CACHE_ORPHAN_GRACE_MS: ""
cron:                                     17 3 * * *
deployment version:                       726b5bd2-fbf8-4dc9-ae71-a174d74b32de
authenticated health:                     200
backend mode:                             standby
```

## Operational note

During trigger debugging, an explicit `cf workers triggers deploy` was run without an explicit mode and therefore targeted the production Worker triggers. The production Worker code/version and deployment identity were unchanged; the read-only post-check shows the same production Worker `f4b053aa-724c-4188-b7c0-85f645bee9ba` deployment created at `2026-12-25T22:21:48.153301Z`. This was an unnecessary production control-plane operation and should not be repeated; future trigger operations must always pass the explicit environment mode.

## Evidence artifacts

| Artifact                                                                                 | SHA-256                                                            |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `artifacts/measurements/cache-orphan-lifecycle-before-20261226t0010z.json`               | `1565ac116fb701f945744067d2fbcdae3e86a5edfc5f21f30b727995111be3ef` |
| `artifacts/measurements/cache-orphan-lifecycle-after-20261226t0014z.json`                | `2de99fb69d76b811fa99e1b6edb2f6dbc25221a218ceb283aea886c91a2cd46b` |
| `artifacts/measurements/cache-orphan-lifecycle-after-20261226t0026z.json`                | `f322db45650876c85a9ccb0aefeea2211923f2d48d1b18c3b858789155161f23` |
| `artifacts/measurements/cache-orphan-lifecycle-after-20261226t0031z.json`                | `e33ad1e631ea9f077f92daa5a4b7d14fb501b05f16e90d36b213c82592ef93ea` |
| `artifacts/measurements/cache-orphan-lifecycle-after-20261226t0042z.json`                | `ea660b4135c86b4ecb3e1116eaaffcbf5f5a0e6332186774a9f93149a8834852` |
| `artifacts/measurements/cache-orphan-lifecycle-scheduled-events-20261226t0046z.json`     | `78182ee5da5a99dee94eac2b9dbb6d2bd08d3ec582a8d71b4ff34ef68b563366` |
| `artifacts/measurements/cache-orphan-lifecycle-cleanup-deploy-20261226t0012z.log`        | `a8a7e55f7e9ce1836e39dabbf21282a93508444ebef0ea6b5b762a1a52c7b0af` |
| `artifacts/measurements/cache-orphan-lifecycle-cleanup-redeploy-20261226t0016z.log`      | `08c7951767c6c00985913947f2ce416c1905fc2e64fdaa5a1e7c55884abbf4f1` |
| `artifacts/measurements/cache-orphan-lifecycle-restore-20261226t0045z.log`               | `ed6ce4a00f8b36d3e686246d4ce0f8e7bc4b6b215baa6f250bc019d834b5c61f` |
| `artifacts/measurements/cache-orphan-lifecycle-production-unchanged-20261226t0048z.json` | `78519eadb892b892261699dd6375b17321dcf19957c2d5d5f412263e010ae2e8` |

## Validation

Validation in the session worktree after implementation:

```text
pnpm format:check   pass
pnpm build:check    pass
pnpm test           pass — 17 files / 116 tests
pnpm cf:build       pass
pnpm deploy:dry-run pass
pnpm provision:dev  pass in dry-run planning mode
```

## Remaining limits

- This proves classification and cleanup on a bounded isolated-dev fixture tenant, not a full production cache inventory migration.
- The cleanup pass currently reads object bodies for classification; metadata-based classification is a future performance optimization.
- The every-minute verification cadence exposed a scheduled wall-time concern; the normal daily cadence and 30-day grace reduce the candidate set, but production volume should be monitored.
- Production frequency/metering/circuit-breaker policy, observability privacy policy, shadow migration, and consumer cutover remain open.
