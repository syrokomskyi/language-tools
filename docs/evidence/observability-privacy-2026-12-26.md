# Observability privacy/access/retention evidence — 2026-12-26

Status: **isolated-dev observability evidence; input for an explicit operator policy decision, not that decision.**

This document records a bounded mechanical inventory of the privacy-relevant metadata that Workers Observability persists for the isolated-development Worker, plus exact-substring proof that controlled plaintext canaries, synthetic tenant identifiers, query-string tokens, Access credentials, and encryption secrets did not appear in the scanned public observability surfaces.

## Boundary

- Environment mutated remotely: isolated development only at `dev.language.warpgogol.com`.
- Production was not deployed or mutated in this lane.
- Werkstatt, client sites, npm publication, git push, and the legacy local LanguageTool container were not mutated.
- The probe created one synthetic public landing request with a query-string token, authenticated health traffic, one synthetic diagnostic `/v1/check`, and one small synthetic async evaluation.
- Evidence artifacts under `artifacts/measurements/` are ignored local evidence with mode `0600`. They contain counts, digests, schema facts, synthetic evaluation/probe identifiers, and API statistics, but no raw observability payloads, header values, checked text, Access secret, or encryption-key value.
- Exact-substring scanning is a high-sensitivity control for the generated needles, not a complete semantic privacy audit.

## Product and platform facts

The current Worker configuration enables Workers Observability with:

```text
redactQueryString: true
logs:   enabled, persist, invocationLogs
traces: enabled, persist
sampling: default head sampling (1 = every invocation)
```

Relevant Cloudflare documentation facts:

- Workers logs and traces are retained for seven days in the shared observability service: [Query Builder](https://developers.cloudflare.com/workers/observability/query-builder/).
- `redact_query_string` removes query strings from request URLs in both logs and traces; `logs.persist` and `traces.persist` control whether telemetry is stored in Cloudflare: [Wrangler/Worker configuration](https://developers.cloudflare.com/workers/wrangler/configuration/).
- Automatic tracing requires no application code and documents privacy-relevant span attributes, including URL path/full URL, user-agent data, ASN/geolocation data on fetch-handler spans, D1 `db.query.text`, and R2 `cloudflare.r2.request.key`: [spans and attributes](https://developers.cloudflare.com/workers/observability/traces/spans-and-attributes/).
- Workers Metadata Read-Only can view observability data such as metrics, logs, and traces, but not script source or secret values: [Workers roles and permissions](https://developers.cloudflare.com/workers/authorization/workers/). Cloudflare also documents account-scoped Observability Read/Write permissions. The telemetry API endpoint is account-scoped; the probe therefore filters every query to `language-tools-dev`.

Access minimization was **not** mechanically proven: the available operator credentials are allowed to query the account telemetry API, and this lane did not create or test a restricted member/token. Access-role selection remains an operator decision input.

Retention was not independently re-measured by waiting seven days. The retention fact above is documentation-derived. Seven-day platform retention is shorter than the product's maximum 30-day operational-log retention posture, but whether that loss of retention is acceptable operationally remains an operator decision.

## Implementation facts relevant to trace-span risk

The public telemetry `events`, `values`, `traces`, and `trace-summaries` query views do not expose detailed automatic span attributes. In particular, they did not enumerate D1 `db.query.text` or R2 `cloudflare.r2.request.key` values. Those classes therefore could not be scanned directly through the public query API.

Source inspection at this revision reduces, but does not eliminate, that uncertainty:

- all 22 current `EVALUATION_DB.prepare` call sites use `.bind(...)`; there are no current `EVALUATION_DB.exec` or `EVALUATION_DB.batch` call sites. Documented D1 `db.query.text` is therefore expected to contain parameterized SQL shapes rather than plaintext or tenant bind values;
- R2 object keys necessarily contain operational identifiers: evaluation ids in ephemeral input/result keys, random one-shot artifact ids in input artifact keys, tenant digests in cache keys, and keyed cache content digests. They do not contain plaintext by construction, but documented automatic R2 spans may persist those keys.

This is the main unresolved technical visibility boundary. An operator policy that enables persisted tracing must accept the documented span-attribute classes even though the public query API cannot enumerate them in detail.

## Probe implementation

New command:

```text
pnpm probe:observability-privacy -- \
  --mode remote \
  --base-url https://dev.language.warpgogol.com \
  --output artifacts/measurements/observability-privacy-probe.json \
  --allow-remote-mutation
```

The probe:

1. refuses any non-isolated hostname and requires explicit `--allow-remote-mutation`;
2. generates unique synthetic plaintext canaries, a unique query-string token, and unique synthetic tenant identifiers;
3. proves positive control by exact-scanning the generated sync/evaluation request bodies before sending them;
4. waits until controlled fetch, check, evaluation, workflow, jsrpc, trace-list, and trace-summary surfaces are visible in ingestion;
5. scans raw telemetry responses in memory for full plaintext, form-encoded plaintext, short canary tokens, tenant identifiers, query tokens, Access client id/secret, input KEK, and cache key;
6. builds a bounded inventory of persisted field/header/cf/trace classes without recording their values;
7. uses the telemetry values endpoint for targeted redaction and metadata checks without printing values;
8. writes only counters, digests, lengths, schema facts, and public deployment/evaluation identifiers.

## Final isolated-dev result

Final run:

```text
measured at:   2026-12-26T00:56:51.514Z
window:        2026-12-26T00:55:47.703Z .. 2026-12-26T00:56:35.217Z
evaluation:    eval_54da0987-c7c1-425f-aa64-f7ca45891207
terminal:      succeeded
ingestion:     attempt 2, all required surfaces visible
outcome:       pass
```

Positive controls:

```text
sync request body:       exact plaintext hit 1, canary-token hit 1
evaluation request body: exact plaintext hit 1, canary-token hit 1
```

Observability scans:

| Surface                           | Entries | Raw bytes scanned | Plaintext | Form-encoded | Canary token | Tenant | Query token | Secrets |
| --------------------------------- | ------- | ----------------- | --------- | ------------ | ------------ | ------ | ----------- | ------- |
| invocation-log `events`           | 17      | 79,337            | 0         | 0            | 0            | 0      | 0           | 0       |
| `traces` list                     | 14      | 7,544             | 0         | 0            | 0            | 0      | 0           | 0       |
| slow-trace `trace-summaries`      | 14      | 6,973             | 0         | 0            | 0            | 0      | 0           | 0       |
| targeted telemetry `values` audit | 8 keys  | bounded per key   | 0         | 0            | 0            | 0      | 0           | 0       |

The two trace error strings present in the final window were reclassified without printing them: both were exactly the platform/R2 missing-key error class, maximum length 33, with zero canary-token and tenant hits. Their presence still proves that trace error strings are persisted operational metadata.

## Persisted metadata inventory

### Request identity and network metadata

Across 13 fetch invocation events with request data:

```text
client IP header present:       13/13
x-real-ip header present:       13/13
user-agent header present:      13/13
country/city/postal code:       13/13 each
latitude/longitude/timezone:    13/13 each
ASN/AS organization/colo:       13/13 each
TLS cipher:                     13/13
TLS client ciphers SHA1:        13/13
TLS client extensions SHA1:     13/13
TLS key-exchange group:         13/13
TLS client hello length:        13/13
```

Targeted values confirmed at least one distinct non-empty persisted value for:

```text
cf-connecting-ip
x-real-ip
user-agent
```

No actual IP, user-agent, geography, or TLS value is recorded in the probe report.

### Routing and identifiers

Across the same fetch invocation events:

```text
request URL/path present:              13/13
request URLs containing query delimiter: 0
request URL values containing query token: 0
events containing the evaluation id:      10
trace root transactions containing evaluation id: 9
trace root transactions containing query delimiter: 0
```

Evaluation ids persist in request URL/path/message/trigger metadata and in workflow instance identity. This is operational metadata, but it is also tenant-correlatable identifier metadata.

Other persisted identifiers in the controlled window included:

```text
metadata event ids:       17/17 events
request ids:              17/17 events
trace ids:                17/17 events
ray ids:                  13 fetch events
span ids:                  3 jsrpc events
script version ids:       17/17 events
durable object ids:        3 jsrpc events
workflow instance ids:     1 workflow event
workflow evaluation ids:   1 workflow event
```

Trace inventory:

```text
traces scanned:        14
trace id entries:      14
spans total:           112
spans per trace:       min 1, max 44
root span names:       GET 11, POST 2, jsrpc 1
error-carrying traces: 2
error strings:         2
```

### Header redaction and Access credential visibility

Across authenticated fetch events:

```text
cookie header:                  12 present, 12 REDACTED, 0 unredacted
cf-access-jwt-assertion header: 12 present, 12 REDACTED, 0 unredacted
CF-Access-Client-Id header:      0 present
CF-Access-Client-Secret header:  0 present
```

Targeted values independently returned only the literal `REDACTED` for cookie and Access JWT values, zero distinct values for the Access client id/secret header keys, and zero secret hits in every targeted scan.

### Invocation coverage

The final ingestion snapshot included:

```text
fetch events:    13
jsrpc events:     3
workflow events:  1
truncated events: 0
```

The workflow event carried the workflow name, workflow instance id, RPC method names/counts, script version id, timing, and outcome. The jsrpc events carried Durable Object instance identifiers and RPC method names. Method/workflow names were counted in the report but are not privacy-sensitive content.

## Interpretation

Mechanically proven for the controlled isolated-dev window:

1. Controlled plaintext, short canary tokens, synthetic tenant identifiers, query-string tokens, Access credentials, input KEK, and cache key did not persist in the scanned public observability surfaces.
2. Query-string redaction worked in both invocation-log URLs and trace root transaction names for the controlled landing request.
3. Platform redaction worked for cookie and Access JWT headers.
4. Access service-token credentials did not reach persisted Worker invocation header metadata.
5. Privacy-relevant operational metadata **does persist**: client IPs, user agents, geolocation down to city/postcode/latitude/longitude/timezone, ASN/organization, TLS client fingerprints, request/trace/ray/script/Durable Object/workflow identifiers, evaluation ids in URL paths and workflow instance identity, RPC method names, trace error strings, and timing/outcome data.
6. Tracing is broad: the small controlled run produced 14 traces and 112 spans, up to 44 spans in one trace.

Not mechanically proven:

1. Detailed automatic span attributes are not enumerable through the public telemetry query API. Documentation says D1 `db.query.text` and R2 object keys are captured; the operator decision must account for that documented behavior.
2. Account/member/API-token least-privilege access to observability data was not tested with a restricted principal.
3. Platform-side seven-day retention was not independently re-measured.
4. This was a controlled synthetic traffic window, not a semantic audit of every possible future application log or error message.

## Evidence artifact

| Artifact                                                                 | SHA-256                                                            |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `artifacts/measurements/observability-privacy-probe-20261226t0056z.json` | `c4a56b6ad7e2348904530d07aa2ab7d9e731575b61aa647bbbf77a71bbf0fef4` |

The artifact has mode `0600` and schema `language-tools/observability-privacy-probe@1`.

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

## Operator decision inputs

The remaining policy decision is not whether plaintext currently leaks in the scanned public surfaces — it did not for this controlled proof — but whether the following persisted metadata classes are acceptable before consumer cutover:

- client IP and precise network/geolocation metadata;
- TLS client fingerprint metadata;
- user-agent metadata;
- evaluation/request/trace/workflow/Durable Object correlation identifiers;
- evaluation ids in URL paths and workflow instance identity;
- trace error strings;
- documented detailed span attributes that the public query API cannot enumerate, especially R2 object keys and parameterized D1 query text;
- account-scoped observability access roles and the separation between Workers Metadata Read-Only and broader Observability permissions;
- seven-day platform retention versus the product's maximum 30-day operational-log posture.

Possible operator postures include accepting these classes, disabling or reducing persisted traces in production, reducing sampling, exporting instead of persisting telemetry, restricting observability roles, or a combination. This lane does not choose among them.
