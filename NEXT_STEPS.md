# Next steps

The current product state and verification commands are in `README.md`. Point-in-time local evidence is in `docs/evidence/platform-kernel-2026-12-24.md`; isolated-dev remote evidence is in `docs/evidence/remote-dev-2026-12-24.md`.

Phase 1 isolated-dev status:

- Access service token/policy/application are provisioned for `dev.language.warpgogol.com`;
- the dev Worker, Durable Object, Container application, custom hostname, and Cloudflare-managed DNS record are deployed;
- public `/`, protected unauthenticated `/v1`, authenticated health/capabilities, typed 501 evaluations behavior, a real remote `/v1/check`, normal system-resolution access, standby-to-warm transition, and one post-hardening scale-to-zero transition are verified;
- first remote cold-start, warm latency, bounded-concurrency, workload-memory/CPU, provisioned-allocation, marginal-cost-input, Workers Observability, and rollback smoke evidence are recorded, but they remain small diagnostic samples rather than production measurements.

Immediate Phase 1/2 boundary work:

1. derive representative Werkstatt corpus measurements, production numeric capacity/rate/cost thresholds, Worker/Durable Object cost modeling, and an operational observability privacy/access/retention decision;
2. add a privacy-safe build/version marker suitable for external deployment/rollback verification before production;
3. only after that evidence, start Phase 2 async evaluations, encrypted retention lifecycle, cache artifacts, editorial policy, and baseline diffing.

Do not follow the original generic Forge bootstrap instructions in this repository; the product is already governed as a managed product from the Warpgogol business control plane.

Do not provision or deploy production `language.warpgogol.com` without a separate deliberate operator approval. Do not stop or alter the legacy local LanguageTool container before migration cutover approval.
