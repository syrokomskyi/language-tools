# Architecture DNA

This document records the stable architectural invariants ("DNA") for the Language Tools product. Each item is a machine-readable anchor that RFCs and validation commands reference by id. Agents MUST NOT delete or renumber items; add new entries only at the bottom.

---

## DNA-1 · Tenant-safe opaque evaluation boundary

Consumer-supplied document and unit identities are opaque to Language Tools. Evaluation, cache, artifacts, and evidence are isolated by tenant scope, and the service must not infer producer layout, routes, DOM structure, or business meaning from opaque identifiers. Foundational invariant adopted from the confirmed Language Tools product design.

## DNA-2 · Deterministic semantic-unit-atomic evaluation

A finding for a semantic text unit must not depend on batch composition, chunking, ordering, concurrency, or cache state. Chunking and caching are execution optimizations only and must preserve the same canonical per-unit findings. This is the semantic-unit continuation of the confirmed segment-atomic product invariant; “segment” in historical evidence means the predecessor transport unit.

## DNA-3 · Plaintext-minimized durable evidence

Durable service state, workflow metadata, logs, artifacts, and public evidence are plaintext-minimized by default. Checked input text is ephemeral or encrypted with bounded retention; only contract-permitted bounded matched substrings, digests, counts, coordinates, and typed metadata may persist. Foundational invariant adopted from the confirmed Language Tools product design.
