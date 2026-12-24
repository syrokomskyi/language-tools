# Isolated dev deployment evidence — 2026-12-24

Status: **isolated development evidence, not production evidence**.

This document records the first real Cloudflare deployment of the Language Tools platform kernel at `https://dev.language.warpgogol.com`. It does not authorize or describe production deployment at `language.warpgogol.com`.

Because this repository is public, the committed document intentionally omits Cloudflare account, zone, Access-application, policy, service-token, operator, and secret-client identifiers. Those non-secret operational identifiers are retained only in local gitignored artifacts and are identified here by SHA-256 hashes.

## Authorization and mutation boundary

The operator explicitly approved isolated-dev provisioning/deployment only. The applied scope was limited to:

- one Cloudflare Access service token for development machine consumers;
- one reusable `non_identity` Access policy;
- one self-hosted Access application for `dev.language.warpgogol.com`;
- the development Worker `language-tools-dev`;
- the development container application `language-tools-languagetool-dev`;
- the development custom hostname and its Cloudflare-managed DNS record.

Not performed:

- production Worker/Container/DNS deployment;
- production `language.warpgogol.com` mutation;
- npm package publication;
- git push;
- legacy local LanguageTool container shutdown or modification;
- Werkstatt or client-site mutation.

## Provisioned Access posture

The product-owned provisioning command created the intended development Access chain:

- service token `language-tools-dev-consumer`, duration `8760h`, tagged `product=language-tools` and `environment=development`;
- reusable policy `language-tools-dev-service-auth` with decision `non_identity` and inclusion of only that service token;
- self-hosted Access application `language-tools-dev` for `dev.language.warpgogol.com`;
- exact `/` public path override for the static landing page;
- protected `/v1/*` behavior through `service_auth_401_redirect` and service-token authentication.

The service-token secret was written only to local gitignored `artifacts/provisioning/dev-service-token.env` with mode `0600`. It was not printed, committed, or copied into evidence documents.

Local state artifacts:

| Artifact                                                         | SHA-256                                                            |
| ---------------------------------------------------------------- | ------------------------------------------------------------------ |
| `artifacts/provisioning/dev-access-state.json`                   | `7998ec2258c18803c2695b53da247b462dfc03eca475ef2fbdc23a5c2d533daf` |
| `artifacts/provisioning/dev-remote-verification-2026-12-24.json` | `5a61c68e30d74b08f79ab9c632e83d8633508666bfc76294547852a7d7837e7d` |

## Deployment facts

Cloudflare control-plane reads after deployment showed:

- Worker deployments: initial version 1 uploaded at `2026-12-24T22:51:12Z`; scale-to-zero hardening version 2 uploaded at `2026-12-24T23:16:26Z`; both source `cf_cli`;
- Worker compatibility date: `2026-12-22`;
- Worker observability: logs and traces enabled, persisted, head sampling `1`, query-string redaction enabled;
- Worker's Access configuration inputs present as deployment-time plain-text values:
  - team domain in the expected `https://<team>.cloudflareaccess.com` shape;
  - the development Access application AUD;
- Durable Object export `LanguageToolBackend` with SQLite storage and container `language-tools-languagetool-dev`;
- custom hostname `dev.language.warpgogol.com` attached to service `language-tools-dev`;
- Cloudflare-managed proxied `AAAA` record `100::` for the custom hostname;
- container scheduling policy `durable_object`.

Cloudflare labels the custom-domain environment as `production`. That is Cloudflare custom-domain terminology for the attached service environment, not the product's logical environment; the logical environment remains isolated development.

## Backend image and instance evidence

The deployed container base image digest was:

```text
sha256:7744f8b456c8df41ff524fb891a11a06710903ee79af298de3314f221f933019
```

This digest matched the locally built product-owned image evidence. The first observed remote container instance had:

- instance name `instance-0`;
- location `fra19`, region `EEUR`;
- configuration 1 vCPU, 6144 MiB memory, 12000 MB disk;
- state `running` after startup;
- start timestamp `2026-12-24T22:54:41Z`.

A later account container-usage read reported one active instance using 1 vCPU and 6144 MiB of configured allocation. That is allocation/usage-inventory evidence, not actual process memory utilization or cost telemetry.

## Edge behavior verification

Direct Cloudflare-edge verification used `curl --resolve` so TLS verification still validated the real `dev.language.warpgogol.com` certificate while bypassing the operator host's broken initial DNS answer. Observed results:

| Request                                                   | Result                                                        |
| --------------------------------------------------------- | ------------------------------------------------------------- |
| `GET /` without credentials                               | `200`, `text/html; charset=utf-8`, static public landing page |
| `GET /v1/health` without credentials                      | `401`, Cloudflare Access HTML denial before the Worker API    |
| `GET /v1/health` with invalid service-token headers       | `401`, Cloudflare Access HTML denial before the Worker API    |
| `GET /v1/health` with the provisioned service token       | `200`, typed `language-tools/health@1`                        |
| `GET /v1/capabilities` with the provisioned service token | `200`, typed `language-tools/capabilities@1`                  |
| `POST /v1/evaluations` with the provisioned service token | `501`, typed `language-tools/error@1`, code `not_implemented` |

Initial authenticated health reported backend mode `standby`. After the first real remote check it reported backend mode `warm`.

Capabilities correctly reported:

- `uk`, `de`, `ru`: `supported`, LanguageTool backend version `6.8`, evidence still `not-run`;
- `uz`: `unsupported` with no grammar/spell/style/punctuation support claimed.

The typed 501 for `/v1/evaluations` is intentional for this slice: the endpoint exists in the v1 contract but asynchronous execution is not implemented yet.

## Real remote check evidence

The first authenticated remote `POST /v1/check` used a small German diagnostic segment after health had reported `standby`.

Observed response facts:

- HTTP `200`;
- coverage status `covered`;
- capability revision `languagetool-6.8+e807fcde.secoverlay-1.segment-atomic-1.no-cache-1`;
- backend instance `instance-0`;
- a real typed finding `UPPERCASE_SENTENCE_START`;
- bounded exact matched text `das`;
- replacement `Das`;
- provenance backend `languagetool`, server version `6.8`;
- subsequent health mode `warm`.

Local measurement artifacts:

| Artifact                                                                                       | SHA-256                                                            |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `artifacts/measurements/language-tools-remote-cold-2026-12-24T225512Z.json`                    | `c2d1152f3c70ba2da4edf6dc39a9a6d3d8020fd90003854caab3e8da338cfe34` |
| `artifacts/measurements/language-tools-remote-warm-2026-12-24T225758Z.json`                    | `02dfe91b33d9053f2d3f733b2b8fee023a75304702bcb118c27721ff9bc88658` |
| `artifacts/measurements/language-tools-remote-concurrency-2026-12-24T230628Z.json`             | `8a4b288ce0e77d59edb5d839abbf0845cb9972ebb90b675100f4d3950bec3365` |
| `artifacts/measurements/language-tools-measurement-2026-12-24T230739-097Z.json`                | `857cfbdb0a0bc032d5a31d9946d925a8277b34b96c58af988f0669d1231af06f` |
| `artifacts/measurements/language-tools-measurement-2026-12-24T231704-078Z.json`                | `51683d71f7c7a6d280d25d1e4df5c4fc86b5ddd5ca5592bea9cb360b32a78c91` |
| `artifacts/measurements/language-tools-remote-scale-zero-2026-12-24T232515Z.json`              | `d868447cd8f600ccab2b457e9580d201ab0ecd93bc76d2a3b5e23d27aec67f6b` |
| `artifacts/measurements/language-tools-remote-container-metrics-2026-12-24T232842Z.json`       | `6188e532cc4e61e97e5134c314ea89066efe086399ed616bab78fda8a34824d6` |
| `artifacts/measurements/language-tools-remote-container-cost-estimate-2026-12-24T233200Z.json` | `7bc4b0b99d5ee417abec50c76acbce39d2b421b77f1e43a3a85a7f6765937b22` |
| `artifacts/measurements/language-tools-remote-observability-2026-12-24T233330Z.json`           | `cd27484c0af8de41e3583d97c013ba4ab10bbb1b18a3cdba026e416081ed0e91` |
| `artifacts/measurements/language-tools-remote-rollback-2026-12-24T233614Z.json`                | `168113ab09544a68dd5adbfde6bc391af92d579bec7396af88f47b437c73b6d6` |

## Latency measurements

### Remote cold-start samples

The first remote cold-start check completed in approximately **31.217 s** end-to-end, with backend-reported time approximately **31.086 s**. It used the initially deployed Worker version and the first remote container instance.

After the scale-to-zero hardening deployment, the typed measurement harness found health in `standby` and measured a controlled cold-start candidate of **32.549 s** end-to-end, with backend-reported time **32.489 s**. Cloudflare's instance inventory already reported the replacement instance as running at `2026-12-24T23:17:06Z`, about two seconds after measurement start; most of the remaining time was therefore container process startup, JVM startup, LanguageTool readiness/provenance verification, and first analysis rather than first-ever image provisioning.

The two subsequent warm checks in that typed cold-start run completed in **3.535 s** and **3.728 s**. These samples are small development measurements, not production percentiles.

### Warm remote small-sample runs

An initial direct-edge warm run used eight sequential authenticated requests. Each request contained one German, one Ukrainian, and one Russian short segment. All eight requests returned HTTP `200` and coverage status `covered`. Its first sample was a 12.929 s outlier; subsequent samples were approximately 2.4–3.8 s.

After normal system DNS resolution started working, the typed measurement harness repeated the warm run without `--resolve`. This run is stronger evidence because every response passed the typed client contract validation:

- 8 measured requests plus one warm-up request;
- all measured requests successful;
- client latency minimum **2.154 s**, p50 **2.260 s**, p95/max **3.327 s**;
- backend-reported latency minimum **2.086 s**, p50 **2.146 s**, p95/max **3.285 s**;
- sequential measured wall time **19.247 s**;
- successful sequential request rate **0.416 requests/s** in this non-throughput-maximizing configuration.

Per-segment backend timings overlap because the Worker analyzes up to two segments concurrently, so summing per-segment timings is not a valid total latency calculation.

### Remote bounded-concurrency probe

A small oversubscription probe sent 12 requests with client concurrency 8. Each request again contained three short segments. Results:

- 2 requests succeeded with HTTP `200` and coverage status `covered`;
- 10 requests failed with HTTP `429` and typed retryable error code `rate_limited`;
- total wall time: **4.734 s**;
- successful request p50: **4.680 s**;
- rate-limited error p50: **161 ms**;
- rate-limited error range: **92–242 ms**.

This demonstrates remote typed fail-fast backpressure under oversubscription. It does not define final production rate limits.

Interpretation limits:

- the corpus is a tiny diagnostic corpus, not a representative Werkstatt corpus;
- the first remote uses of language-specific LanguageTool models can include additional backend warm-up;
- initial container telemetry is collected below, but Durable Object duration and Worker CPU-time have not yet been modeled into cost;
- these numbers must not be used as final production limits or cost projections.

## Provisioning-run anomaly and product hardening

The first apply run created the Access resources, wrote the local service-token artifact, deployed the Worker/Container/custom hostname, and then exited with:

```text
Timed out after 90000ms while waiting for deployed service readiness.
```

Cloudflare evidence shows that the remote container instance started after that 90-second readiness window. However, the readiness probe only required the static `/` landing page and did not invoke the backend container, so late container startup alone cannot explain the timeout. The operator host's router/system resolver initially returned `NOERROR` with zero answers for the new hostname while public and authoritative resolvers returned Cloudflare edge addresses; that local resolution failure is a plausible contributor. Cloudflare edge/custom-hostname propagation delay is also possible. The exact root cause remains unresolved, but later direct-edge access succeeded.

The original script also lost the structured partial-success result when readiness verification threw an exception. This session hardens `scripts/provision-dev.mjs` so verification exceptions are preserved as structured `verification.status=error` evidence, deployment failure skips verification explicitly, and verification/deployment failures set a non-zero exit code without hiding the Access/deployment outcome.

## Scale-to-zero hardening

Reviewing the first remote lifecycle evidence exposed a design defect in the initial implementation: it kept a continuously pending `ctx.container.monitor()` promise for observability. Cloudflare documents that a pending monitor prevents Durable Object eviction for up to 15 minutes, while the container inactivity timeout starts only after the Durable Object becomes inactive. Continuous monitoring therefore undermined the intended measured scale-to-zero posture even though no application work was active.

The hardening deployment removed continuous container monitoring. The container still exposes running/readiness/provenance state through explicit probes, and workload/platform telemetry must come from Cloudflare observability rather than a lifecycle-blocking monitor.

Post-fix observation:

- the typed cold-start measurement's final application activity completed at `2026-12-24T23:17:44Z`;
- the replacement container instance had started at `2026-12-24T23:17:06Z`;
- no further application requests were made while waiting;
- the instance state changed to `stopped` at `2026-12-24T23:25:15Z`;
- live account container usage then reported zero instances, zero vCPU, zero memory, and zero disk allocation;
- elapsed time from last known application activity to stop was **450.741 s**.

The configured container inactivity timeout is 300 s. The additional ~151 s is consistent with Durable Object idle eviction/transition time before the container timeout begins. This is a single isolated-dev observation, not a percentile or billing proof.

## Container memory, CPU, allocation, and cost inputs

Cloudflare GraphQL Analytics data became available after correcting the initial application-id filter shape. The resulting telemetry covers the verification window from `2026-12-24T22:50Z` through `2026-12-24T23:30Z`, including two backend boots, cold/warm/concurrency measurements, idle time, and the post-hardening scale-down.

Workload telemetry:

- maximum observed workload memory: **1.522 GiB**;
- warm/idle workload memory in full sampling buckets: approximately **1.35–1.62 GiB**;
- CPU utilization peaks around **0.93–0.995 vCPU** during JVM/LanguageTool startup and analysis bursts;
- idle CPU utilization in full sampling buckets: approximately **0.002–0.004 vCPU**;
- total workload CPU time in the window: **117.812 vCPU-s**.

Billing-oriented allocation telemetry:

- billing-reported CPU time including the microVM sandbox: **137.610 vCPU-s**;
- provisioned-memory allocation: **173.326 GiB-min** = **2.889 GiB-h** = **10,399.56 GiB-s**;
- provisioned-memory-equivalent active allocation time: **1,733.26 s** = **28.89 min**;
- provisioned-disk allocation: **346.652 GB-min** = **5.778 GB-h**;
- observed transmitted bytes: **83,853** (not treated as verified billed egress in this session).

Using the published Workers Paid marginal rates before monthly included allowances:

| Component | Marginal resource-rate arithmetic |
| --------- | --------------------------------: |
| memory    |                         $0.025999 |
| CPU       |                         $0.002752 |
| disk      |                         $0.001456 |
| total     |                     **$0.030207** |

The same window consumed the following fractions of the published monthly included allowances: memory **11.56%**, CPU **0.61%**, disk **2.89%**. This is an important scale-to-zero control signal: even a short manual verification session can consume a visible share of the included memory allotment when a `standard-2` instance stays up for tens of minutes.

As arithmetic sensitivity rather than a forecast, an always-on `standard-2` container would provision 4,320 GiB-hours of memory and 8,640 GB-hours of disk over 30 days. After the published included allowances, memory alone would cost about **$38.66/month** and disk about **$2.13/month** at the captured marginal rates, before CPU, other Cloudflare services, network, taxes, and plan minimums. This is not a production cost projection; it demonstrates why scale-to-zero is a required product property rather than an optimization.

These figures are not invoices. They exclude Worker/Durable Object/observability charges, account-wide allowance consumption by other workloads, pricing changes, network egress semantics, taxes, and the Workers Paid plan minimum. The window also deliberately includes idle time required to prove scale-down, so it is not a steady-state per-request cost sample.

## Worker observability smoke evidence

Workers Observability queries completed against persisted events for the verification window. The broad service-scoped query returned **858 events**; this count includes Worker invocation, Durable Object `jsrpc`, and platform telemetry rows and must not be interpreted as an HTTP request count.

Grouped invocation-like rows in the same window included:

| Origin  | Status | Count |
| ------- | -----: | ----: |
| `jsrpc` |      0 |    94 |
| `fetch` |    200 |    80 |
| `fetch` |    429 |    10 |
| `fetch` |    404 |     3 |
| `fetch` |    501 |     1 |

A small sample was manually inspected:

- authenticated Worker-side `cookie` headers contained the literal value `REDACTED`;
- authenticated Worker-side `cf-access-jwt-assertion` contained the literal value `REDACTED`;
- `CF-Access-Client-Id` and `CF-Access-Client-Secret` were not present in sampled Worker-side headers;
- sampled events did not contain request bodies or checked text;
- a harmless public probe sent as `/?observability-redaction-probe=harmless-public-value` was persisted with URL `https://dev.language.warpgogol.com/`, with the query string absent;
- sampled events still contained client IP/network/geolocation metadata and user-agent information.

This is a smoke test, not a privacy audit. Before production the product still needs an explicit operational decision about observability access, retention, minimization, and whether client network metadata is acceptable for the intended threat/privacy model.

## Rollback smoke verification

After telemetry collection, the isolated-dev Worker rollback path was exercised through Cloudflare versioned deployments:

1. the original version 1 was redeployed to 100% of traffic in a new deployment created at `2026-12-24T23:36:19Z`;
2. public `GET /` returned HTTP `200` approximately five seconds later;
3. the scale-to-zero-hardened version 2 was redeployed to 100% of traffic in a new deployment created at `2026-12-24T23:36:29Z`;
4. public `GET /` again returned HTTP `200` approximately five seconds later;
5. the final control-plane deployment state showed version 2 at 100%;
6. live container usage after the test remained zero because the test intentionally did not invoke the backend.

This validates the isolated-dev rollback mechanism and service continuity. It is not yet a production rollback runbook: the two versions' public landing responses are byte-identical, so external content cannot distinguish them; control-plane deployment state is the authoritative version evidence for this smoke test. A future hardening step should expose a privacy-safe build/version marker suitable for deployment verification.

## DNS caveat and resolution

At the time of initial verification:

- authoritative Cloudflare nameservers and public resolvers answered for `dev.language.warpgogol.com`;
- the operator host router/system resolver returned an empty `NOERROR` answer;
- `curl`/system resolution initially failed;
- direct-edge access through `curl --resolve` succeeded with valid TLS.

Approximately 15 minutes later the router/system resolver began returning the Cloudflare edge addresses. Normal curl without `--resolve` then returned:

- public `/`: HTTP `200`, remote edge address `2a06:98c1:3121::3`;
- authenticated `/v1/health`: HTTP `200`, backend mode `warm`;
- typed measurement harness: successful authenticated contract-validated requests through normal system resolution.

The initial behavior is therefore consistent with temporary negative/empty DNS caching on the operator-host path. The early direct-edge evidence remains valid because `--resolve` only selected the edge IP; the URL hostname, SNI, certificate validation, Access enforcement, and Worker API behavior remained those of `dev.language.warpgogol.com`.

## Demonstrated in this slice

- Real Cloudflare Access service-token edge enforcement for `/v1/*`.
- Public exact `/` landing behavior.
- Real custom hostname and Cloudflare-managed DNS attachment.
- Real Worker + SQLite Durable Object + Cloudflare Container deployment.
- Real remote LanguageTool 6.8 analysis and mixed-language capability reporting.
- Remote standby-to-warm backend transition.
- One post-fix remote scale-to-zero transition with live usage returning to zero.
- Initial remote cold-start, warm latency, and bounded-concurrency input evidence.
- Initial remote workload-memory, CPU, provisioned-allocation, and marginal container-cost input evidence.
- Workers Observability smoke evidence, including redaction behavior for sampled sensitive headers and query strings.
- Isolated-dev Worker rollback/redeploy mechanism and service continuity.
- Safe local handling of the service-token secret.

## Still not demonstrated

- Production numeric capacity/rate/cost thresholds derived from representative Werkstatt corpora.
- Worker CPU-time and Durable Object duration cost modeling.
- A full privacy/access/retention audit of operational observability metadata.
- A production rollback runbook with externally visible privacy-safe version markers.
- Production provisioning/deployment.
- Async evaluations, D1/R2 retention, tenant cache artifacts, editorial policy, baseline diffing, golden corpus, and private conformance.
