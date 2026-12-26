# Production-readiness closure evidence — 2026-12-26

Status: **local/unit/dry-run production-readiness closure evidence; not production refresh, production-traffic validation, npm publication, or consumer cutover.**

This document records the Language Tools readiness closure slice for byte/output limits, backend burst/cadence mechanics, typed production-control disclosure, operator documentation/runbooks, consumer service-token onboarding machinery, and explicit transitional observability configuration.

## Boundary

- No production Cloudflare resource was mutated.
- No isolated-development Cloudflare resource was mutated.
- Werkstatt, client sites, npm, git remotes, and the legacy local LanguageTool container/image were not mutated.
- Provisioning validation used dry-run planning mode only.
- Evidence artifacts under `artifacts/measurements/production-readiness-closure-20261226/` are ignored local mode-`0600` validation logs. They contain build/provisioning output and no Access secret, worker encryption key, checked plaintext, or consumer credential.

## Commits in this slice

Session branch base: `2af60cb8b1db53ea2d5f68017e78ce1de60c6ddd`.

```text
7f20af93283242187e1caaf671b92e7956bdd5fc feat: enforce production control byte and cadence limits
c24a6c6cfac47d44d8124128b8dbb3df2e5499d7 feat: preserve distinct consumer tokens during provisioning
889d09d84cc0a84475bf29d02e0223939c01fc8e chore: make observability sampling posture explicit
88853278bd422d701aa30c4c27b18f91c05708cf fix: require explicit consumer token authorization
249e5b69b0b498ea589d12b3aa0d0dc2fb33a0a0 docs: close production readiness operator documentation
```

## Production-control machinery now implemented

Versioned constants are disclosed through `/v1/capabilities` under `productionControls` with revision `production-control-policy-1`:

```text
backend maxConcurrentRequests:              4
backend burstRequests:                      4
backend sustainedRequestsPerSecond:         4
backend circuitFailureThreshold:            3 consecutive failures
backend circuitCooldownMs:                  60_000
maxCheckResponseBytes:                      1 MiB
maxEvaluationEvidenceBytes:                 8 MiB
maxEvaluationResultBytes:                   9 MiB
```

Asynchronous evaluation admission retains the existing baseline: tenant inflight `2`, global inflight `4`, rolling tenant frequency `4/hour` and `12/day`. Interactive `/v1/check` frequency/cost cap enforcement remains explicitly `not-configured`; metering remains measurement-only.

The new machinery is deliberately conservative and anti-resource-exhaustion oriented. It is **not** final operator-approved production capacity, cost, or abuse policy.

## Byte-limit behavior

`packages/worker/src/lib/output-bytes.ts` counts UTF-8 serialized JSON bytes and fails closed with non-retryable typed `413 payload_too_large` metadata:

```text
limit
max
actual
policyRevision
```

Enforcement points:

- shaped synchronous `/v1/check` responses;
- assembled evaluation evidence before artifact persistence;
- evaluation result responses read from stored evidence.

Unit coverage proves exact UTF-8 byte counting, typed metadata, oversized sync-response failure, and oversized evaluation-evidence failure. Evaluation result responses use the same enforcement helper and 9 MiB cap; no separate remote production proof exists in this slice.

## Backend cadence and typed `429` behavior

`packages/worker/src/lib/backend-cadence.ts` implements a per-backend-Durable-Object token bucket:

- starts with the configured burst allowance;
- refills at the sustained rate;
- clamps at the burst allowance;
- returns the minimum retry delay when saturated;
- exposes only token/count facts through backend status.

The backend checks cadence after concurrency admission and before container startup/request execution. Cadence state is in-memory per Durable Object instance and resets on restart, exactly like the existing circuit state; it is not a distributed durable abuse ledger.

Interactive checks surface cadence exhaustion as fail-fast typed retryable `429 rate_limited`. Evaluation backend calls use the existing bounded saturation retry lane and sleep for at least the normal exponential backoff and the cadence `retryAfterMs`; exhausted retries produce typed retryable `429 rate_limited` with policy metadata. Unit coverage proves burst admission, sustained refill, saturation retry delay, status disclosure, and typed `429` metadata.

Circuit-open responses carry `429 circuit_open`, not `429 rate_limited`, preserving the existing distinct failure class.

## Capabilities disclosure

`/v1/capabilities` now exposes machine-readable production-control truth for:

- asynchronous-evaluation admission enforcement;
- interactive metering/enforcement posture;
- backend concurrency, burst, sustained cadence, and circuit settings;
- result/evidence byte caps;
- the production-control policy revision.

This is disclosure of the conservative baseline. It is not evidence that production numeric policy has been selected.

## Consumer service-token onboarding machinery

The provisioning implementation now understands distinct consumer runtime tokens without weakening exact-policy control:

- first authorization requires an explicit `--consumer-token-id <uuid>` input;
- an explicitly authorized token must exist, be enabled, use the environment consumer naming prefix, and carry exact `product`/`environment`/`consumer` tags;
- compliant consumer tokens already present in the Service Auth policy are preserved during later reconciliation;
- tagging a token alone never authorizes it;
- policy include-rule order is normalized semantically for drift comparison;
- state output records privacy-safe consumer-token facts, never client secrets.

The intended first production consumer token convention is documented as `language-tools-prod-werkstatt` with tags `product=language-tools`, `environment=production`, and `consumer=werkstatt`. This machinery was validated only in dry-run planning mode; no Access object was created or changed in this slice.

## Observability configuration machinery

The Worker configuration now explicitly states the existing transitional observability posture instead of relying on defaults:

```text
observability enabled:             true
headSamplingRate:                  1
redactQueryString:                 true
logs enabled/persist/invocation:   true
traces enabled/persist:            true
```

This is behavior-preserving configuration clarity and the machinery needed for an explicit posture review. It is **not** the final production observability decision. Persisted client/network/geolocation/TLS/user-agent/identifier/trace metadata and documented detailed span-attribute visibility remain operator-decision inputs.

## Documentation/runbooks closed in this slice

- Root `README.md` now distinguishes current implementation, older-build production infrastructure, missing current-source production refresh, and undecided operator posture without claiming production readiness falsely.
- `packages/language-tools/README.md` uses a production/environment-neutral example and documents semver `0.x` upgrade expectations plus production-control/error metadata.
- `RELEASING.md` defines `develop` as the current `0.x` source-of-truth branch, the historical-scaffold status of `main`, exact commit/tag/tarball traceability, semver `0.x` rules, and the first-push full-history secret-scan stop condition.
- `docs/runbooks/production-rollback.md` is a mechanical rollback skeleton with owner/triggers explicitly left for the guided operator decision.
- `docs/runbooks/tenant-onboarding.md` defines per-site tenant namespaces, the first `warpgogol.com` tenant, distinct consumer-token handling, and onboarding verification.
- `docs/runbooks/service-token-rotation.md` defines bounded-overlap bootstrap/consumer token rotation, verification-before-revocation, compromise posture, and secret prohibitions.
- `docs/runbooks/production-operations.md` defines production-control interpretation, byte-limit behavior, cache-orphan monitoring doctrine, failure-evidence boundaries, and the transitional observability posture.
- `NEXT_STEPS.md` now points to publication, Werkstatt shadow, production refresh, operator decisions, semantic release diffing, and final numeric policy instead of stale completed work.

## Semantic release-diffing resolution

The old “semantic release diffing missing” documentation line was investigated rather than merely repeated. Conclusion: it remains a real missing implementation lane.

Facts:

- migration evidence contracts `language-tools/shadow-reconciliation-report@1` and `language-tools/migration-exception-ledger@1` exist and are useful operator-review inputs;
- the reference shadow probe is intentionally fail-closed over `warpgogol-r000083` with 37 unexplained diffs, 268 expected semantic diffs requiring acceptance, 259 coverage deltas, and 620 proposed migration exceptions;
- runtime evaluation evidence still writes `semanticDiff.status: "not-requested"`.

Therefore the stale-documentation gap is closed by correcting and bounding the documentation, not by claiming implementation. Semantic release diffing remains explicit future work.

## Failure-mode and cache-orphan bounds

No new broad retention claim was made. Existing evidence still proves only the tested classes:

- transient backend saturation followed by retry success;
- persistent backend unavailability exhausting retry and becoming typed terminal failure;
- controlled expired artifact/metadata deletion efficacy;
- controlled cache-orphan lifecycle classification/deletion in isolated-dev fixtures.

R2, D1, Workflow, platform, container, network, encryption, and partial-write failure modes are not exhaustively proven. Production operation must monitor scheduled cleanup counters, cache-prefix growth, wall time, and unknown orphan counts. Unknown or unreadable cache objects remain never-automatically-deleted.

## Validation

Executed in the session worktree at 2026-12-26T18:33:41Z through 2026-12-26T18:33:57Z after the implementation/runbook commits in this slice and before this evidence record was written:

```text
pnpm install --frozen-lockfile   pass
pnpm format:check                pass
pnpm types                       pass
pnpm build:check                 pass
pnpm test                        pass — 23 files / 156 tests
pnpm cf:build                    pass
pnpm deploy:dry-run              pass
pnpm provision:dev               pass in dry-run planning mode
pnpm provision:prod              pass in dry-run planning mode
```

`pnpm types` is documented because a clean checkout otherwise lacks generated `.cloudflare` Worker/binding types required by `build:check`.

Validation artifact digests:

Paths in the table are the original session-relative validation paths. After Forge session teardown, byte-identical preserved copies live under `artifacts/session-archives/auto-session-261226-01-production-readiness/` in the primary checkout (for example, `artifacts/measurements/x` is preserved as `artifacts/session-archives/auto-session-261226-01-production-readiness/artifacts/measurements/x`). The hashes apply to those preserved file bytes.

| Artifact                                                                                                        | SHA-256                                                            |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `artifacts/measurements/production-readiness-closure-20261226/summary.log`                                      | `d35dad2d52ad2d50cf996a04bb49a898f7c7824190c3c62cff2e2bc6a86c6c4d` |
| `artifacts/measurements/production-readiness-closure-20261226/lt-validation-pnpm_install___frozen_lockfile.log` | `c852d47cc1f83293fe151b7cb5e78681fae646cfbc0b79e6e66bec902033d629` |
| `artifacts/measurements/production-readiness-closure-20261226/lt-validation-pnpm_format_check.log`              | `1d66faad74f5e8709353f7288592866bd3a9095da1174a916e7aa632949971e2` |
| `artifacts/measurements/production-readiness-closure-20261226/lt-validation-pnpm_types.log`                     | `84396f9f4e762b739b639ef239f3cd6387904459199c2c84136faa7f6a35efcd` |
| `artifacts/measurements/production-readiness-closure-20261226/lt-validation-pnpm_build_check.log`               | `5c83b89b3eabafb6a428922f0aa012fcff5c988fdf99ed35a10329b54a6c541a` |
| `artifacts/measurements/production-readiness-closure-20261226/lt-validation-pnpm_test.log`                      | `486d05053d0a61dd571a0fb31e818d8a3b08b08dd3e76a6eb4ed9484a049e6d4` |
| `artifacts/measurements/production-readiness-closure-20261226/lt-validation-pnpm_cf_build.log`                  | `6c8ca9e7af9744b87c3ee9e6561996ac8d7f07d3c7b1ad1a51897138a49ea872` |
| `artifacts/measurements/production-readiness-closure-20261226/lt-validation-pnpm_deploy_dry_run.log`            | `1f5ba1f7a05565c53abbcb9290d163e1dd463f68ee36145381c9bc5c670853ad` |
| `artifacts/measurements/production-readiness-closure-20261226/lt-validation-pnpm_provision_dev.log`             | `4b3e58a3f80a82243ef6c15125e0d63266ffd1311f3aeed994b12243d4604804` |
| `artifacts/measurements/production-readiness-closure-20261226/lt-validation-pnpm_provision_prod.log`            | `216ef3789a7f9a7c56f9e08a7387c07382634f46cf117bba233fe3b6c49c12a4` |

## Remaining limits

- This is local/unit/dry-run evidence only; no production deployment or isolated-dev remote smoke was performed in this slice.
- Byte-limit behavior is proven by unit/integration-style local tests, not by production traffic.
- Backend cadence/circuit controls are per-Durable-Object in-memory protective controls, not distributed durable abuse enforcement.
- Interactive numeric frequency/cost enforcement is still `not-configured` by design.
- Final production numeric capacity/cost/abuse thresholds remain undecided.
- Final production observability, rollback, fail-closed metering availability, and shadow-diff dispositions remain operator decision points.
- Semantic release diffing remains unimplemented.
- Production migration `0002` and current-source production Worker refresh remain future authorized-phase work.
