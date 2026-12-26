/// <reference types="node" />
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CACHE_PARTITION_REVISION,
  CAPABILITY_COMPOSITION,
  CAPABILITY_COMPOSITIONS,
  CAPABILITY_MATRIX_REVISION,
  CAPABILITY_REVISION,
  NORMALIZATION_SEMANTICS_REVISION,
  SEGMENTATION_SEMANTICS_REVISION,
  capabilityCompositionForRevision,
  capabilityCompositionSchema,
  capabilityInventoryEntrySchema,
  capabilityMatrixEntry,
  computeCapabilityCompositionDigest,
  computeCapabilityRevisionForComposition,
  type CapabilityComposition,
  type CapabilityInventoryEntry,
} from "../src/index.js";

const dockerfileText = readFileSync(
  new URL("../../../container/Dockerfile", import.meta.url),
  "utf8",
);

function dockerfileArg(name: string): string {
  const match = dockerfileText.match(new RegExp(`^ARG ${name}=([^\\s]+)`, "m"));
  if (!match?.[1]) {
    throw new Error(`container/Dockerfile does not define ARG ${name}`);
  }
  return match[1];
}

function reverseObjectKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(reverseObjectKeys);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .reverse()
        .map(([key, entry]) => [key, reverseObjectKeys(entry)]),
    );
  }
  return value;
}

function inventorySortKey(entry: CapabilityInventoryEntry): string {
  return [entry.scope, entry.language ?? "", entry.backendCode ?? "", entry.kind, entry.name].join(
    "\u001f",
  );
}

describe("capability composition contract", () => {
  it("validates the registered composition for the current capability revision", () => {
    expect(capabilityCompositionSchema.safeParse(CAPABILITY_COMPOSITION).success).toBe(true);
    expect(capabilityCompositionForRevision(CAPABILITY_REVISION)).toBe(CAPABILITY_COMPOSITION);
    expect(capabilityCompositionForRevision("unknown-revision")).toBeUndefined();
    expect(CAPABILITY_COMPOSITIONS).toEqual([
      { capabilityRevision: CAPABILITY_REVISION, inputs: CAPABILITY_COMPOSITION },
    ]);
  });

  it("pins the deterministic composition digest independently of object key order", async () => {
    await expect(computeCapabilityCompositionDigest()).resolves.toBe(
      "sha256:9f2b9d8eab38897d4eb33d40442ad75ef045407eb38d3b558d8d486db1387d39",
    );

    const reversed = reverseObjectKeys(CAPABILITY_COMPOSITION) as CapabilityComposition;
    expect(JSON.stringify(reversed)).not.toBe(JSON.stringify(CAPABILITY_COMPOSITION));
    await expect(computeCapabilityCompositionDigest(reversed)).resolves.toBe(
      await computeCapabilityCompositionDigest(),
    );
  });

  it("defines digest-bound revisions for future semantic generations without rewriting cache-2", async () => {
    await expect(computeCapabilityRevisionForComposition()).resolves.toBe(
      "ltcap1-9f2b9d8eab38897d4eb33d40442ad75ef045407eb38d3b558d8d486db1387d39",
    );
    expect(await computeCapabilityRevisionForComposition()).not.toBe(CAPABILITY_REVISION);
  });

  it("keeps normalization, segmentation, matrix, and cache partitioning explicit", () => {
    expect(CAPABILITY_COMPOSITION.analysis.normalization).toEqual({
      revision: NORMALIZATION_SEMANTICS_REVISION,
      semantics: "identity-no-unicode-transformation",
      offsetUnits: "utf-16-code-units",
    });
    expect(CAPABILITY_COMPOSITION.analysis.segmentation).toEqual({
      revision: SEGMENTATION_SEMANTICS_REVISION,
      semantics: "consumer-segments-atomic-no-splitting-or-joining",
    });
    expect(CAPABILITY_COMPOSITION.analysis.capabilityMatrix.revision).toBe(
      CAPABILITY_MATRIX_REVISION,
    );
    expect(CAPABILITY_COMPOSITION.cache).toEqual({
      partitionRevision: CACHE_PARTITION_REVISION,
      segmentArtifactSchema: "language-tools/segment-analysis-cache@2",
      rotationBehavior: "semantic-capability-rotation-invalidates-segment-and-pack-cache",
      packFormatVersioning: "pack-schema-inputs-rotate-without-segment-invalidation",
    });
  });

  it("represents backend default rule selection with no backend request overrides", () => {
    const rules = CAPABILITY_COMPOSITION.backend.inventory.rules;
    expect(rules.enabledInventory).toEqual(rules.disabledInventory);
    expect(rules.enabledInventory.kind).toBe("languagetool-default");
    expect(rules.enabledInventory.upstreamCommit).toBe(
      CAPABILITY_COMPOSITION.backend.upstreamCommit,
    );
    expect(rules.requestOverrides).toEqual({ enabledRuleIds: [], disabledRuleIds: [] });
  });

  it("keeps dictionary and model inventory entries unique and deterministically ordered", () => {
    const entries = CAPABILITY_COMPOSITION.backend.inventory.dictionariesAndModels;
    const keys = entries.map(inventorySortKey);
    expect(new Set(keys).size).toBe(entries.length);
    expect(keys).toEqual([...keys].sort());
    expect(entries).toHaveLength(14);
  });

  it("represents external dictionaries and models as exact integrity-pinned Maven artifacts", () => {
    const entries = CAPABILITY_COMPOSITION.backend.inventory.dictionariesAndModels;
    expect(entries.find((entry) => entry.name === "german-pos-dict")?.artifact).toMatchObject({
      groupId: "de.danielnaber",
      artifactId: "german-pos-dict",
      version: "1.2.4",
      sha256: "56f0b00adb704cbc1e86776b45f6890efe90685ab370a34b5b299593cdcaae22",
    });
    expect(entries.find((entry) => entry.name === "jwordsplitter")?.artifact).toMatchObject({
      groupId: "de.danielnaber",
      artifactId: "jwordsplitter",
      version: "4.7",
      sha256: "0435e604abe8b4a0b27f568db9349fbe0546df286bbe62f667c9fd9663df71b2",
    });
    for (const name of [
      "ukrainian-pos-dictionary",
      "ukrainian-spelling-dictionary",
      "ukrainian-synthesizer-dictionary",
    ]) {
      expect(entries.find((entry) => entry.name === name)?.artifact).toMatchObject({
        groupId: "ua.net.nlp",
        artifactId: "morfologik-ukrainian-lt",
        version: "6.8.0",
        sha256: "36ea195cb442c573a66082885ceb709e5b6c69a3b19deaa53b2a2918d847c1c0",
      });
    }
  });

  it("scopes inventory to resources that can affect the modeled supported languages", () => {
    const entries = CAPABILITY_COMPOSITION.backend.inventory.dictionariesAndModels;
    expect(entries.some((entry) => entry.scope === "shared-backend")).toBe(false);
    expect(entries.some((entry) => entry.name.startsWith("opennlp-"))).toBe(false);
    for (const [language, name] of [
      ["de", "german-language-resources"],
      ["ru", "russian-language-resources"],
      ["uk", "ukrainian-language-resources"],
    ] as const) {
      expect(entries.find((entry) => entry.name === name)).toMatchObject({
        scope: "supported-language",
        language,
        kind: "language-resources",
        representation: "embedded-classpath",
      });
    }
    expect(entries.find((entry) => entry.name === "ukrainian-spelling-dictionary")).toMatchObject({
      representation: "maven-gav",
      artifact: {
        resourcePaths: [
          "org/languagetool/resource/uk/hunspell/uk_UA.dict",
          "org/languagetool/resource/uk/hunspell/uk_UA.info",
        ],
      },
    });
  });

  it("fails closed when an inventory representation loses its required coordinates", () => {
    const mavenEntry = CAPABILITY_COMPOSITION.backend.inventory.dictionariesAndModels.find(
      (entry) => entry.representation === "maven-gav",
    );
    expect(mavenEntry).toBeDefined();
    const { artifact: _artifact, ...missingArtifact } = structuredClone(mavenEntry!);
    expect(capabilityInventoryEntrySchema.safeParse(missingArtifact).success).toBe(false);

    const embeddedEntry = CAPABILITY_COMPOSITION.backend.inventory.dictionariesAndModels.find(
      (entry) => entry.representation === "embedded-classpath",
    );
    expect(embeddedEntry).toBeDefined();
    const { classpath: _classpath, ...missingClasspath } = structuredClone(embeddedEntry!);
    expect(capabilityInventoryEntrySchema.safeParse(missingClasspath).success).toBe(false);
  });

  it("keeps build inputs aligned with the pinned Dockerfile", () => {
    const build = CAPABILITY_COMPOSITION.backend.build;
    expect(build.baseImages.build).toBe(dockerfileArg("MAVEN_IMAGE"));
    expect(build.baseImages.runtime).toBe(dockerfileArg("JRE_IMAGE"));
    expect(CAPABILITY_COMPOSITION.backend.serverVersion).toBe(
      dockerfileArg("LANGUAGETOOL_VERSION"),
    );
    expect(CAPABILITY_COMPOSITION.backend.upstreamCommit).toBe(
      dockerfileArg("LANGUAGETOOL_COMMIT"),
    );

    const overrideArgs = {
      grpc: "GRPC",
      guava: "GUAVA",
      jackson: "JACKSON",
      lettuce: "LETTUCE",
      opennlp: "OPENNLP",
    } as const;
    for (const [key, arg] of Object.entries(overrideArgs)) {
      expect(build.dependencySecurityOverrides[key as keyof typeof overrideArgs]).toBe(
        dockerfileArg(`SECURITY_OVERRIDE_${arg}_VERSION`),
      );
    }
  });

  it("keeps source patch inventory aligned with container/patches", () => {
    const patchesDirectory = new URL("../../../container/patches/", import.meta.url);
    const patchNames = existsSync(patchesDirectory)
      ? readdirSync(patchesDirectory)
          .filter((name) => name.endsWith(".patch"))
          .sort()
      : [];
    const expectedPatches = patchNames.map((name) => ({
      path: `container/patches/${name}`,
      sha256: createHash("sha256")
        .update(readFileSync(new URL(`../../../container/patches/${name}`, import.meta.url)))
        .digest("hex"),
    }));
    expect(CAPABILITY_COMPOSITION.backend.build.sourcePatches).toEqual(expectedPatches);
  });

  it("exposes matrix entries through the deterministic helper", () => {
    expect(capabilityMatrixEntry("de")).toMatchObject({
      lang: "de",
      status: "supported",
      backendCode: "de-DE",
    });
    expect(capabilityMatrixEntry("uz")).toMatchObject({
      lang: "uz",
      status: "unsupported",
      backendCode: null,
    });
    expect(capabilityMatrixEntry("en")).toBeUndefined();
  });
});
