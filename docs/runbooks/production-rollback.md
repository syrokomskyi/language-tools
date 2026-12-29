# Production rollback runbook

Status: **operator-approved initial rollback policy**. The mechanical Worker rollback path has been smoke-tested in isolated dev. The Werkstatt-side consumer switch, production rehearsal, and post-cutover execution proof remain future adoption work; this document does not authorize improvising them during an incident.

## Operator-approved rollback posture

- Accountable owner: the operator.
- Execution: an operator-directed agent may perform the predefined mechanical rollback when an objective trigger below matches and privacy-safe evidence capture has started. No additional routine approval is required for that predefined execution.
- First rollback layer after authoritative cutover: consumer-side rollback, restoring Werkstatt to its previous authoritative language-check path while that path is operationally supported.
- Service-version rollback: only when the incident is tied to a Worker deployment regression and the target version is compatible with current D1 migrations, secrets, Durable Object/container shape, and Access posture.
- No destructive data rollback: D1 rows, R2 objects, evidence artifacts, cache objects, and migration history are not deleted or rewound as routine rollback.
- Cloudflare deployment safety checks are not bypassed merely for urgency. Any bypass requires fresh explicit operator approval after compatibility is understood.
- The legacy path is a temporary rollback bridge, not a permanent second authority. Every rollback creates a remediation or re-cutover plan.
- Evidence retention and post-rollback review are mandatory: capture privacy-safe facts first, preserve operational evidence, and complete the review within 24 hours.

## Objective triggers and initial timeboxes

| Trigger                                                                                                                                                          | Required initial response                                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Confirmed privacy or evidence-integrity event                                                                                                                    | stop authoritative/shadow consumer traffic immediately; capture evidence within 10 minutes; complete consumer rollback within 15 minutes |
| Three consecutive authenticated health/probe failures over 15 minutes, or sustained typed `503`, `backend_unavailable`, or `metering_unavailable` for 15 minutes | complete consumer rollback within 15 minutes                                                                                             |
| Reproducible service-caused coverage violation or operator-confirmed editorial regression                                                                        | complete consumer rollback within 15 minutes after confirmation                                                                          |
| Runaway cost, container, or retry loop                                                                                                                           | stop consumer traffic first, then diagnose cost/container evidence; use service rollback only if tied to the deploy regression           |

A service-version rollback, when applicable, has a 30-minute execution target after the decision. These triggers are the initial first-Werkstatt/warpgogol posture, not a final cross-tenant incident doctrine. Production-shadow evidence may tighten them through an explicit policy revision.

## Current pre-cutover rollback posture

Before authoritative Werkstatt cutover, the legacy path remains the consumer-authoritative path. The safest rollback is therefore normally:

1. stop or disable the shadow/new-path traffic at the consumer;
2. keep or restore the legacy path as authoritative;
3. preserve Language Tools production state and evidence for diagnosis;
4. do not decommission, delete, or mutate the legacy container/image as part of rollback.

Language Tools production infrastructure may remain deployed while carrying no authoritative consumer traffic. Its continued deployment is not itself proof of consumer cutover.

## Rollback evidence to capture first

Before changing production state, capture privacy-safe facts:

- current time and incident/trigger summary;
- production Worker name and hostname;
- current Worker deployment id and version ids from Cloudflare control-plane output;
- authenticated `GET /v1/health` response, especially `productRevision` and backend status/mode;
- relevant typed error codes, especially `429`, `503`, `metering_unavailable`, `backend_unavailable`, or `workflow_unavailable`;
- recent evaluation ids only as operational identifiers, never checked text or secret values;
- whether any evaluation is queued/running and whether rollback could strand it;
- relevant Access application/policy/token ids, without client secrets.

Do not copy observability payloads wholesale into incident evidence. Record counts, ids, digests, statuses, and typed error classes.

## Mechanical Worker version rollback

Cloudflare Worker deployments are versioned. The isolated-dev smoke evidence showed that an older version can be redeployed to 100% of traffic and service continuity preserved.

The mechanical shape is:

```sh
pnpm --dir packages/worker exec cf workers deployments list --worker language-tools
pnpm --dir packages/worker exec cf workers deployments create \
  --worker language-tools \
  --strategy percentage \
  --versions '[{"version_id":"<previous-version-id>","percentage":100}]' \
  --dry-run
```

After reviewing the dry-run, repeat the deployment creation without `--dry-run`. Then verify:

1. Cloudflare deployment state shows the intended version at 100%;
2. public `GET /` returns HTTP 200;
3. unauthenticated `GET /v1/health` is rejected by Access;
4. authenticated `GET /v1/health` returns HTTP 200 and `productRevision` matching the intended version id;
5. a small synthetic authenticated capability/check probe behaves as expected when the rollback decision permits backend use.

Do not use `--bypass-deployment-checks` merely because rollback is urgent. Secret, Durable Object, Container, or migration incompatibility must be understood first. Any bypass is a fresh explicit operator-approval case.

## Migration and data compatibility rules

- D1 migrations are forward-only operational history. Never roll back production data by deleting tables, rows, objects, or evidence as part of a routine Worker rollback.
- Additive migrations may remain in place when rolling back to a compatible older Worker version.
- `0002_interactive_check_metering.sql` is additive. Its presence does not require the older infrastructure-only production Worker to use the metering table, but any metering-dependent Worker deployment must happen only after that migration is applied.
- `0003_semantic_unit_counts.sql` renames operational count metadata and adds excluded-unit counters. A Worker build that expects semantic-unit metadata must never be rolled back across that migration boundary unless compatibility has been explicitly verified; the migration itself remains forward-only operational history.
- If the target rollback version cannot tolerate the current migration state, stop. That is a deployment-compatibility incident requiring explicit operator decision, not a reason to mutate production data destructively.
- R2 evidence artifacts are immutable evidence and are never rewritten as part of rollback.
- Cache artifacts may become unreachable after a semantic rollback. They are subject to the conservative orphan lifecycle; do not manually delete unknown cache objects during incident rollback.

## Access and consumer-credential rollback

If the incident concerns a consumer credential rather than Worker code:

1. disable or remove only the affected consumer credential according to `docs/runbooks/service-token-rotation.md`;
2. preserve unrelated consumer tokens and the product bootstrap/provisioning token;
3. verify that the affected credential no longer authenticates while a known-good credential still does;
4. record token/client ids and timestamps, never client secrets.

Do not use broad policy reconciliation as an incident reflex. Review the desired exact policy first. The provisioning implementation preserves compliant consumer tokens only after explicit/existing policy authorization, but reconciliation is still a deliberate control-plane mutation.

## Consumer rollback after authoritative cutover

After authoritative Werkstatt cutover, consumer rollback means restoring Werkstatt to its previous authoritative language-check path while that path still exists and is operationally supported. The exact consumer switch and verification steps belong to the Werkstatt cutover runbook. Language Tools must not mutate Werkstatt or the legacy container as part of its own rollback mechanics.

## Completion checklist

A rollback is complete only when all applicable items are true:

- consumer authoritative traffic is on the intended path;
- the intended Worker version is at 100% if a Worker rollback was performed;
- authenticated health and any approved smoke probes pass;
- no active evaluation is unknowingly stranded;
- evidence facts are recorded without plaintext or secrets;
- the incident is classified as consumer-only, service-version, Access/credential, migration-compatibility, backend/container, privacy/evidence-integrity, editorial, cost/runaway, or platform;
- follow-up work is explicit, including whether the rolled-forward version may be re-deployed and how re-cutover will be proven.
