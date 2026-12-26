# Warpgogol Language Tools

Backend-neutral proofreading and language-quality infrastructure for machine consumers.

This repository contains the product-owned implementation of the Language Tools platform kernel:

- a Cloudflare Worker API facade;
- a SQLite-backed Durable Object container coordinator;
- a product-owned LanguageTool 6.8 container image built from a pinned upstream source commit;
- the typed TypeScript contract/client package `@warpgogol/language-tools`;
- a measurement harness for latency, cold-start, throughput, and cost-evidence inputs.

The public HTTP surface is intentionally small. `/` is a static engineering landing page. `/v1/*` is protected by Cloudflare Access service authentication. There is no dashboard, no raw LanguageTool passthrough, and no custom API-key system.

## Current implementation state

Implemented in the current product slice, with most behavioral evidence still isolated-dev rather than production-traffic evidence:

- `GET /v1/health`;
- `GET /v1/capabilities`;
- `POST /v1/check` with bounded synchronous input;
- `POST /v1/evaluations` and `GET /v1/evaluations/{evaluationId}` for bounded asynchronous evaluations;
- `POST /v1/evaluation-input-artifacts` for encrypted one-shot input-artifact upload, followed by compact `inputBundleRef` evaluation creation;
- encrypted ephemeral evaluation input artifacts, D1 lifecycle metadata, Workflow execution, and application-immutable R2 evidence artifacts;
- editorial policy suppression, coverage policy enforcement, baseline diffing, deterministic digests, tenant-scoped finding fingerprints, and fail-closed mechanical verdicts;
- idempotent asynchronous creation, exact consumer-scoped evaluation lookup checks, and scheduled input/evidence retention cleanup with controlled local and isolated-dev deletion-efficacy evidence;
- controlled non-production backend failure injection, isolated-dev Workflow retry/terminal-classification/cleanup evidence, and exact plaintext/marker/secret scans across Workflow, D1, artifact, cache, final-evidence, and Workers Observability surfaces;
- initial backend-aware admission controls: platform-serialized asynchronous evaluations, atomic tenant/global inflight-create caps, typed retryable `429 rate_limited` admission rejection with machine-readable policy metadata, reservation/input cleanup on rejection, backend burst/sustained cadence control, per-Durable-Object circuit breaking, fail-fast typed interactive backend saturation, bounded evaluation retry for transient backend saturation, and retention protection for active queued evaluations;
- measurement-only interactive `/v1/check` tenant metering with versioned D1 metadata rows, cold/warm backend/cache cost counters, bounded 30-day lifecycle retention, fail-closed metering availability, and machine-visible `/v1/capabilities` disclosure;
- machine-visible `/v1/capabilities` production-control disclosure and enforced result/evidence byte caps for sync check responses, evaluation evidence artifacts, and evaluation result responses;
- privacy-safe authenticated deployment identity through `productRevision` in `/v1/health`;
- chunked asynchronous execution for corpora up to the typed v1 evaluation caps;
- tenant-scoped encrypted segment-atomic cache artifacts with immutable write-once R2 keys, HMAC-scoped cache identity, AEAD-protected findings, and cache hit/miss/write/invalid-artifact evidence;
- representative isolated-dev full-corpus cold/warm asynchronous measurements over 28,340 segments, including exact cold-cache scheduling counters, exact cold/warm semantic-evidence equality for the measured revision, warm zero-container/non-wake evidence, artifact cleanup verification, and marginal usage/cost arithmetic;
- segment-atomic mixed-language analysis for `uk`, `de`, and `ru`;
- explicit unsupported-language coverage facts, currently including honest `uz` non-coverage;
- closed detail levels `minimal`, `standard`, and `diagnostic`;
- zero-retention sync processing for input text and exact matched substrings bounded to 256 Unicode code points in findings; sync metering stores no text, documentId, segmentId, finding content, or client network metadata—only bounded tenant identity metadata, usage/cost counters, contract/capability revisions, detail level, typed error codes, and lifecycle timestamps for up to 30 days plus the next scheduled cleanup;
- Cloudflare Access service-token authentication with manual `Cf-Access-Jwt-Assertion` validation when configured;
- scale-to-zero-oriented container coordination with bounded concurrency, typed Durable Object RPC, readiness/provenance probes, a custom four-vCPU container shape, and repeated isolated-dev scale-down observations including post-async and post-cache measurements;
- deterministic build inputs for the LanguageTool upstream commit and container base-image digests;
- applied isolated-dev Access service token/policy/application, Worker/Container deployment, and custom-hostname evidence for `dev.language.warpgogol.com`;
- initial isolated-dev memory/CPU/allocation/cost-input telemetry, Workers Observability smoke evidence, historical scale-to-zero evidence, and rollback smoke evidence;
- deployed production Access/Worker/Container/R2/D1/Workflow infrastructure behind `language.warpgogol.com`; this is infrastructure-only evidence from an older build, not current-source refresh, production-traffic validation, or consumer cutover;
- initial public source and typed-package publication: `@warpgogol/language-tools@0.1.0` was published from exact `develop` commit `047f9534614cdf91101f4751e9dd785d65d53807` with annotated tag `v0.1.0`; this is registry/source availability only, not consumer cutover;
- bounded public-golden and private conformance evidence for the implemented contract behavior.

Not implemented or not decided yet:

- semantic release diffing for authoritative Werkstatt release integration; the machine-readable shadow-reconciliation contracts and fail-closed reference probe do not implement this lane, and runtime evaluation evidence still reports `semanticDiff.status: "not-requested"`;
- refresh of the existing production Worker/Container/D1 deployment to the current source, with migration/current-build evidence;
- final operator-approved production numeric capacity/rate/cost/abuse thresholds beyond the conservative machine-visible baseline;
- production implementation/rehearsal of the operator-approved staged observability posture, including scoped access, export review, and post-initial-window trace-sampling review;
- Werkstatt-side rollback switch implementation and pre-cutover rehearsal; the initial rollback owner/trigger posture is operator-approved;
- targeted review/resolution of gated shadow-migration classes, especially positional identity ambiguity, missing matched text/segments, and `backend-no-longer-reports`;
- numeric sync interactive frequency/cost `429` enforcement, currently honestly disclosed as `not-configured`;
- Werkstatt shadow adapter, production shadow usage, authoritative consumer cutover, and post-cutover legacy decommissioning.

## Repository layout

```text
container/                  product-owned LanguageTool backend image
packages/language-tools/    public typed contract/client package
packages/worker/            Cloudflare Worker + Durable Object application
packages/worker/migrations/ versioned evaluation D1 migrations
packages/measure/           internal measurement harness
scripts/                    local build/evidence tooling
artifacts/                  ignored local evidence output
```

## Requirements

- Node.js 24.23 or newer within the Node 24 line;
- pnpm 11;
- Docker with BuildKit for local container builds;
- Cloudflare account credentials only for deployment/provisioning, not for runtime consumers.

## Local development

```sh
pnpm install
pnpm types
pnpm build
pnpm test
pnpm cf:build
pnpm dev
```

`pnpm dev` starts the Cloudflare Vite development environment from `packages/worker`. Before the server starts it applies the versioned evaluation D1 migrations in `packages/worker/migrations` to the deterministic local D1 database id `7ca1d1db-0000-4000-8000-000000000001`; `LANGUAGE_TOOLS_LOCAL_D1_DATABASE_ID` may deliberately select another UUID for a clean local database. The Worker no longer creates evaluation tables implicitly: if the `d1_migrations` bookkeeping row is absent, evaluation-store access fails closed instead of mutating schema at runtime. The first container-backed check can be slow because the LanguageTool image may need to build and the JVM backend must cold-start.

On Linux hosts where Tailscale/policy routing sets `net.ipv4.conf.all.src_valid_mark=1`, Cloudflare's local `proxy-everything` sidecar can drop bridge-local container traffic before the backend becomes ready. `scripts/dev.mjs` detects that host condition and inserts a narrow bridge-local bypass rule only inside the ephemeral local `workerd-*-proxy` container. The rule disappears with that local container. Set `LANGUAGE_TOOLS_CONTAINER_SIDECAR_MITIGATION=0` to disable the workaround or `=1` to force it on another host. This is local-development plumbing only; production container networking is not mutated.

Access is simulated locally through the `access.dev` configuration with a service-token-shaped identity. That simulation is enabled only when `LANGUAGE_TOOLS_LOCAL_ACCESS_SIMULATION=1`; `pnpm dev` sets it explicitly, while deployment configuration does not silently carry it. Real remote requests require a Cloudflare Access service token and these deployment-time configuration inputs:

- `LANGUAGE_TOOLS_ACCESS_TEAM_DOMAIN`, for example `https://<team>.cloudflareaccess.com`;
- `LANGUAGE_TOOLS_ACCESS_POLICY_AUD`, the Access application audience tag.

Without those values, JWT-bearing requests fail closed as `access_misconfigured`.

Asynchronous evaluations additionally require the `LANGUAGE_TOOLS_INPUT_KEK` runtime secret, and cached analysis requires `LANGUAGE_TOOLS_CACHE_KEY`. Local development materializes random v1 keys in gitignored `packages/worker/.dev.vars` with mode `0600` when no valid keys are already supplied; values are never printed. Isolated-dev provisioning generates or reuses `artifacts/provisioning/dev-worker-secrets.env` with mode `0600` and uploads it through `cf deploy --secrets-file`; both secret files are gitignored and must never be committed. Rotating or losing the input KEK while encrypted inputs are still active can make those inputs undecryptable. Rotating the cache key deliberately re-keys the tenant/content HMAC namespace and the derived cache-encryption key, so existing cache artifacts become unreachable rather than being rewritten.

## Verification

```sh
pnpm install --frozen-lockfile
pnpm format:check
pnpm types
pnpm build:check
pnpm test
pnpm cf:build
pnpm deploy:dry-run
pnpm provision:dev
pnpm provision:prod
```

`pnpm types` generates machine-local Worker/binding types under ignored `.cloudflare/` output. It is required before `build:check` in a clean checkout because the Worker typecheck consumes those generated types.

`pnpm provision:dev` and `pnpm provision:prod` are safe by default: they only render and validate the corresponding provisioning plan. Remote mutation/deployment requires the deliberate `--apply` form and Cloudflare authentication. Remote drift requires explicit `--reconcile`; secret rotation requires `--rotate-secret` and uses a bounded overlap before revoking the previous secret after successful verification. Verification failures are preserved in the structured provisioning result instead of hiding partial Access/deployment success. In apply mode the provisioning flow resolves the environment's configured D1 database (`language-tools-dev-evaluations` or `language-tools-evaluations`), applies pending files from `packages/worker/migrations` with Cloudflare's default `d1_migrations` bookkeeping before deployment, and deploys the Worker with that explicit database id. `--no-deploy` still performs the D1 migration check/application but skips only the Worker deployment and post-deploy verification. The initial migration is adoptive: its `IF NOT EXISTS` statements match the pre-migration runtime-created schema, so existing isolated-dev rows are preserved while future schema changes must use new numbered migration files rather than editing `0001_initial_evaluation_schema.sql`. `0002_interactive_check_metering.sql` is additive and creates the metadata-only interactive metering table/indexes; provisioning mechanically verifies exact columns/indexes and preserves pre-existing evaluation/artifact/metering row counts. Non-production retention verification may use `LANGUAGE_TOOLS_DEV_CRON_SCHEDULE` and the three `LANGUAGE_TOOLS_DEV_*_RETENTION_MS` deployment-time inputs; those inputs are shorten-only, production config forces them empty, and accelerated isolated-dev use must be followed by restoration of the normal schedule/defaults. `pnpm probe:retention-efficacy` is the controlled fixture harness documented in the retention evidence rather than a default local test. `pnpm probe:failure-injection-privacy` is the controlled isolated-dev failure/privacy harness documented in the failure-injection evidence; it requires deliberate temporary non-production activation and must be followed by restoration of the empty injection binding. See `docs/evidence/platform-kernel-2026-12-24.md` for local platform evidence, `docs/evidence/remote-dev-2026-12-24.md` for isolated-dev platform evidence, `docs/evidence/async-evaluations-2026-12-25.md` for the first async-evaluation evidence, `docs/evidence/evaluation-cache-2026-12-25.md` for cache/chunked-execution evidence, `docs/evidence/representative-corpus-measurement-2026-12-25.md` for representative full-corpus cold/warm measurement evidence, `docs/evidence/artifact-input-bundles-2026-12-25.md` for artifact/reference input-transport evidence, `docs/evidence/backend-admission-2026-12-25.md` for admission/serialization evidence and remaining rate-policy gaps, `docs/evidence/retention-efficacy-2026-12-25.md` for controlled deletion-efficacy evidence, and `docs/evidence/failure-injection-privacy-2026-12-25.md` for controlled backend-failure retry/classification/privacy evidence, `docs/evidence/interactive-metering-2026-12-26.md` for measurement-only interactive metering evidence, `docs/evidence/d1-migrations-2026-12-25.md` for versioned evaluation D1 migration/adoption evidence, `docs/evidence/production-readiness-closure-2026-12-26.md` for the local/unit/dry-run production-readiness closure evidence, and `docs/evidence/operator-production-policy-decisions-2026-12-26.md` for the operator-approved initial production policy posture.

Container evidence build:

```sh
pnpm image:build
```

The evidence command writes ignored local artifacts under `artifacts/container/`. Local Docker's non-containerd image store may not retain OCI SBOM/provenance attestations on `--load`; that limitation is recorded explicitly in the evidence instead of being hidden.

Measurement harness:

```sh
pnpm measure -- --base-url http://localhost:5173 --iterations 20 --concurrency 1 --observe-local-container
```

A representative evaluation-create body can be built locally from read-only Werkstatt text-corpus evidence without mutating Werkstatt:

```sh
node scripts/build-werkstatt-evaluation-input.mjs \
  --corpus /path/to/text-corpus.json \
  --output artifacts/measurements/evaluation-create.json \
  --bundle-revision <measurement-revision> \
  --detail-level minimal \
  --idempotency-key <measurement-key> \
  --tenant-namespace <measurement-tenant>
```

A validated evaluation-create body can be submitted and polled without writing another plaintext final-evidence copy locally:

```sh
node scripts/run-evaluation-measurement.mjs \
  --base-url https://dev.language.warpgogol.com \
  --input artifacts/measurements/evaluation-create.json \
  --output artifacts/measurements/evaluation-measurement-summary.json \
  --transport artifact \
  --timeout-minutes 240
```

Use a distinct measurement tenant namespace when a cold-cache measurement must not reuse cache artifacts populated by earlier samples. For the warm-cache measurement, repeat the same corpus/policy/baseline/input bundle against that same tenant but generate a distinct idempotency key; reusing the cold key would intentionally replay the already-created evaluation instead of measuring a second execution. The runner validates the typed create schema before submission, uses `CF_ACCESS_CLIENT_ID`/`CF_ACCESS_CLIENT_SECRET` or the gitignored isolated-dev token artifact, never prints Access or worker secrets, and writes a mode-`0600` aggregate summary artifact with timings, cache counters, coverage counts, finding counts by language/rule, and error metadata. `--transport inline` retains the compatibility path in which the typed bundle is embedded in `POST /v1/evaluations`; `--transport artifact` first posts the bundle to `POST /v1/evaluation-input-artifacts` and then creates the evaluation with only the returned artifact id and canonical bundle digest. Input artifacts are encrypted, expire after one day, and are single-use: workflow preparation consumes and deletes the sealed object. Repeating the same evaluation creation with the same idempotency key still returns the original evaluation, but deliberately reusing a consumed artifact reference for a new evaluation fails closed. The runner does not write the raw final evidence artifact locally; the immutable remote evidence reference remains the authoritative detailed record. Running it creates a real asynchronous evaluation and can consume container/backend resources.

A bounded interactive metering proof can be run against an isolated-dev deployment after its D1 migration and Worker deployment:

```sh
pnpm probe:interactive-metering -- \
  --base-url https://dev.language.warpgogol.com \
  --output artifacts/measurements/interactive-metering-probe.json
```

The probe sends three small synthetic interactive checks (cold mixed-language, repeated warm-cache, and unsupported-only), verifies exact D1 migration/schema/counter/privacy facts, and writes a mode-`0600` report. It intentionally consumes a small amount of isolated-dev backend and D1 resources. It does not set production frequency, cost, or abuse thresholds.

A bounded admission/serialization probe can be run against local or isolated-dev deployments:

```sh
node scripts/probe-evaluation-admission.mjs \
  --base-url https://dev.language.warpgogol.com \
  --output artifacts/measurements/admission-probe.json \
  --tenant <measurement-tenant> \
  --timeout-minutes 8
```

The probe creates real asynchronous evaluations, intentionally exceeds the initial tenant inflight cap, verifies exact idempotent replay and artifact-reservation release, and then sends an interactive `/v1/check` burst that is expected to include typed fail-fast backend-saturation `429` responses. It consumes container/backend resources. The local Workflow emulator does not enforce the deployed per-Workflow concurrency limit, so local overlap is an emulator limitation; serialization evidence must come from the isolated-dev or production Workflow runtime.

Use the actual port printed by `pnpm dev`; for example, after `pnpm dev -- --port 8788 --host 127.0.0.1`, the base URL is `http://127.0.0.1:8788`.

For a controlled cold-start sample, allow the container to scale down first, then run the harness without warm-up traffic. Application-visible measurements must be complemented with Cloudflare GraphQL container metrics/usage and Workers Observability evidence before cost limits are finalized; initial isolated-dev examples are recorded in `docs/evidence/remote-dev-2026-12-24.md`.

## Operational documentation

- `RELEASING.md` — branch, tag, npm traceability, semver `0.x`, and first-push secret-scan doctrine.
- `docs/runbooks/tenant-onboarding.md` — per-site tenant namespace and distinct consumer service-token onboarding doctrine.
- `docs/runbooks/service-token-rotation.md` — bounded-overlap service-token rotation procedure.
- `docs/runbooks/production-rollback.md` — operator-approved initial production rollback posture and mechanical rollback procedure.
- `docs/runbooks/production-operations.md` — production-control, byte-limit, retention/cache-orphan, failure-boundary, fail-closed metering, and operator-approved observability doctrine.

## License

Product-owned code and the typed client are Apache-2.0. See `LICENSE`.

The container image includes unmodified upstream LanguageTool 6.8 built from pinned source. LanguageTool is LGPL-2.1 licensed; see `container/THIRD-PARTY-NOTICES.md` and the license copy included in the image.
