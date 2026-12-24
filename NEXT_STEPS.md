# Next steps

The current product state and verification commands are in `README.md`; point-in-time platform-kernel evidence is in `docs/evidence/platform-kernel-2026-12-24.md`.

Immediate Phase 1 remainder:

1. obtain deliberate operator approval and Cloudflare authentication;
2. run `pnpm provision:dev -- --apply` for the isolated dev environment;
3. verify public `/`, unauthenticated `/v1` denial, and service-token-authenticated `/v1` behavior at `dev.language.warpgogol.com`;
4. record remote cold-start, memory, active-time, concurrency, and cost evidence before finalizing numeric limits;
5. only after that evidence, start Phase 2 async evaluations, encrypted retention lifecycle, cache artifacts, editorial policy, and baseline diffing.

Do not follow the original generic Forge bootstrap instructions in this repository; the product is already governed as a managed product from the Warpgogol business control plane.
