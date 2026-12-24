# Platform kernel evidence — 2026-12-24

Status: **local platform-kernel evidence, not production evidence**.

This document records operator-facing evidence for the first implementation slice. Raw JSON artifacts are intentionally local-only and ignored by git; the hashes below identify the exact artifact content used for this summary.

## Scope implemented

- Product-owned LanguageTool 6.8 image built from pinned upstream commit `e807fcde6a6506191e1470744d2345da28c26be6`.
- Cloudflare Worker API facade with static `/` landing and typed `/v1` API.
- SQLite-backed Durable Object container coordination for one fixed backend instance (`instance-0`) through typed Worker RPC rather than an internal HTTP control surface.
- Scale-to-zero-oriented startup with manual concurrency control, container-exit monitoring, readiness/provenance probing, and bounded backend response buffering.
- Segment-atomic checks for supported `uk`, `de`, and `ru` languages.
- Explicit unsupported coverage facts for `uz` without upstream invocation.
- Closed detail levels `minimal`, `standard`, and `diagnostic`.
- Typed contract/client package `@warpgogol/language-tools`.
- Local measurement harness.
- Product-owned dev provisioning CLI in dry-run/apply form (`scripts/provision-dev.mjs`).

## Static verification results

Executed in this session checkout after the final kernel edits:

| Check                 | Result                                                                                                      |
| --------------------- | ----------------------------------------------------------------------------------------------------------- |
| `pnpm format:check`   | pass                                                                                                        |
| `pnpm types`          | pass; generated `.cloudflare/types/index.d.ts`                                                              |
| `pnpm build:check`    | pass for contract/client, Worker, and measurement packages                                                  |
| `pnpm test`           | pass: 4 test files, 23 tests                                                                                |
| `pnpm cf:build`       | pass; Worker bundle 246.56 kB / gzip 58.44 kB                                                               |
| `pnpm deploy:dry-run` | pass; upload dry-run 240.79 KiB / gzip 56.77 KiB, bindings/container recognized, no remote upload performed |
| `pnpm provision:dev`  | pass in planning mode; validates three Access API request shapes through `cf --dry-run`                     |

No real Cloudflare resource was created or modified in this session.

## Container evidence

Image: `warpgogol/language-tools-languagetool:6.8`.

Important pinned inputs:

- LanguageTool upstream commit: `e807fcde6a6506191e1470744d2345da28c26be6`.
- Maven build image digest: `maven:3.9.16-eclipse-temurin-17@sha256:1a352420f7aba21f5ad08df31bab55f74c013fb491f1ae8ab1dd7ff9ed698584`.
- Runtime image digest: `eclipse-temurin:17.0.21.1_2-jre-noble@sha256:f6a19c1962bad247c71c7a265ea3bd4798a09791fd09b5b43ef91cca6c70902e`.
- Dependency security overlays: grpc `1.86.0`, lettuce `7.9.0.RELEASE`, OpenNLP `1.9.5`, Guava `33.7.2-jre`, Jackson `2.18.11`.

Evidence artifacts:

| Artifact                                            | SHA-256                                                            |
| --------------------------------------------------- | ------------------------------------------------------------------ |
| `artifacts/container/image-build-evidence.json`     | `ed59b5d3a5d02b7d86ae4f30ad1b0a3618db5650c4903a240474689aa07efbda` |
| `artifacts/container/image-vulnerability-scan.json` | `3866fbdca28a09c52436c76f9834e34880b62f070d10b72a5a26fd30edab16d1` |
| `artifacts/container/image-sbom.cyclonedx.json`     | `ab8cb90db237e93df0b05a35c14bca921abb2a046b3a7a8672f421bbe765ee46` |

Summary of the recorded run:

- build: pass;
- Trivy 0.77.0 HIGH/CRITICAL scan: pass with empty vulnerability summary;
- CycloneDX SBOM generated;
- runtime smoke: pass;
- smoke readiness: 1239 ms after container start;
- smoke checks: German returned two findings, Russian returned one finding, Ukrainian returned zero findings for its smoke input;
- local smoke memory sample: about 1.706 GiB.

Caveats:

- Maven upstream tests are skipped inside the image build; the product relies on runtime smoke and API verification instead.
- The smoke test proves API reachability and basic typed behavior, not linguistic quality.
- Ukrainian zero matches is not quality evidence.
- Local Docker's non-containerd image store did not retain OCI attestations on `--load`; retained attestations require containerd image-store or CI/registry output.
- The micrometer HIGH/CRITICAL finding for exactly `io.micrometer/micrometer-core@1.7.12` is suppressed as a narrow false-positive entry in `container/.trivyignore.yaml` with expiry `2027-03-24`; the CVE affected micrometer-core 1.9+.

## Local end-to-end behavior

Verified against `pnpm dev -- --port 8788 --host 127.0.0.1`:

- `/` returned the static landing page.
- `/v1/health` returned `language-tools/health@1` and backend mode transitions from `standby` to `warm`; after the final RPC refactor the probe again returned HTTP 200 in both states.
- `/v1/capabilities` returned `supported` for `uk`, `de`, `ru` and `unsupported` for `uz`.
- A mixed-language request routed a German segment to German analysis, a Ukrainian island to Ukrainian analysis, and an Uzbek island to explicit non-coverage.
- A German lowercase sentence-start input produced typed findings containing the bounded exact matched substring `das` and replacement `Das`; after category normalization the finding is typed as `grammar`.
- Response findings did not expose upstream `sentence` or `context` fields.
- `minimal` detail omitted diagnostics, provenance, category, and issue-type extras while retaining actionable correction fields.
- Invalid media type returned typed `415 unsupported_media_type`.
- A JWT-bearing request without remote validation configuration failed closed as typed `500 access_misconfigured`.
- The final RPC-backed `/v1/check` verification returned HTTP 200; the cold first diagnostic request completed in 5298 ms and subsequent health reported `warm`.

Typed limit probes:

| Probe                   | Result                                           |
| ----------------------- | ------------------------------------------------ |
| 65 segments             | `413 segment_limit_exceeded`, `maxSegments=64`   |
| 4001-character segment  | `413 payload_too_large`, `maxSegmentChars=4000`  |
| 32,400 total characters | `413 payload_too_large`, `maxTotalChars=32000`   |
| raw body over 64 KiB    | `413 payload_too_large`, `maxPayloadBytes=65536` |

## Measurement evidence

The representative sync measurement request contains one German, one Ukrainian, and one Russian paragraph segment. This is a small smoke corpus, not a representative Werkstatt corpus.

### Controlled local cold start and warm run

Artifact: `artifacts/measurements/language-tools-measurement-2026-12-24T222447-074Z.json`  
SHA-256: `c76cd5f6ab2eccb7549953151634f6a0e26a9e804fc1442f00db275f7f6cea8c`

- final implementation shape: typed Durable Object RPC coordination;
- backend mode before: `standby`;
- backend mode after: `warm`;
- controlled cold-start sample: 6.173 s end-to-end, 6.144 s backend-reported;
- warm client latency over 8 successful requests: min 611.338 ms, p50 664.254 ms, p95 752.041 ms, max 752.041 ms;
- backend-reported latency: min 449 ms, p50 522 ms, p95 575 ms;
- measured wall time for 8 requests at concurrency 2: 2.747 s;
- successful request throughput in that run: 2.912 requests/s (each request contained three segment analyses);
- local Docker memory sample after the run: 2.139 GiB.

### Bounded concurrency / rate-limit evidence

Artifact: `artifacts/measurements/language-tools-measurement-2026-12-24T222509-759Z.json`  
SHA-256: `a3ac69e374b6feebebdc93bb347f98f8384f7b20c06d57df46587009b5b36a9f`

Configuration: final RPC implementation, 12 concurrent iterations, no warm-up, concurrency 8, cold start disabled.

- 2 requests succeeded;
- 10 requests failed with typed API error `rate_limited` and HTTP `429`;
- error latencies in the recorded samples were approximately 40–81 ms;
- measured wall time: 757.535 ms;
- local Docker memory sample after the run: 2.159 GiB.

This demonstrates fail-fast typed backpressure under oversubscription. It does not yet define final production rate limits.

### Additional warm memory observation

Artifact: `artifacts/measurements/language-tools-measurement-2026-12-24T214856-250Z.json`  
SHA-256: `c497d90e0f9fde6691c64581977b851a891c44b9a3215acbc57989f7359fe313`

- warm run after the three-language representative request shape;
- local Docker memory sample: 2.730 GiB;
- memory varied by GC/JIT timing, so this range is more useful than any single point sample.

## Interpretation and limits of measurement

These are local `cf dev` measurements on the operator machine. They include Durable Object/container startup and JVM/backend first-use work, but they are **not** production Cloudflare cold-start evidence.

Memory is local Docker RSS evidence with the host memory visible as the container limit. It is not Cloudflare instance memory telemetry. The observed range of roughly 2.1–2.7 GiB makes the current `standard-2` container class plausible, but it does not prove that `standard-1` is impossible. CPU requirements and headroom remain unmeasured on Cloudflare.

Cost evidence is input-only. Missing production inputs remain:

- Cloudflare Containers active time by instance type;
- memory utilization on Cloudflare;
- Durable Object request/storage duration;
- Worker invocation and CPU time;
- account pricing inputs for the deployment date.

## Dev provisioning state

`pnpm provision:dev` currently runs in planning mode by default and validates request shapes for:

1. Access service token creation;
2. exact-token `non_identity` reusable policy creation;
3. self-hosted Access application creation.

The planned application protects the hostname while exposing only exact `/` as a public path override. `/v1/*` remains protected by Access service authentication. Manual Worker-side JWT validation remains defense-in-depth.

Planned apply command:

```sh
pnpm provision:dev -- --apply
```

Additional safety behavior:

- `--apply` is required for remote mutation or deployment;
- remote drift fails closed unless `--reconcile` is explicitly supplied;
- secret rotation requires `--rotate-secret`;
- a newly created or rotated service-token secret is written only to gitignored `artifacts/provisioning/dev-service-token.env` with mode `0600` enforced after writing;
- rotation uses a bounded 60-minute overlap and revokes the previous secret after successful authenticated verification; failed verification retains the overlap only until that bounded expiry;
- list operations are paginated rather than silently reading only the first page;
- the Access team domain is normalized to the required `https://<team>.cloudflareaccess.com` issuer form;
- no secret is printed to the terminal or committed.

Current blockers before dev deployment evidence can exist:

- `cf auth whoami` in this environment currently reports `authenticated: false`;
- real resource creation/deployment requires deliberate operator approval and Cloudflare authentication;
- no remote Access application, service token, DNS/custom domain, or Worker deployment existed before this session.

## Explicitly not implemented in this slice

- `/v1/evaluations` async workflow execution;
- D1 job index;
- R2 encrypted ephemeral input artifacts;
- tenant-scoped cache/result artifacts;
- editorial policy execution;
- baseline diff and migration exception ledger;
- envelope encryption key lifecycle;
- golden corpus and private conformance evidence;
- production provisioning;
- final numeric limits informed by real corpus measurements;
- Cloudflare production cold-start, memory, active-time, and cost evidence.

## Security/privacy posture demonstrated locally

- Sync input is processed in memory only and response cache is disabled.
- No upstream `sentence` or `context` field is exposed in findings.
- Exact `matchedText` is capped at 256 Unicode code points; longer matches carry `matchedTextTruncated: true`, while the fingerprint still uses the full exact match hash so identity does not collapse across different truncated tails.
- Error responses use typed `language-tools/error@1` and do not include input text.
- JSON responses use `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.
- Manual JWT validation is fail-closed when validation configuration is absent.
- `jose` validation is constrained to issuer, audience, expiry, and RS256.
- Cloudflare Access service identity must be service-token-shaped; browser/user identity is rejected. Service-token claims may carry an empty or absent `sub`, covering documented/reported Access token-shape variation, but must not carry user email or a non-empty subject.
- `ctx.access` identity/audience is used as defense-in-depth when present; absence of that optional Worker context does not bypass the authoritative JWT validation.
- Local Access identity simulation is enabled only by `LANGUAGE_TOOLS_LOCAL_ACCESS_SIMULATION=1`, which `scripts/dev.mjs` sets for local development; deployment configuration does not silently carry the simulated identity.

Not yet demonstrated: real Access edge behavior, real service-token rotation, real production observability, remote deployment rollback, production network isolation, and production-shaped custom-domain/DNS behavior.
