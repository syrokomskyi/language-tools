# Production D1 provisioning and first migration-dependent deployment — 2026-12-25

Status: **production product-infrastructure cutover evidence, not Werkstatt consumer cutover evidence.**

This document records the operator-approved production provisioning of Language Tools at `https://language.warpgogol.com`, the application of the checked-in versioned evaluation D1 migrations before the first migration-dependent Worker deployment, and the first controlled production smoke evaluation.

It does **not** record a Werkstatt or client-site authoritative cutover. Werkstatt remains untouched and the legacy local LanguageTool path remains the consumer-side authority until the separate shadow/conformance/cutover phases are approved.

## Authorization and mutation boundary

The operator explicitly approved production D1 provisioning/migration application and the first migration-dependent production deployment/cutover evidence for this lane.

The applied production scope was limited to:

- one production Cloudflare Access service token, `language-tools-consumer`;
- one reusable `non_identity` Access policy, `language-tools-service-auth`;
- one self-hosted Access application, `language-tools`, for `language.warpgogol.com`;
- the production D1 database `language-tools-evaluations`;
- the production R2 bucket `language-tools-artifacts`;
- the production Worker `language-tools`;
- the production container application `language-tools-languagetool`;
- the production Workflow `language-tools-evaluations`;
- the production custom hostname and its Cloudflare-managed DNS attachment.

Not performed:

- Werkstatt or client-site mutation;
- npm publication;
- git push;
- legacy local LanguageTool container shutdown or modification;
- production tenant onboarding or consumer traffic migration;
- deletion of development resources;
- any destructive D1 operation.

## Pre-deployment inventory

A read-only inventory immediately before mutation found no existing production Worker, D1 database, artifact bucket, Access application, policy, service token, or DNS record for the production hostname. The development resources were present separately.

The inventory also confirmed that the production deployment dry-run produced the expected production resource names and forced-empty non-production overrides:

```text
env.EVALUATION_DB (language-tools-evaluations)
env.EVALUATION_ARTIFACTS (language-tools-artifacts)
env.LANGUAGE_TOOLS_DEV_INPUT_ARTIFACT_RETENTION_MS ("")
env.LANGUAGE_TOOLS_DEV_RESULT_ARTIFACT_RETENTION_MS ("")
env.LANGUAGE_TOOLS_DEV_CACHE_ARTIFACT_RETENTION_MS ("")
env.LANGUAGE_TOOLS_DEV_FAILURE_INJECTION ("")
```

Local evidence artifacts are ignored, mode `0600`, and contain operational identifiers but no Access secret or encryption-key value.

## Provisioning implementation

The former development-only provisioning CLI was generalized into a shared implementation with explicit development and production entry points:

```text
pnpm provision:dev
pnpm provision:prod
```

The production entry point uses fixed production resource names, `cf deploy --mode production`, `LANGUAGE_TOOLS_PROD_D1_DATABASE_ID`, production Access resource names, and separate `prod-*` local credential/secret artifacts.

Two safety properties were added while implementing the lane:

1. Worker encryption secrets are generated only when both the target Worker and target artifact R2 bucket are absent. If encrypted-state resources already exist but the canonical local worker-secret artifact is missing or incomplete, provisioning fails closed instead of silently rotating keys and orphaning encrypted input/cache artifacts.
2. D1 preservation snapshots capture evaluation-table counts before and after migration application. Any preexisting-count change fails closed.

A negative test against the existing development environment confirmed the first property: with the development Worker and artifact bucket present but the fresh session's local dev secret artifact absent, `provision:dev --apply --no-deploy` refused to generate replacement secrets and made no deployment.

## D1 migration application

Provisioning was executed in two deliberate phases.

First, Access resources and the production D1 database were provisioned without deploying:

```text
pnpm provision:prod -- --apply --no-deploy
```

Result:

```text
serviceToken:   created
policy:         created
application:    created
workerSecrets:  generated-new-local-worker-secret-artifact
d1Database:     created
d1Migrations:   applied
deployment:     skipped --no-deploy
```

The production D1 database was newly created, so the pre-migration preservation snapshot had no evaluation tables and no migration bookkeeping:

```text
evaluations:                  absent
evaluation_input_artifacts:   absent
d1_migrations:                absent
```

The checked-in migration series was then applied:

```text
applied:   0001_initial_evaluation_schema.sql
remaining: []
schemaVerification: pass
```

The post-migration snapshot showed the expected fresh schema:

```text
evaluations:                  0
evaluation_input_artifacts:   0
d1_migrations:                1
migration row:                0001_initial_evaluation_schema.sql
```

The preservation verification was `pass`; there were no preexisting production rows to preserve.

An independent read-only D1 query after the later smoke evaluation confirmed the bookkeeping row, all five required indexes, and the expected post-smoke counts:

```text
migration row:              0001_initial_evaluation_schema.sql
evaluations:                1
evaluation_input_artifacts: 0
```

## Production deployment

The second provisioning phase reused the unchanged Access resources, worker-secret artifact, D1 database, and migration state, then deployed:

```text
pnpm provision:prod -- --apply
```

Idempotency result before deployment:

```text
serviceToken:   unchanged
policy:         unchanged
application:    unchanged
workerSecrets:  reused-existing-local-worker-secret-artifact
d1Database:     unchanged
d1Migrations:   already-current
```

The D1 recheck again captured zero evaluation rows before and after the idempotency check, with preservation verification `pass`.

Deployment result:

```text
Worker:             language-tools
version:            f4b053aa-724c-4188-b7c0-85f645bee9ba
deployment:         100% traffic
source:             cf_cli
compatibility date: 2026-12-22
custom domain:      language.warpgogol.com
cron:               17 3 * * *
Workflow:           language-tools-evaluations
container:          language-tools-languagetool
image digest:       sha256:7744f8b456c8df41ff524fb891a11a06710903ee79af298de3314f221f933019
```

The deployed version explicitly binds:

- `EVALUATION_DB` to the resolved production D1 database;
- `EVALUATION_ARTIFACTS` to `language-tools-artifacts`;
- production Access team domain and application AUD as deployment-time text inputs;
- `LANGUAGE_TOOLS_INPUT_KEK` and `LANGUAGE_TOOLS_CACHE_KEY` as secrets;
- empty non-production retention/failure-injection overrides.

Workers observability is enabled with persisted logs and traces and query-string redaction. The broader observability privacy/access/retention decision remains open and is not closed by this deployment.

## Edge verification

The initial provisioning readiness probe timed out after 90 seconds because the new production hostname was not yet resolvable through normal DNS. The Cloudflare DNS record existed and direct Cloudflare-edge verification succeeded immediately, so this was treated as the same custom-hostname propagation caveat previously observed in isolated dev, not as a deployment failure.

Direct-edge verification used the real production hostname and valid TLS while selecting the Cloudflare edge address explicitly:

```text
GET /            200
GET /v1/health   401 without service credentials
GET /v1/health   200 with the production service token
```

Authenticated health returned typed `language-tools/health@1`:

```text
status:             ok
productRevision:    f4b053aa-724c-4188-b7c0-85f645bee9ba
backend status:     ok
backend mode:       standby
capabilityRevision: languagetool-6.8+e807fcde.secoverlay-1.segment-atomic-1.cache-2
```

Authenticated capabilities returned typed `language-tools/capabilities@1` with the same capability revision. As in the contract, `uk`, `de`, and `ru` remain `supported`, not `verified`, and `uz` remains unsupported.

## Production smoke evaluation

A one-segment German inline evaluation was created through the production API using a dedicated smoke tenant namespace and unique idempotency key:

```text
evaluationId: eval_537fe5d0-3b7a-44b2-ba17-092c1d13f252
tenant:       language-tools-production-cutover-smoke
created:      2026-12-25T22:25:10.916Z
started:      2026-12-25T22:25:13.559Z
completed:    2026-12-25T22:25:31.626Z
status:       succeeded
```

The evaluation exercised the migration-guarded D1 store, Workflow execution, backend container analysis, encrypted cache write, and R2 evidence write:

```text
cache hits:            0
cache misses:          1
cache write failures:  0
invalid artifacts:     0
lookup failures:       0
cache artifact digest: sha256:520132534559dde9cf245911802677fab9b317603a86ef039cb81b73ea9e6683
```

The final evidence object exists in the production artifact bucket:

```text
key:      results/evaluations/eval_537fe5d0-3b7a-44b2-ba17-092c1d13f252.json
size:     2407 bytes
sha256:   2ec63c98a185b5494677bc382977e26c45124a667a4e45805a5bc64a7aa1c9ac
schema:   language-tools/evaluation-evidence@1
```

The object SHA-256 was independently verified after retrieval and matches `evidenceRef`.

The mechanical verdict was intentionally `fail-closed`:

```text
newFindings:            1
coverageViolations:     1
staleBaselineEntries:   0
suppressedFindings:     0
```

This is the correct contract behavior for the smoke policy: `de` was marked `require-verified`, but the capability contract currently reports `supported`, not `verified`. The smoke therefore proves the migration-dependent execution path without claiming conformance evidence.

## Container scale-to-zero

The production smoke started one container instance with the configured production shape:

```text
vCPU:    4
memory:  6144 MiB
disk:    12000 MB
```

After the smoke completed, no further application requests were made. The instance transitioned to `stopped`:

```text
started:  2026-12-25T22:25:16.719Z
stopped:  2026-12-25T22:32:52.750Z
elapsed:  456.031s from instance start
elapsed:  441.124s from evaluation completion
```

This is one production smoke observation, not percentile or steady-state cost evidence.

## Evidence artifacts

All artifacts below are ignored local evidence with mode `0600`. They contain command output, resource facts, counts, timestamps, and evaluation ids, but no Access secret or encryption-key value.

| Artifact                                                                         | SHA-256                                                            |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `artifacts/measurements/production-cutover-preinventory-20261225t1412z.json`     | `363571be983c6dce30344105d9cb3f133c493ac9e75fb737a8b19d8380a987f7` |
| `artifacts/measurements/production-cutover-provision-plan-20261225t1412z.json`   | `582be773b5a3f0ab70ffd37e8dc4c3eaf4262db65311f68f2daebaa05cc7afb5` |
| `artifacts/measurements/production-cutover-deploy-dry-run-20261225t1412z.log`    | `51970dfdbd24fae036f6b731b897733da16193673d4f165b652912472340740f` |
| `artifacts/measurements/production-cutover-provision-initial-20261225t1412z.log` | `f458cd8a4890fd0de6355a72d975b503e2888fb41b87a385defef4cf0994ac2c` |
| `artifacts/measurements/production-cutover-deploy-20261225t2220z.log`            | `625dce6c003a58f5593c79933be7ec9455610c1ed74aa196c773cc85f97dcb21` |
| `artifacts/measurements/production-cutover-smoke-request-20261225t2224z.json`    | `dd106b85a45ac580d665bf97403b3417d918f30645682d54fa45ee567b1223eb` |
| `artifacts/measurements/production-cutover-smoke-created-20261225t2224z.json`    | `8db05d71c7eaae2e606f6c8c136dd62f85e0e720885f2fe7a5c45ea98f7c54ad` |
| `artifacts/measurements/production-cutover-smoke-final-20261225t2224z.json`      | `fe9d0a03c4fcc3608beee4d6452d21c1e72e4d251d66b89bdd740c614f376190` |
| `artifacts/measurements/production-cutover-postinventory-20261225t2227z.json`    | `af12854093e8a0fe5f4cf43f646fd623dbb34e354715b6c1786bf1907dded09a` |

Sensitive local artifacts:

```text
artifacts/provisioning/prod-service-token.env   mode 0600
artifacts/provisioning/prod-worker-secrets.env  mode 0600
artifacts/provisioning/prod-access-state.json   non-secret operational state
```

## Validation

Validation in the session worktree after implementation:

```text
pnpm format:check   pass
pnpm build:check    pass
pnpm test           pass — 15 files / 104 tests
pnpm cf:build       pass
pnpm deploy:dry-run pass
pnpm provision:dev  pass in dry-run planning mode
pnpm provision:prod pass in dry-run planning mode
```

## Operational note

The first generated production credential/secret artifacts had a missing leading `#` on their comment line because the environment-specific comment text replaced the original comment marker. This was found during smoke verification, fixed in the shared provisioning implementation, and corrected in the local artifacts. No secret value was changed and no additional Cloudflare mutation was required.

## Remaining limits

- This proves production infrastructure, migration ordering, Access enforcement, typed health/capabilities, and one controlled smoke evaluation.
- It does not prove production percentiles, burst behavior, tenant metering, circuit breakers, production cost envelopes, or cross-corpus behavior.
- It does not close public/private conformance, shadow reconciliation, Werkstatt adapter work, cache-orphan lifecycle doctrine, or observability privacy/access/retention decisions.
- Werkstatt remains on its existing authoritative path. Consumer cutover remains a separate operator decision.
