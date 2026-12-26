# Production controls baseline evidence — 2026-12-25

Status: **isolated-dev control-baseline evidence; not an operator-approved production capacity decision.**

This document records the first enforced rolling tenant evaluation-frequency controls and backend circuit breaker, plus isolated-dev proof that both controls produce typed rejection/recovery behavior.

Superseding note added on 2026-12-26: result/evidence byte limits, backend burst/sustained cadence machinery, machine-readable production-control disclosure, and the remaining local/unit/dry-run readiness closure are now recorded in `production-readiness-closure-2026-12-26.md`. The numeric baseline remains non-final exactly as stated here.

## Boundary

- Environment mutated remotely: isolated development only at `dev.language.warpgogol.com`.
- Production was not deployed or mutated in this lane.
- Werkstatt, client sites, npm publication, git push, and the legacy local LanguageTool container were not mutated.
- The circuit proof temporarily activated the governed non-production-only `ltfi-v1` failure-injection control; it was restored to empty immediately after the proof.
- Evidence artifacts under `artifacts/measurements/` are ignored local evidence with mode `0600`; they contain status codes, counters, evaluation ids, and deployment facts, but no Access secret, encryption-key value, checked text, or self-expiring failure marker.

## Control baseline

New versioned contract constants:

```text
PRODUCTION_CONTROL_LIMITS
  maxEvaluationsPerTenantPerHour: 4
  maxEvaluationsPerTenantPerDay: 12
  backendCircuitFailureThreshold: 3
  backendCircuitCooldownMs:       60_000
```

These are deliberately conservative controls derived from the existing serialized admission baseline and representative corpus measurements. They are **not** final production capacity, cost-budget, or abuse-policy thresholds. Production threshold selection still requires an explicit operator decision and versioned contract update.

## Tenant frequency metering

Evaluation admission now checks, atomically with insertion:

- existing per-tenant/global inflight caps;
- rolling per-tenant evaluation count over the last hour;
- rolling per-tenant evaluation count over the last day.

The rolling counts use existing `evaluations` metadata only. They do not store plaintext, tenant namespace beyond the existing metadata, or request content. Rejection precedence is:

1. tenant inflight cap;
2. global inflight cap;
3. tenant rolling-day cap;
4. tenant rolling-hour cap.

A rejection is typed retryable `429 rate_limited` with:

```text
scope
limit
max
inflightStatuses
tenantInflight
globalInflight
tenantEvaluationsLastHour
tenantEvaluationsLastDay
```

Unit coverage proves atomic tenant/global inflight behavior and rolling hour/day caps, including window expiry and the day-over-hour precedence when both windows are saturated.

## Backend circuit breaker

The backend Durable Object now tracks consecutive backend failures. After three consecutive failures it opens for 60 seconds. While open, backend calls fail fast as typed retryable `429 circuit_open` with the failure threshold and cooldown. A successful backend call resets the failure counter and closes the circuit.

The circuit state is in the backend Durable Object instance. It is not a durable cross-instance ledger; a Durable Object restart resets the counter. This is a protective baseline, not a complete distributed circuit-breaker design.

Unit coverage proves that an open circuit is surfaced as typed `429 circuit_open` without retrying saturation.

## Isolated-dev proof

The controls build was deployed to isolated dev:

```text
deployment version: 931c02cc-2b06-439a-9a02-d86a4a486111
failure injection:  ltfi-v1 (temporary)
cron:               17 3 * * *
```

### Tenant frequency proof

A dedicated probe tenant created four minimal unsupported-language evaluations. Each was waited to terminal `succeeded`, so no evaluation remained inflight. The fifth create was rejected:

```text
accepted:        4/4
terminal status: succeeded
rejection:       429 rate_limited
scope:           tenant-hour
limit:           maxEvaluationsPerTenantPerHour
max:             4
tenantInflight:  0
globalInflight:  0
lastHour:        4
lastDay:         4
```

### Circuit proof

Three controlled backend-unavailable checks returned typed `503 backend_unavailable`. The fourth check returned typed `429 circuit_open`:

```text
failures:        3/3 backend_unavailable
circuit rejection: 429 circuit_open
limit:           backendCircuitFailureThreshold
max:             3
cooldownMs:      60_000
```

After the cooldown, a normal check succeeded with coverage `covered`, proving the circuit closed and the failure counter reset.

## Restoration

After the proof, isolated dev was restored to normal configuration:

```text
LANGUAGE_TOOLS_DEV_FAILURE_INJECTION: ""
cron:                                 17 3 * * *
retention/orphan overrides:           empty
deployment version:                   e0b2c979-f821-44de-81ee-7566f0cdd369
authenticated health:                 200
backend mode:                         warm
```

## Evidence artifacts

| Artifact                                                                       | SHA-256                                                            |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `artifacts/measurements/production-controls-probe-20261226t0100z.json`         | `c66a000f797773cbb400f359e6756ea16884bbc2dba55a2b38d90555291d0500` |
| `artifacts/measurements/production-controls-circuit-deploy-20261226t0059z.log` | `001f24884b24ea1b5c362c5573258192cac883e36d059b0b1186e10929fab72e` |
| `artifacts/measurements/production-controls-restore-20261226t0105z.log`        | `fcf5cd90697342b4755a9b745e67ebbb1f62968ec9511856cd8e4f5c2fa622b6` |

## Validation

Validation in the session worktree after implementation:

```text
pnpm format:check   pass
pnpm build:check    pass
pnpm test           pass — 17 files / 118 tests
pnpm cf:build       pass
pnpm deploy:dry-run pass
pnpm provision:dev  pass in dry-run planning mode
```

## Remaining limits

- The numeric limits are a conservative baseline, not operator-approved production thresholds.
- Tenant metering is derived from evaluation metadata; it does not yet meter interactive `/v1/check` usage or cost.
- The circuit breaker is per backend Durable Object instance and resets on restart; it is not a distributed durable breaker.
- Cost-budget enforcement, result/evidence byte limits, and production abuse policy remain open.
- Production threshold selection remains a separate operator decision.
