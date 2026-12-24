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

Implemented in the platform-kernel slice:

- `GET /v1/health`;
- `GET /v1/capabilities`;
- `POST /v1/check` with bounded synchronous input;
- segment-atomic mixed-language analysis for `uk`, `de`, and `ru`;
- explicit unsupported-language coverage facts, currently including honest `uz` non-coverage;
- closed detail levels `minimal`, `standard`, and `diagnostic`;
- zero-retention sync processing and exact matched substrings bounded to 256 Unicode code points in findings;
- Cloudflare Access service-token authentication with manual `Cf-Access-Jwt-Assertion` validation when configured;
- measured scale-to-zero container coordination with bounded concurrency, typed Durable Object RPC, and readiness/provenance probes;
- deterministic build inputs for the LanguageTool upstream commit and container base-image digests;
- applied isolated-dev Access service token/policy/application, Worker/Container deployment, and custom-hostname evidence for `dev.language.warpgogol.com`;
- initial isolated-dev memory/CPU/allocation/cost-input telemetry, Workers Observability smoke evidence, scale-to-zero evidence, and rollback smoke evidence.

Not implemented yet:

- asynchronous `/v1/evaluations` and Workflow execution;
- tenant-scoped result/cache artifacts;
- editorial policy execution and baseline diffing;
- D1/R2 evidence persistence;
- production Access application/service-token provisioning;
- production Worker/Container/DNS deployment;
- production numeric capacity/rate/cost thresholds and a production rollback runbook;
- Worker CPU-time and Durable Object duration cost modeling;
- a full operational observability privacy/access/retention audit;
- public golden corpus and private conformance evidence;
- final numeric limit selection from measured corpus/platform behavior.

## Repository layout

```text
container/                  product-owned LanguageTool backend image
packages/language-tools/    public typed contract/client package
packages/worker/            Cloudflare Worker + Durable Object application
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

`pnpm dev` starts the Cloudflare Vite development environment from `packages/worker`. The first container-backed check can be slow because the LanguageTool image may need to build and the JVM backend must cold-start.

On Linux hosts where Tailscale/policy routing sets `net.ipv4.conf.all.src_valid_mark=1`, Cloudflare's local `proxy-everything` sidecar can drop bridge-local container traffic before the backend becomes ready. `scripts/dev.mjs` detects that host condition and inserts a narrow bridge-local bypass rule only inside the ephemeral local `workerd-*-proxy` container. The rule disappears with that local container. Set `LANGUAGE_TOOLS_CONTAINER_SIDECAR_MITIGATION=0` to disable the workaround or `=1` to force it on another host. This is local-development plumbing only; production container networking is not mutated.

Access is simulated locally through the `access.dev` configuration with a service-token-shaped identity. That simulation is enabled only when `LANGUAGE_TOOLS_LOCAL_ACCESS_SIMULATION=1`; `pnpm dev` sets it explicitly, while deployment configuration does not silently carry it. Real remote requests require a Cloudflare Access service token and these deployment-time configuration inputs:

- `LANGUAGE_TOOLS_ACCESS_TEAM_DOMAIN`, for example `https://<team>.cloudflareaccess.com`;
- `LANGUAGE_TOOLS_ACCESS_POLICY_AUD`, the Access application audience tag.

Without those values, JWT-bearing requests fail closed as `access_misconfigured`.

## Verification

```sh
pnpm types
pnpm build:check
pnpm test
pnpm cf:build
pnpm deploy:dry-run
pnpm provision:dev
```

`pnpm provision:dev` is safe by default: it only renders and validates the dev provisioning plan. Remote mutation/deployment requires the deliberate `--apply` form and Cloudflare authentication. Remote drift requires explicit `--reconcile`; secret rotation requires `--rotate-secret` and uses a bounded overlap before revoking the previous secret after successful verification. Verification failures are preserved in the structured provisioning result instead of hiding partial Access/deployment success. See `docs/evidence/platform-kernel-2026-12-24.md` for local platform evidence and `docs/evidence/remote-dev-2026-12-24.md` for isolated-dev remote evidence and remaining gaps.

Container evidence build:

```sh
pnpm image:build
```

The evidence command writes ignored local artifacts under `artifacts/container/`. Local Docker's non-containerd image store may not retain OCI SBOM/provenance attestations on `--load`; that limitation is recorded explicitly in the evidence instead of being hidden.

Measurement harness:

```sh
pnpm measure -- --base-url http://localhost:5173 --iterations 20 --concurrency 1 --observe-local-container
```

Use the actual port printed by `pnpm dev`; for example, after `pnpm dev -- --port 8788 --host 127.0.0.1`, the base URL is `http://127.0.0.1:8788`.

For a controlled cold-start sample, allow the container to scale down first, then run the harness without warm-up traffic. Application-visible measurements must be complemented with Cloudflare GraphQL container metrics/usage and Workers Observability evidence before cost limits are finalized; initial isolated-dev examples are recorded in `docs/evidence/remote-dev-2026-12-24.md`.

## License

Product-owned code and the typed client are Apache-2.0. See `LICENSE`.

The container image includes unmodified upstream LanguageTool 6.8 built from pinned source. LanguageTool is LGPL-2.1 licensed; see `container/THIRD-PARTY-NOTICES.md` and the license copy included in the image.
