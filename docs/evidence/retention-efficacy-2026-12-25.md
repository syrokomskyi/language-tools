# Retention deletion efficacy evidence — 2026-12-25

This document records controlled deletion-efficacy evidence for Warpgogol Language Tools retention cleanup. It closes the previous gap in which the scheduled retention handler had only been observed taking the zero-delete control path. It is evidence, not a production approval.

## Boundary

- Environment: fresh local `cf dev` state plus isolated development at `dev.language.warpgogol.com`.
- Production `language.warpgogol.com` was not provisioned or deployed.
- Werkstatt, client sites, DNS, npm publication, git remotes, and the legacy local LanguageTool container were not mutated.
- The production numeric retention policy did not change: ephemeral input artifacts remain one-day objects, while result/cache objects and lifecycle metadata remain 365-day objects.
- Measurement artifacts under `artifacts/` are ignored local evidence and are mode `0600`; they are not committed. Secret-bearing provisioning artifacts were never printed.
- Workers Observability evidence below is sanitized. Raw query responses containing account/user/workspace identifiers are not committed.

## Implementation added for verification

The product now has non-production verification controls for retention and cron timing:

- `LANGUAGE_TOOLS_DEV_INPUT_ARTIFACT_RETENTION_MS`;
- `LANGUAGE_TOOLS_DEV_RESULT_ARTIFACT_RETENTION_MS`;
- `LANGUAGE_TOOLS_DEV_CACHE_ARTIFACT_RETENTION_MS`;
- `LANGUAGE_TOOLS_DEV_CRON_SCHEDULE` as a deployment-time isolated-dev schedule override.

These controls are deliberately **shorten-only**. A missing or empty value means the production default; malformed, zero, negative, non-integer, or retention-extending values fail closed. In production config evaluation the override text bindings are forced to empty strings, so a production build cannot inherit an accelerated value from process environment. Runtime empty strings resolve to the normal defaults.

The production deploy dry-run confirmed the production resource names and empty override values:

```text
env.EVALUATION_DB (language-tools-evaluations)
env.EVALUATION_ARTIFACTS (language-tools-artifacts)
env.LANGUAGE_TOOLS_DEV_INPUT_ARTIFACT_RETENTION_MS ("")
env.LANGUAGE_TOOLS_DEV_RESULT_ARTIFACT_RETENTION_MS ("")
env.LANGUAGE_TOOLS_DEV_CACHE_ARTIFACT_RETENTION_MS ("")
--dry-run: exiting now.
```

Artifact:

```text
artifacts/measurements/retention-production-deploy-dry-run-20261225.txt
sha256: 3ad530010317817e6e98c0244bc73488d62739e195795ab260d972efd1a4c787
mode: 0600
```

A repeatable probe harness was added as `scripts/probe-retention-efficacy.mjs` and exposed through `pnpm probe:retention-efficacy`. The harness:

1. requires an explicit accelerated input-retention expectation;
2. refuses remote mode unless long-lived result/cache object proof is explicitly skipped;
3. verifies that remote ephemeral input/chunk scopes are empty before seeding;
4. creates a real sealed input artifact through the public API and verifies that its `expiresAt - createdAt` exactly matches the accelerated input policy;
5. seeds only synthetic opaque fixture objects and synthetic expired metadata rows;
6. verifies object absence and D1 state after cleanup;
7. verifies sanitized local trace logs or remote Workers Observability counters;
8. writes a mode-0600 structured summary without Access secrets, raw plaintext, or raw observability account identifiers.

The fixture object bodies are opaque JSON markers, not corpus plaintext. Orphan R2 fixtures are intentional: successful workflows already delete their own ephemeral input/chunk objects during normal execution, so retention efficacy cannot be attributed to cron unless controlled orphan objects are present when cron runs.

## Validation

Validation in the session worktree:

```text
pnpm format:check   pass
pnpm build:check    pass
pnpm test           pass — 11 files / 75 tests
pnpm cf:build       pass
pnpm deploy:dry-run pass
pnpm provision:dev  pass in dry-run planning mode
```

The unit suite covers default retention policy behavior, valid shortened overrides, malformed/zero/negative/non-integer overrides, and every attempted retention-lengthening override. Existing retention tests continue to cover active-job protection, terminal/missing metadata deletion, source-artifact protection, and stale-job timeout semantics.

## Fresh local accelerated proof

The local persistence directory was first moved aside into the ignored session archive so the proof ran against fresh binding state. Local development was then started with:

```text
LANGUAGE_TOOLS_DEV_INPUT_ARTIFACT_RETENTION_MS=120000
LANGUAGE_TOOLS_DEV_RESULT_ARTIFACT_RETENTION_MS=300000
LANGUAGE_TOOLS_DEV_CACHE_ARTIFACT_RETENTION_MS=300000
```

The local proof used the one-off local scheduled route, so it proves cleanup semantics and object-age/D1/R2 transitions under accelerated real time. It does not by itself prove remote platform scheduling; that is covered by the isolated-dev proof below.

Local run:

```text
artifactId:            inb_12e2391e-2d01-4a65-ada6-8ddae8640309
artifact createdAt:    2026-12-25T07:01:15.409Z
artifact expiresAt:    2026-12-25T07:03:15.409Z
expiry delta:          exactly 120000 ms
synthetic evaluation:  eval_rt_c86d82aad1884f158c413f15ff08cce5
synthetic artifact row: inb_rt_c86d82aad1884f158c413f15ff08cce5
outcome:               pass
```

### First local cleanup: privacy-critical input classes

The first local scheduled invocation completed at `2026-12-25T07:03:20.449Z`. It deleted exactly the seeded expired input-side fixtures:

| class                                                             | count |
| ----------------------------------------------------------------- | ----- |
| orphan objects below `input/evaluations/`                         | 2     |
| real API-created object below `input/artifacts/`                  | 1     |
| orphan chunk-result object below `results/evaluations/**/chunks/` | 1     |
| expired synthetic evaluation metadata row                         | 1     |
| expired synthetic input-artifact metadata row                     | 1     |
| result/cache objects                                              | 0     |

The exact trace counters were:

```json
{
  "staleJobsFailed": 0,
  "inputArtifactsDeleted": 2,
  "inputBundleArtifactsDeleted": 1,
  "chunkResultArtifactsDeleted": 1,
  "resultArtifactsDeleted": 0,
  "cacheArtifactsDeleted": 0,
  "jobRowsDeleted": 1,
  "inputArtifactRowsDeleted": 1
}
```

Immediately after that invocation:

- all four expected expired object keys were absent;
- the fresh API-created artifact row was still present as audit metadata, but marked `status: deleted` with `deletedAt: 2026-12-25T07:03:20.400Z`;
- both deliberately expired synthetic metadata rows were absent.

### Second local cleanup: long-lived result/cache classes

The second local scheduled invocation completed at `2026-12-25T07:06:20.429Z`, after the shortened five-minute result/cache window. It deleted the seeded non-chunk result artifact and cache artifact, and deleted the fresh artifact audit row once that row crossed the shortened metadata cutoff:

```json
{
  "staleJobsFailed": 0,
  "inputArtifactsDeleted": 0,
  "inputBundleArtifactsDeleted": 0,
  "chunkResultArtifactsDeleted": 0,
  "resultArtifactsDeleted": 1,
  "cacheArtifactsDeleted": 1,
  "jobRowsDeleted": 0,
  "inputArtifactRowsDeleted": 1
}
```

Immediately after that invocation:

- the result fixture object was absent;
- the cache fixture object was absent;
- the API-created artifact metadata row was absent;
- the harness outcome was `pass` with no failures.

Local evidence artifact:

```text
artifacts/measurements/retention-efficacy-local-fresh-20261225T070115Z.json
sha256: a946fc714c30e8ed48ad7b79449efb8268cdfef6089c07994b730982d4419887
mode: 0600
```

## Isolated-dev accelerated deployment

The isolated-dev worker was temporarily deployed with:

```text
cron:                         * * * * *
input artifact retention:     120000 ms
result/cache retention vars:  empty, therefore production defaults
Worker version:               681503e2-951b-4b24-b0d7-486d581593d7
```

The deployment reused the canonical isolated-dev worker-secret artifact; there was no additional encryption/cache namespace rotation in this lane. Access token, policy, and application were unchanged. Deployment verification passed with public landing, unauthenticated `/v1` returning `401`, and authenticated health returning `200` with backend `standby`.

Accelerated deployment artifact:

```text
artifacts/provisioning/provision-retention-verification-apply.json
sha256: 74e7e92d9bab3945f564126babf1a3df525b596149591711f9e695ee0d98c949
mode: 0600
```

Before seeding, the probe verified that all ephemeral scopes affected by the accelerated input policy were empty:

- `input/evaluations/`: zero objects;
- `input/artifacts/`: zero objects;
- `results/evaluations/**/chunks/`: zero objects.

This preflight matters: the accelerated input override must not delete unrelated evidence or active evaluation input. Remote mode also required `--skip-long-lived`, so no synthetic result/cache objects were seeded in the existing isolated-dev bucket and the result/cache retention windows remained at their 365-day defaults.

## Isolated-dev real scheduled proof

The remote probe created a real sealed input artifact through the authenticated public API:

```text
artifactId:            inb_78524257-d693-471d-82dc-38d9ff52d334
artifact createdAt:    2026-12-25T07:00:09.103Z
artifact expiresAt:    2026-12-25T07:02:09.103Z
expiry delta:          exactly 120000 ms
synthetic evaluation:  eval_rt_83b6112aa9474b22b892ab9895add4d5
synthetic artifact row: inb_rt_83b6112aa9474b22b892ab9895add4d5
```

It then seeded:

- one orphan inline encrypted-input-shaped object under `input/evaluations/`;
- one orphan chunk-input-shaped object under the same prefix;
- one orphan chunk-result-shaped object under `results/evaluations/**/chunks/`;
- one synthetic evaluation metadata row backdated beyond the 365-day metadata cutoff;
- one synthetic input-artifact metadata row backdated beyond the same cutoff.

No long-lived non-chunk result or cache fixture was seeded remotely.

Cloudflare documents that cron-trigger changes can take several minutes to propagate. That propagation delay was visible here: a query through `2026-12-25T07:04:14Z` found no accelerated cron invocation yet. The first relevant invocation was a real platform scheduled event, not a manual deletion:

```text
cron:             * * * * *
scriptVersion:    681503e2-951b-4b24-b0d7-486d581593d7
scheduledTime:    1798182401 (Unix seconds, 2026-12-25T07:06:41Z)
log timestamp:    2026-12-25T07:06:46.845Z
artifact row deletedAt: 2026-12-25T07:06:41.165Z
object absence verified: 2026-12-25T07:06:57.496Z
```

The exact untruncated Workers Observability counters were:

```json
{
  "staleJobsFailed": 0,
  "inputArtifactsDeleted": 2,
  "inputBundleArtifactsDeleted": 1,
  "chunkResultArtifactsDeleted": 1,
  "resultArtifactsDeleted": 0,
  "cacheArtifactsDeleted": 0,
  "jobRowsDeleted": 1,
  "inputArtifactRowsDeleted": 1
}
```

Immediately after cleanup:

- the real sealed artifact object was absent from R2;
- both orphan input objects were absent;
- the orphan chunk-result object was absent;
- the real artifact metadata row remained present as audit metadata, marked `status: deleted` with `deleted_at` set;
- both deliberately expired synthetic metadata rows were absent;
- the remote probe outcome was `pass` with no failures.

Remote evidence artifact:

```text
artifacts/measurements/retention-efficacy-remote-20261225T065958Z.json
sha256: 0fbf31fc7d1a550deb5dfbb9c4bd0b5f98e515b78a7b2bb8286b01a5bd8d59d5
mode: 0600
```

Sanitized observability detail artifact:

```text
artifacts/measurements/retention-observability-detail-20261225T0707Z.json
sha256: 82eac9ff2339bd43a1fa5044bea2b413859b940e9dcd5abfdaa38b3fe84d1582
mode: 0600
```

## Restoration to normal isolated-dev configuration

Immediately after the proof, isolated development was redeployed through the same provisioning path without the verification environment overrides:

```text
cron:                         17 3 * * *
input/result/cache overrides: empty, therefore production defaults
Worker version:               865685e4-9e86-4d65-ab16-fec50475f677
deployment verification:      pass
backend mode after health:    standby
```

Restore artifact:

```text
artifacts/provisioning/provision-retention-restore-apply.json
sha256: 3a58a0ee2a7edadc351dced40c376ddc62dce13028ec607bfbee32ff444073b4
mode: 0600
```

Cron propagation overlap was observed and is important operational evidence: at `2026-12-25T07:07:50.748Z` the restored Worker version `865685e4-9e86-4d65-ab16-fec50475f677` still received one invocation whose trigger payload carried the old `* * * * *` expression. That event had all deletion counters zero. This does **not** mean accelerated retention remained configured; it means an already-propagating old trigger schedule can reach the newly deployed version while the new `17 3 * * *` trigger configuration propagates. The runtime retention overrides in that restored version were empty.

Post-restore state at `2026-12-25T07:08:28.452Z`:

- authenticated `/v1/health` returned `200`, schema `language-tools/health@1`, product revision `865685e4-9e86-4d65-ab16-fec50475f677`, backend `standby`;
- `input/evaluations/` was empty;
- `input/artifacts/` was empty;
- `results/evaluations/**/chunks/` was empty;
- the 22 pre-existing non-chunk final evidence objects remained present;
- a first-page R2 listing still returned 1,000 cache objects, so cache objects were not mass-deleted;
- D1 still showed 22 `succeeded` evaluation rows and no other evaluation statuses;
- the probe artifact audit row remained `deleted` with the correct `deleted_at`;
- synthetic expired evaluation/artifact metadata rows were absent.

Post-restore artifact:

```text
artifacts/measurements/retention-postrestore-state-20261225T0708Z.json
sha256: 80cc1800abc0f1b941be7f77edcc18bee49708a494180edcdbbf9af6ada60e8d
mode: 0600
```

## Interpretation

Together the two runs close the retention deletion-efficacy gap:

- the fresh local accelerated run proves deletion efficacy for ephemeral input objects, one-shot input artifacts, chunk-result objects, non-chunk result artifacts, cache artifacts, evaluation metadata rows, and input-artifact metadata rows;
- the isolated-dev run proves that a real Cloudflare scheduled event deletes genuinely expired privacy-critical input/chunk objects and expired metadata rows in the deployed Worker/D1/R2 environment;
- the artifact expiry delta exactly matched the accelerated policy in both environments, proving that the verification override reached runtime rather than merely appearing in deployment configuration;
- the restored isolated-dev configuration returned to the normal daily schedule and default retention windows;
- production numeric retention policy, production resources, Werkstatt, clients, DNS, npm publication, and git remotes remained untouched.

Remaining limitations are explicit:

- remote proof intentionally did not seed or delete long-lived non-chunk result/cache objects in the existing isolated-dev bucket, to avoid destroying historical evidence/cache state; those classes are covered by the fresh local accelerated proof;
- the local proof used manual one-off scheduled invocation, while the remote proof supplied the real platform cron evidence;
- metadata-row expiry was tested with shortened local retention and deliberately backdated remote rows, not by waiting 365 days;
- the probe proves deletion efficacy, not the broader observability privacy/access/retention decision;
- failure-injection and retry-path plaintext evidence remain separate production blockers.
