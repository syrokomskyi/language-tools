# Evaluation D1 migration evidence — 2026-12-25

This document records the explicit D1 migration decision for Warpgogol Language Tools and the local/isolated-dev proof of that decision. It replaces the former implicit runtime schema bootstrap with versioned, provisioning-owned migrations. It is evidence for the migration mechanism, not production approval.

## Boundary

- Environment mutated remotely: isolated development only at `dev.language.warpgogol.com`.
- Production `language.warpgogol.com` was not provisioned, migrated, or deployed.
- Werkstatt, client sites, DNS, npm publication, git remotes, and the legacy local LanguageTool container were not mutated.
- Proof artifacts under `artifacts/measurements/` are ignored local evidence and are mode `0600`; they are not committed. They contain command output, resource ids, migration names, counts, timestamps, and evaluation ids, but no Access secret or encryption-key value.
- The existing isolated-dev rows were deliberately preserved. The proof therefore used an adoptive baseline migration rather than a destructive rebuild.

## Decision

The evaluation D1 schema is now owned by checked-in versioned migrations:

```text
packages/worker/migrations/0001_initial_evaluation_schema.sql
```

Cloudflare's default migration bookkeeping table is used:

```text
d1_migrations
```

The runtime-required migration list is currently:

```text
0001_initial_evaluation_schema.sql
```

The decision is:

1. Runtime code must not create evaluation tables or indexes implicitly.
2. Evaluation-store access fails closed unless every required migration filename is present in `d1_migrations`.
3. `0001_initial_evaluation_schema.sql` is an adoptive baseline. Its `IF NOT EXISTS` table/index statements match the schema previously created by the runtime bootstrap, so applying it to the existing isolated-dev database records bookkeeping without rewriting or deleting existing rows.
4. Future schema changes must be new numbered migration files. An applied migration must not be edited retroactively.
5. Local development applies migrations before starting `cf dev`.
6. Isolated-dev provisioning applies pending remote migrations before deployment and deploys the Worker with an explicit D1 database id.
7. Production cutover must apply the same checked-in migration series to the production database before deploying a Worker build that requires it. Production provisioning/cutover remains outside this evidence boundary.

## Implementation evidence

`packages/worker/src/lib/evaluation-store.ts` no longer contains the former `CREATE TABLE IF NOT EXISTS` runtime bootstrap. `ensureEvaluationSchema` now memoizes a migration assertion per D1 binding object and fails closed when:

- the `d1_migrations` bookkeeping table is absent or unreadable; or
- a required migration filename is absent from that table.

The failure is deliberately generic operational evidence (`Evaluation D1 database is not migrated...` or `missing required migration(s)...`) and does not mutate schema.

Unit coverage now proves that:

- every checked-in `.sql` migration file is declared in `REQUIRED_EVALUATION_MIGRATIONS`;
- missing bookkeeping fails closed;
- bookkeeping without the required baseline row fails closed;
- the real baseline SQL file creates the expected schema in an in-memory SQLite database and permits evaluation-store access;
- admission and retention tests run against migration-aware fixtures rather than relying on implicit schema creation.

## Validation

Validation in the session worktree after implementation:

```text
pnpm format:check   pass
pnpm build:check    pass
pnpm test           pass — 14 files / 91 tests
pnpm cf:build       pass
pnpm deploy:dry-run pass
pnpm provision:dev  pass in dry-run planning mode
```

Production deploy dry-run still only validates the production deployment shape. It showed production resource names and forced-empty non-production overrides:

```text
env.EVALUATION_DB (language-tools-evaluations)
env.EVALUATION_ARTIFACTS (language-tools-artifacts)
env.LANGUAGE_TOOLS_DEV_INPUT_ARTIFACT_RETENTION_MS ("")
env.LANGUAGE_TOOLS_DEV_RESULT_ARTIFACT_RETENTION_MS ("")
env.LANGUAGE_TOOLS_DEV_CACHE_ARTIFACT_RETENTION_MS ("")
env.LANGUAGE_TOOLS_DEV_FAILURE_INJECTION ("")
--dry-run: exiting now.
```

Artifact:

```text
artifacts/measurements/d1-migrations-production-deploy-dry-run-20261225.txt
sha256: c36ca5b5aeff7270aacdcc8b042621cc25d5fd31cf4a72b77365cdf66c2cf8a0
mode: 0600
```

## Local proof

`pnpm dev` now applies migrations before starting the development server. The default local database id is deterministic:

```text
7ca1d1db-0000-4000-8000-000000000001
```

The local migration command applied:

```text
0001_initial_evaluation_schema.sql — ✅
```

The running local dev server's Local Explorer exposed the evaluation binding as exactly that UUID:

```json
{
  "name": "EVALUATION_DB",
  "uuid": "7ca1d1db-0000-4000-8000-000000000001",
  "version": "production"
}
```

This resolves the earlier local-state trap: applying migrations to an arbitrary UUID creates an unrelated backing file, while the configured explicit UUID is the object actually bound into `cf dev`.

The local backing database contained:

```text
d1_migrations row:
  id:         1
  name:       0001_initial_evaluation_schema.sql
  applied_at: 2026-12-25 08:06:45
```

A one-segment inline evaluation then used the migrated store successfully:

```text
evaluationId: eval_d8244281-8d1a-4791-9950-71a1a2d33430
createdAt:    2026-12-25T08:07:25.095Z
completedAt:  2026-12-25T08:07:37.196Z
status:       succeeded
```

Artifact:

```text
artifacts/measurements/d1-migrations-local-dev-20261225T0806Z.log
sha256: 4e9b0e73c8eb1921b81ba35bd3cb06d72976872a9cb009bd1d4f0846a08c3403
mode: 0600
```

## Isolated-dev proof

The pre-existing remote dev database was:

```text
name: language-tools-dev-evaluations
uuid: 3bc2a380-1801-45b2-9281-5fdacb8e0f59
```

Immediately before migration it contained real evaluation metadata but no migration bookkeeping:

```text
evaluations:      31
input_artifacts:   4
migration_tables:  0
```

Artifact:

```text
artifacts/measurements/d1-migrations-remote-pre-20261225T0808Z.json
sha256: c04b3efd982d1b0959d6908a7e0c49a427266049e9c76294ca38ca1825fe886b
mode: 0600
```

`pnpm provision:dev -- --apply` resolved the existing database, applied the pending baseline migration before deployment, and then deployed the Worker with that explicit database id:

```text
d1Database: unchanged
d1Migrations: applied
applied: 0001_initial_evaluation_schema.sql
remaining: []
initial deployment version: 55d70351-2847-4cb9-8425-18f01bfb195b
```

Post-migration read-only queries before any new smoke evaluation showed exact row preservation plus the new bookkeeping row:

```text
evaluations:      31
input_artifacts:   4
migration_tables:  1
migration row:     0001_initial_evaluation_schema.sql
applied_at:        2026-12-25 08:09:28
```

Artifacts:

```text
artifacts/measurements/d1-migrations-provision-initial-20261225T0809Z.log
sha256: 963080121f610f4c108a0d2005faf54351f45598cde0e1586d58c3bd3a1e8e03
mode: 0600

artifacts/measurements/d1-migrations-remote-post-20261225T0810Z.json
sha256: be172fce57bf66a8392607896691a06606f71e00eeccb02bcae5fe195cbda2ce
mode: 0600
```

A final `--apply --no-deploy` provisioning verification deliberately skipped Worker redeployment but still re-checked the migrated database. It verified the exact baseline column order for both evaluation tables through `PRAGMA table_info` and the presence of all five required indexes in `sqlite_master`:

```text
d1Migrations.status: already-current
schemaVerification: pass
deployment: skipped --no-deploy
```

Artifact:

```text
artifacts/measurements/d1-migrations-schema-verification-20261225T0816Z.log
sha256: beeb8dbfb37163f76a41d05de7c381e348588ba142c94fd66abff5a6e357319a
mode: 0600
```

### Encryption-key restoration iteration

The first session-worktree apply exposed an operational provisioning trap: fresh Forge session worktrees do not inherit ignored provisioning artifacts, so the absence of `artifacts/provisioning/dev-worker-secrets.env` caused the script to generate new isolated-dev encryption secrets. That was not an intended encryption-key rotation for this lane.

No evaluation write and no scheduled retention run occurred while those secrets were active. The pre-existing worker-secret and Access-token artifacts were copied from the primary checkout without printing their values, provisioning was rerun, and the final deployment reused the prior artifact:

```text
workerSecrets: reused-existing-local-worker-secret-artifact
d1Migrations: already-current
deployment version: c4b91f97-9015-4086-a007-243ab074f97c
verification: pass
authenticated /v1/health: 200
```

Thus the final isolated-dev deployment restored the pre-existing encryption namespace. This is recorded as operational debt: session bootstrap or provisioning should make pre-existing ignored secret artifacts explicit, or fail closed before silently rotating encryption keys. It does not weaken the D1 row-preservation proof because the migration itself is independent of data encryption keys and the post-migration counts were checked before the smoke write.

Artifact:

```text
artifacts/measurements/d1-migrations-provision-restored-20261225T0810Z.log
sha256: 324dcf07c05b78f783c4463f5e90fd0692b442363b513afbdcd95a1fe7614cad
mode: 0600
```

### Remote smoke after final deployment

A one-segment inline evaluation was then created against the final isolated-dev deployment. It was admitted through the migration-guarded store and completed successfully:

```text
evaluationId: eval_b7527808-63fa-4f0c-9e69-763fbbc520aa
createdAt:    2026-12-25T08:11:08.525Z
completedAt:  2026-12-25T08:11:27.958Z
status:       succeeded
```

Read-only D1 verification after the smoke showed:

```text
evaluations:      32  (31 preserved rows + 1 controlled smoke row)
input_artifacts:   4  (unchanged; inline smoke input was ephemeral)
```

Artifacts:

```text
artifacts/measurements/d1-migrations-remote-smoke-20261225T0811Z.log
sha256: dacd8be03490ee1239d5e33c67c9879005fc6cc6e9850f18de66e35d6345d68c
mode: 0600

artifacts/measurements/d1-migrations-remote-after-smoke-20261225T0811Z.json
sha256: 8fb2da2cdc24d82c090463e5b44e24c36b4cc29559944bfeff6388b563a91e07
mode: 0600
```

A compact machine-readable summary of the proof facts is:

```text
artifacts/measurements/d1-migrations-summary-20261225T0812Z.json
sha256: 2953741961bb55fcb7a9acb38927dc6f410d53edde4c02e73a2858caa4619b83
mode: 0600
```

## Production cutover rule

Production remains undeployed. When production cutover is deliberately planned, the migration order must be:

1. resolve or create the production D1 database explicitly;
2. record its UUID in the production deployment environment as `LANGUAGE_TOOLS_PROD_D1_DATABASE_ID`;
3. apply `packages/worker/migrations` with Cloudflare's default `d1_migrations` bookkeeping before deploying the Worker;
4. verify the required migration rows and preservation/count expectations appropriate to that database;
5. only then deploy the Worker build that fails closed without those rows.

Because the runtime no longer self-heals schema, skipping this order produces fail-closed evaluation-store errors rather than silent schema drift. That is intentional.

## Remaining limits

- This proves the baseline adoption path for the exact schema present in isolated dev. It does not yet exercise a second destructive or transformational migration.
- Production migration/provisioning is still not implemented or approved.
- The ignored-secret-artifact bootstrap trap is operational debt outside this lane and should be closed before broader production automation.
