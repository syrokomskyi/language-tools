/*
<MODULE_CONTRACT>
<purpose>
RFC-0001 canonical plaintext-free excluded-unit accounting. Producers use these
helpers to compute per-document exclusion digests; Language Tools uses the same
helpers for deterministic aggregate evidence so no side maintains a divergent
mirror of the canonicalization contract.
</purpose>
<non-goals>
  <item>Do not interpret producer-owned unitKind or exclusionClass values.</item>
  <item>Do not persist or transmit excluded plaintext; plaintext exists only at the producer-side helper input boundary.</item>
  <item>Do not validate natural-language evaluation units; schemas.ts owns evaluated-unit validation.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0001: introduce canonical semantic-unit exclusion accounting helpers</item>
</CHANGE_SUMMARY>
*/

import { z } from "zod";
import { canonicalJson, sha256Hex } from "./crypto.js";
import {
  exclusionClassSchema,
  languageCodeSchema,
  opaqueIdSchema,
  unitKindSchema,
  type AggregateExcludedUnitsAccounting,
  type ExcludedUnitsAccounting,
} from "./schemas.js";

export const EXCLUDED_UNITS_AGGREGATION_SCHEMA = "language-tools/excluded-units-aggregation@1";

export const excludedUnitPlaintextInputSchema = z.strictObject({
  documentId: opaqueIdSchema,
  unitId: opaqueIdSchema,
  unitKind: unitKindSchema,
  exclusionClass: exclusionClassSchema,
  lang: languageCodeSchema,
  text: z.string().min(1),
});

export type ExcludedUnitPlaintextInput = z.infer<typeof excludedUnitPlaintextInputSchema>;

export type CanonicalExcludedUnitEntry = {
  documentId: string;
  unitId: string;
  unitKind: string;
  exclusionClass: string;
  lang: string;
  textDigest: string;
};

function compareCodeUnitStrings(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

function compareCanonicalEntries(
  left: CanonicalExcludedUnitEntry,
  right: CanonicalExcludedUnitEntry,
): number {
  return (
    compareCodeUnitStrings(left.documentId, right.documentId) ||
    compareCodeUnitStrings(left.unitId, right.unitId) ||
    compareCodeUnitStrings(left.exclusionClass, right.exclusionClass)
  );
}

async function digestCanonicalEntries(entries: readonly CanonicalExcludedUnitEntry[]) {
  return `sha256:${await sha256Hex(canonicalJson(entries))}`;
}

export async function canonicalExcludedUnitEntry(
  input: ExcludedUnitPlaintextInput,
): Promise<CanonicalExcludedUnitEntry> {
  const parsed = excludedUnitPlaintextInputSchema.parse(input);
  return {
    documentId: parsed.documentId,
    unitId: parsed.unitId,
    unitKind: parsed.unitKind,
    exclusionClass: parsed.exclusionClass,
    lang: parsed.lang,
    textDigest: `sha256:${await sha256Hex(parsed.text)}`,
  };
}

/**
 * Canonical entries are sorted by `(documentId, unitId, exclusionClass)` using
 * JS code-unit ordering. `unitId` is unique within a document, so this ordering
 * is total for valid producer input and does not depend on document order.
 */
export async function canonicalExcludedUnitEntries(
  inputs: readonly ExcludedUnitPlaintextInput[],
): Promise<CanonicalExcludedUnitEntry[]> {
  const entries = await Promise.all(inputs.map((input) => canonicalExcludedUnitEntry(input)));
  const seen = new Set<string>();
  for (const entry of entries) {
    const key = `${entry.documentId}\u001f${entry.unitId}`;
    if (seen.has(key)) {
      throw new Error("excluded unitId must be unique within a document");
    }
    seen.add(key);
  }
  return entries.sort(compareCanonicalEntries);
}

/** Compute the exact per-document plaintext-free accounting shape carried by input-bundle@2. */
export async function computeExcludedUnitsAccounting(
  inputs: readonly ExcludedUnitPlaintextInput[],
): Promise<ExcludedUnitsAccounting> {
  const entries = await canonicalExcludedUnitEntries(inputs);
  if (entries.length === 0) {
    throw new Error("excludedUnits accounting requires at least one excluded unit");
  }
  const byClass = new Map<string, CanonicalExcludedUnitEntry[]>();
  for (const entry of entries) {
    const classEntries = byClass.get(entry.exclusionClass) ?? [];
    classEntries.push(entry);
    byClass.set(entry.exclusionClass, classEntries);
  }
  const classes = await Promise.all(
    [...byClass.entries()]
      .sort(([left], [right]) => compareCodeUnitStrings(left, right))
      .map(async ([exclusionClass, classEntries]) => ({
        exclusionClass,
        count: classEntries.length,
        digest: await digestCanonicalEntries(classEntries),
      })),
  );
  return {
    count: entries.length,
    digest: await digestCanonicalEntries(entries),
    classes,
  };
}

/**
 * Derive bundle/evidence totals from per-document accounting. The aggregate
 * digest is over canonical JSON of the sorted document accounting objects; it
 * is intentionally a digest of validated plaintext-free accounting, not a
 * second independently mutable claim about excluded inventory.
 */
export async function aggregateExcludedUnitsAccounting(
  documents: readonly {
    documentId: string;
    excludedUnits?: ExcludedUnitsAccounting | undefined;
  }[],
): Promise<AggregateExcludedUnitsAccounting> {
  const accountedDocuments = documents
    .filter(
      (
        document,
      ): document is {
        documentId: string;
        excludedUnits: ExcludedUnitsAccounting;
      } => document.excludedUnits !== undefined,
    )
    .sort((left, right) => compareCodeUnitStrings(left.documentId, right.documentId));
  const classCounts = new Map<string, number>();
  let count = 0;
  for (const document of accountedDocuments) {
    count += document.excludedUnits.count;
    for (const entry of document.excludedUnits.classes) {
      classCounts.set(
        entry.exclusionClass,
        (classCounts.get(entry.exclusionClass) ?? 0) + entry.count,
      );
    }
  }
  const classes = [...classCounts.entries()]
    .sort(([left], [right]) => compareCodeUnitStrings(left, right))
    .map(([exclusionClass, classCount]) => ({ exclusionClass, count: classCount }));
  const digestInput = {
    schema: EXCLUDED_UNITS_AGGREGATION_SCHEMA,
    documents: accountedDocuments.map((document) => ({
      documentId: document.documentId,
      excludedUnits: document.excludedUnits,
    })),
  };
  return {
    count,
    classes,
    digest: `sha256:${await sha256Hex(canonicalJson(digestInput))}`,
  };
}
