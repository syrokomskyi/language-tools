# Operator production policy decisions — 2026-12-26

Status: **operator-approved adoption-policy decisions; not production deployment, production-traffic validation, npm publication, or consumer cutover.**

This document records the four consolidated production-policy decisions accepted by the operator on 2026-12-26 with the answer «принять рекомендации 1–4» after the Language Tools production-readiness closure report.

## Boundary

- No production or isolated-development Cloudflare resource was mutated by this decision record.
- Werkstatt, client sites, npm publication, git publication, dp7, and the legacy local LanguageTool container/image remain untouched.
- These decisions do not authorize authoritative consumer cutover by themselves.
- Final numeric production frequency/cost/capacity/abuse thresholds still require production-shadow measurement and a versioned policy revision.
- Werkstatt-specific shadow evidence is still required; the reference shadow probe does not become consumer migration evidence.

## 1. Production observability posture

Decision: use a staged balanced observability posture.

Initial adoption-window posture:

- Workers logs enabled, persisted, invocation logs enabled, head sampling `1`;
- Workers traces enabled, persisted, head sampling `1` for the bounded initial adoption window;
- query-string redaction enabled;
- no external log/trace export destinations initially;
- observability access uses scoped `Metadata Read-Only` on the production Worker for people or agents that need debugging access; deployment credentials remain separate and do not receive broad account observability access by default.

Post-initial-window direction:

- keep persisted logs at head sampling `1` unless measured volume/cost proves that too expensive;
- reduce persisted traces toward head sampling `0.1`, or revise that target using measured production volume, cost, and incident-response evidence;
- do not add external export without a separate retention/access decision.

The initial adoption window begins with production-shadow/consumer use after the current-source production refresh and ends at an explicit post-window operational review. The operator accepts the documented seven-day Workers Observability platform retention and the bounded metadata exposure of client IP, user-agent, network/geolocation, TLS fingerprint, request/trace/workflow/Durable Object/evaluation identifiers, trace error strings, and documented automatic trace-span classes for that initial window. This acceptance does not assert that those surfaces contain checked plaintext; the 2026-12-26 isolated-dev probe found zero controlled plaintext/canary/tenant/query-token/secret hits on scanned public surfaces.

## 2. Rollback posture

Decision: use consumer-first rollback with operator ownership and pre-authorized mechanical execution under objective triggers.

- Accountable owner: the operator.
- Execution: an operator-directed agent may perform the mechanical rollback when a listed objective trigger matches and privacy-safe evidence capture has started; no additional routine approval is required for that predefined execution.
- First rollback layer after authoritative cutover: consumer-side rollback, restoring Werkstatt to its previous authoritative language-check path while that path is operationally supported.
- Service-version rollback: only when the incident is tied to a Worker deployment regression and the target version is compatible with current D1 migrations, secrets, Durable Object/container shape, and Access posture.
- No destructive data rollback: D1 rows, R2 objects, evidence artifacts, cache objects, and migration history are not deleted or rewound as routine rollback.
- Cloudflare deployment safety checks are not bypassed merely for urgency. Any bypass requires fresh explicit operator approval after compatibility is understood.
- The legacy path is a temporary rollback bridge, not a permanent second authority. Every rollback creates a remediation or re-cutover plan.

Initial triggers and timeboxes:

| Trigger                                                                                                                                                          | Initial required response                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Confirmed privacy or evidence-integrity event                                                                                                                    | stop authoritative/shadow consumer traffic immediately; capture evidence within 10 minutes; consumer rollback within 15 minutes |
| Three consecutive authenticated health/probe failures over 15 minutes, or sustained typed `503`, `backend_unavailable`, or `metering_unavailable` for 15 minutes | consumer rollback within 15 minutes                                                                                             |
| Reproducible service-caused coverage violation or operator-confirmed editorial regression                                                                        | consumer rollback within 15 minutes after confirmation                                                                          |
| Runaway cost, container, or retry loop                                                                                                                           | stop consumer traffic first, then diagnose cost/container evidence; service rollback only if tied to the deploy regression      |

A service-version rollback, when applicable, has a 30-minute execution target after the decision. Post-rollback review is due within 24 hours. These triggers are the initial first-Werkstatt/warpgogol posture, not a final cross-tenant incident doctrine. The exact Werkstatt switch implementation and rehearsal remain future consumer-side work.

## 3. Fail-closed metering availability posture

Decision: keep interactive metering fail-closed through production shadow and the initial authoritative cutover.

If required metering migration/schema state or writes are unavailable, `/v1/check` must return typed retryable `503 metering_unavailable` rather than execute or return unmetered analysis. A successful response must not be returned when its completion metering write failed. This preserves measurement integrity exactly during the period used to choose final frequency/cost thresholds.

The posture may be revisited only after measured production availability incidents and an explicit versioned policy revision. It must not be weakened merely to reduce visible errors.

## 4. Consolidated shadow-diff disposition

Decision: use a class-split disposition, not blanket acceptance and not blanket permanent blocking.

Accepted in principle as intentional product semantics, subject to Werkstatt-specific shadow reproduction:

- `268` expected semantic diffs in the reference evidence: `173` segment-atomic sentence-context diffs, `88` segment-atomic punctuation-context diffs, and `7` Ukrainian spelling-standard diffs;
- `259` foreign-island coverage deltas, meaning foreign-language islands are honestly uncovered rather than pretend-checked as surrounding-page language;
- `147` `legacy-ignoreword-covered` migration exceptions may be retired as redundant because the migrated editorial policy already covers them as exact `allowTerms`.

Still gated and not silently accepted:

- `37` `legacy-positional-identity-unresolved` differences;
- `55` `positional-baseline-collision` exceptions;
- `94` `matched-text-absent` exceptions;
- `25` `segment-not-found` exceptions;
- `299` `backend-no-longer-reports` exceptions, especially the dominant `DE_CASE` group, until targeted sample/regression review proves whether they are eliminated page-join false positives, accepted backend/semantic changes, or real editorial regressions.

This decision approves the disposition framework and the safe classes in principle. It does not close the gated classes, does not implement semantic release diffing, and does not authorize authoritative cutover.

## Evidence references

- `docs/evidence/observability-privacy-2026-12-26.md` — bounded observability privacy/access/retention evidence.
- `docs/evidence/interactive-metering-2026-12-26.md` — fail-closed measurement-only interactive metering evidence.
- `docs/evidence/shadow-migration-2026-12-26.md` — reference shadow reconciliation and migration-exception evidence.
- `docs/evidence/production-readiness-closure-2026-12-26.md` — readiness-closure machinery and validation evidence.
- `docs/runbooks/production-rollback.md` — operational rollback procedure updated for this posture.
- `docs/runbooks/production-operations.md` — operational production doctrine updated for this posture.
