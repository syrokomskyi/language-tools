import { z } from "zod";
import {
  BACKEND_BUILD_REVISION,
  BACKEND_INVENTORY_REVISION,
  BACKEND_SECURITY_OVERLAY_REVISION,
  CACHE_PARTITION_REVISION,
  CAPABILITY_MATRIX_REVISION,
  CAPABILITY_REVISION,
  LANGUAGE_STATUSES,
  LANGUAGETOOL_SERVER_VERSION,
  LANGUAGETOOL_UPSTREAM_COMMIT,
  NORMALIZATION_SEMANTICS_REVISION,
  RULE_SELECTION_REVISION,
  UNIT_SEMANTICS_REVISION,
} from "./constants.js";
import { ANALYSIS_PROFILE_MATRIX_REVISION } from "./analysis-profile-matrix.js";
import { canonicalJson, sha256Hex } from "./crypto.js";

export const CAPABILITY_COMPOSITION_SCHEMA = "language-tools/capability-composition@2";

const gitCommitSchema = z.string().regex(/^[a-f0-9]{40}$/);
const sha256HexSchema = z.string().regex(/^[a-f0-9]{64}$/);
const languageSchema = z.string().regex(/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/);
const backendCodeSchema = z.enum(["uk-UA", "de-DE", "ru-RU"]);
const resourcePathSchema = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[A-Za-z0-9_.\/-]+$/, "resource path must be a portable relative path");

const supportsSchema = z.strictObject({
  spelling: z.boolean(),
  grammar: z.boolean(),
  style: z.boolean(),
  punctuation: z.boolean(),
});

export const capabilityMatrixEntrySchema = z.strictObject({
  lang: languageSchema,
  status: z.enum(LANGUAGE_STATUSES),
  backendCode: backendCodeSchema.nullable(),
  supports: supportsSchema,
});

const mavenArtifactSchema = z.strictObject({
  groupId: z.string().min(1).max(256),
  artifactId: z.string().min(1).max(256),
  version: z.string().min(1).max(128),
  sha256: sha256HexSchema,
  resourcePaths: z.array(resourcePathSchema).min(1).max(32).optional(),
});

const classpathResourceSchema = z.strictObject({
  upstreamCommit: gitCommitSchema,
  path: resourcePathSchema,
});

export const capabilityInventoryEntrySchema = z
  .strictObject({
    scope: z.enum(["supported-language", "shared-backend"]),
    language: languageSchema.nullable(),
    backendCode: backendCodeSchema.nullable(),
    kind: z.enum([
      "chunking-model",
      "compound-splitter",
      "language-resources",
      "morphology-dictionary",
      "part-of-speech-dictionary",
      "part-of-speech-model",
      "spelling-correction-model",
      "spelling-dictionary",
      "synthesizer-dictionary",
      "tokenization-model",
    ]),
    name: z.string().min(1).max(256),
    representation: z.enum(["maven-gav", "embedded-classpath"]),
    artifact: mavenArtifactSchema.optional(),
    classpath: classpathResourceSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.scope === "supported-language" && (!value.language || !value.backendCode)) {
      ctx.addIssue({
        code: "custom",
        path: ["language"],
        message: "supported-language inventory entries require language and backendCode",
      });
    }
    if (
      value.scope === "shared-backend" &&
      (value.language !== null || value.backendCode !== null)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["language"],
        message: "shared-backend inventory entries must have null language and backendCode",
      });
    }
    if (value.representation === "maven-gav") {
      if (!value.artifact) {
        ctx.addIssue({
          code: "custom",
          path: ["artifact"],
          message: "maven-gav inventory entries require artifact coordinates",
        });
      }
      if (value.classpath) {
        ctx.addIssue({
          code: "custom",
          path: ["classpath"],
          message: "maven-gav inventory entries must not carry embedded classpath metadata",
        });
      }
    }
    if (value.representation === "embedded-classpath") {
      if (!value.classpath) {
        ctx.addIssue({
          code: "custom",
          path: ["classpath"],
          message: "embedded-classpath inventory entries require classpath metadata",
        });
      }
      if (value.artifact) {
        ctx.addIssue({
          code: "custom",
          path: ["artifact"],
          message: "embedded-classpath inventory entries must not carry artifact coordinates",
        });
      }
    }
  });

const defaultRuleInventorySchema = z.strictObject({
  kind: z.literal("languagetool-default"),
  upstreamCommit: gitCommitSchema,
  resourcePaths: z.array(resourcePathSchema).min(1).max(64),
});

const ruleSelectionSchema = z.strictObject({
  revision: z.string().min(1).max(128),
  enabledInventory: defaultRuleInventorySchema,
  disabledInventory: defaultRuleInventorySchema,
  requestOverrides: z.strictObject({
    enabledRuleIds: z.array(z.string().min(1).max(256)).max(1024),
    disabledRuleIds: z.array(z.string().min(1).max(256)).max(1024),
  }),
});

const backendInventorySchema = z.strictObject({
  revision: z.string().min(1).max(128),
  rules: ruleSelectionSchema,
  dictionariesAndModels: z.array(capabilityInventoryEntrySchema).min(1).max(256),
});

const backendBuildSchema = z.strictObject({
  buildRevision: z.string().min(1).max(128),
  securityOverlayRevision: z.string().min(1).max(128),
  baseImages: z.strictObject({
    build: z.string().min(1).max(512),
    runtime: z.string().min(1).max(512),
  }),
  dependencySecurityOverrides: z.strictObject({
    grpc: z.string().min(1).max(128),
    guava: z.string().min(1).max(128),
    jackson: z.string().min(1).max(128),
    lettuce: z.string().min(1).max(128),
    opennlp: z.string().min(1).max(128),
  }),
  sourcePatches: z
    .array(
      z.strictObject({
        path: z.string().min(1).max(512),
        sha256: sha256HexSchema,
      }),
    )
    .max(64),
});

const backendSchema = z.strictObject({
  kind: z.literal("languagetool"),
  serverVersion: z.string().min(1).max(128),
  upstreamCommit: gitCommitSchema,
  build: backendBuildSchema,
  inventory: backendInventorySchema,
});

const analysisSchema = z.strictObject({
  normalization: z.strictObject({
    revision: z.string().min(1).max(128),
    semantics: z.literal("identity-no-unicode-transformation"),
    offsetUnits: z.literal("utf-16-code-units"),
  }),
  textUnits: z.strictObject({
    revision: z.string().min(1).max(128),
    semantics: z.literal("producer-semantic-units-atomic-no-splitting-or-joining"),
  }),
  analysisProfileMatrix: z.strictObject({
    revision: z.string().min(1).max(128),
  }),
  capabilityMatrix: z.strictObject({
    revision: z.string().min(1).max(128),
    languages: z.array(capabilityMatrixEntrySchema).min(1).max(64),
  }),
});

const cacheSchema = z.strictObject({
  partitionRevision: z.string().min(1).max(128),
  unitArtifactSchema: z.string().min(1).max(256),
  rotationBehavior: z.literal("semantic-capability-rotation-invalidates-unit-and-pack-cache"),
  packFormatVersioning: z.literal("pack-schema-inputs-rotate-without-unit-invalidation"),
});

export const capabilityCompositionSchema = z.strictObject({
  schema: z.literal(CAPABILITY_COMPOSITION_SCHEMA),
  backend: backendSchema,
  analysis: analysisSchema,
  cache: cacheSchema,
});

export type CapabilityMatrixEntry = z.infer<typeof capabilityMatrixEntrySchema>;
export type CapabilityInventoryEntry = z.infer<typeof capabilityInventoryEntrySchema>;
export type CapabilityComposition = z.infer<typeof capabilityCompositionSchema>;

const defaultRuleResourcePaths = ["org/languagetool/rules"];

export const CAPABILITY_COMPOSITION: CapabilityComposition = {
  schema: CAPABILITY_COMPOSITION_SCHEMA,
  backend: {
    kind: "languagetool",
    serverVersion: LANGUAGETOOL_SERVER_VERSION,
    upstreamCommit: LANGUAGETOOL_UPSTREAM_COMMIT,
    build: {
      buildRevision: BACKEND_BUILD_REVISION,
      securityOverlayRevision: BACKEND_SECURITY_OVERLAY_REVISION,
      baseImages: {
        build:
          "maven:3.9.16-eclipse-temurin-17@sha256:1a352420f7aba21f5ad08df31bab55f74c013fb491f1ae8ab1dd7ff9ed698584",
        runtime:
          "eclipse-temurin:17.0.21.1_2-jre-noble@sha256:f6a19c1962bad247c71c7a265ea3bd4798a09791fd09b5b43ef91cca6c70902e",
      },
      dependencySecurityOverrides: {
        grpc: "1.86.0",
        guava: "33.7.2-jre",
        jackson: "2.18.11",
        lettuce: "7.9.0.RELEASE",
        opennlp: "1.9.5",
      },
      sourcePatches: [],
    },
    inventory: {
      revision: BACKEND_INVENTORY_REVISION,
      rules: {
        revision: RULE_SELECTION_REVISION,
        enabledInventory: {
          kind: "languagetool-default",
          upstreamCommit: LANGUAGETOOL_UPSTREAM_COMMIT,
          resourcePaths: defaultRuleResourcePaths,
        },
        disabledInventory: {
          kind: "languagetool-default",
          upstreamCommit: LANGUAGETOOL_UPSTREAM_COMMIT,
          resourcePaths: defaultRuleResourcePaths,
        },
        requestOverrides: {
          enabledRuleIds: [],
          disabledRuleIds: [],
        },
      },
      dictionariesAndModels: [
        {
          scope: "supported-language",
          language: "de",
          backendCode: "de-DE",
          kind: "compound-splitter",
          name: "jwordsplitter",
          representation: "maven-gav",
          artifact: {
            groupId: "de.danielnaber",
            artifactId: "jwordsplitter",
            version: "4.7",
            sha256: "0435e604abe8b4a0b27f568db9349fbe0546df286bbe62f667c9fd9663df71b2",
            resourcePaths: [
              "de/danielnaber/jwordsplitter/exceptionsGerman.txt",
              "de/danielnaber/jwordsplitter/wordsGerman.txt",
            ],
          },
        },
        {
          scope: "supported-language",
          language: "de",
          backendCode: "de-DE",
          kind: "language-resources",
          name: "german-language-resources",
          representation: "embedded-classpath",
          classpath: {
            upstreamCommit: LANGUAGETOOL_UPSTREAM_COMMIT,
            path: "org/languagetool/resource/de",
          },
        },
        {
          scope: "supported-language",
          language: "de",
          backendCode: "de-DE",
          kind: "part-of-speech-dictionary",
          name: "german-pos-dict",
          representation: "maven-gav",
          artifact: {
            groupId: "de.danielnaber",
            artifactId: "german-pos-dict",
            version: "1.2.4",
            sha256: "56f0b00adb704cbc1e86776b45f6890efe90685ab370a34b5b299593cdcaae22",
            resourcePaths: [
              "org/languagetool/resource/de/german.dict",
              "org/languagetool/resource/de/german.info",
              "org/languagetool/resource/de/german_tags.txt",
            ],
          },
        },
        {
          scope: "supported-language",
          language: "de",
          backendCode: "de-DE",
          kind: "spelling-correction-model",
          name: "de-spelling-correction-model",
          representation: "embedded-classpath",
          classpath: {
            upstreamCommit: LANGUAGETOOL_UPSTREAM_COMMIT,
            path: "org/languagetool/resource/de/spelling_correction_model.bin",
          },
        },
        {
          scope: "supported-language",
          language: "de",
          backendCode: "de-DE",
          kind: "spelling-dictionary",
          name: "german-spelling-dictionary",
          representation: "embedded-classpath",
          classpath: {
            upstreamCommit: LANGUAGETOOL_UPSTREAM_COMMIT,
            path: "org/languagetool/resource/de/hunspell/de_DE.dict",
          },
        },
        {
          scope: "supported-language",
          language: "de",
          backendCode: "de-DE",
          kind: "synthesizer-dictionary",
          name: "german-synthesizer-dictionary",
          representation: "maven-gav",
          artifact: {
            groupId: "de.danielnaber",
            artifactId: "german-pos-dict",
            version: "1.2.4",
            sha256: "56f0b00adb704cbc1e86776b45f6890efe90685ab370a34b5b299593cdcaae22",
            resourcePaths: [
              "org/languagetool/resource/de/german_synth.dict",
              "org/languagetool/resource/de/german_synth.info",
            ],
          },
        },
        {
          scope: "supported-language",
          language: "ru",
          backendCode: "ru-RU",
          kind: "language-resources",
          name: "russian-language-resources",
          representation: "embedded-classpath",
          classpath: {
            upstreamCommit: LANGUAGETOOL_UPSTREAM_COMMIT,
            path: "org/languagetool/resource/ru",
          },
        },
        {
          scope: "supported-language",
          language: "ru",
          backendCode: "ru-RU",
          kind: "part-of-speech-dictionary",
          name: "russian-pos-dictionary",
          representation: "embedded-classpath",
          classpath: {
            upstreamCommit: LANGUAGETOOL_UPSTREAM_COMMIT,
            path: "org/languagetool/resource/ru/russian.dict",
          },
        },
        {
          scope: "supported-language",
          language: "ru",
          backendCode: "ru-RU",
          kind: "spelling-dictionary",
          name: "russian-spelling-dictionary",
          representation: "embedded-classpath",
          classpath: {
            upstreamCommit: LANGUAGETOOL_UPSTREAM_COMMIT,
            path: "org/languagetool/resource/ru/hunspell/ru_RU.dict",
          },
        },
        {
          scope: "supported-language",
          language: "ru",
          backendCode: "ru-RU",
          kind: "synthesizer-dictionary",
          name: "russian-synthesizer-dictionary",
          representation: "embedded-classpath",
          classpath: {
            upstreamCommit: LANGUAGETOOL_UPSTREAM_COMMIT,
            path: "org/languagetool/resource/ru/russian_synth.dict",
          },
        },
        {
          scope: "supported-language",
          language: "uk",
          backendCode: "uk-UA",
          kind: "language-resources",
          name: "ukrainian-language-resources",
          representation: "embedded-classpath",
          classpath: {
            upstreamCommit: LANGUAGETOOL_UPSTREAM_COMMIT,
            path: "org/languagetool/resource/uk",
          },
        },
        {
          scope: "supported-language",
          language: "uk",
          backendCode: "uk-UA",
          kind: "part-of-speech-dictionary",
          name: "ukrainian-pos-dictionary",
          representation: "maven-gav",
          artifact: {
            groupId: "ua.net.nlp",
            artifactId: "morfologik-ukrainian-lt",
            version: "6.8.0",
            sha256: "36ea195cb442c573a66082885ceb709e5b6c69a3b19deaa53b2a2918d847c1c0",
            resourcePaths: [
              "org/languagetool/resource/uk/ukrainian.dict",
              "org/languagetool/resource/uk/ukrainian.info",
              "org/languagetool/resource/uk/ukrainian_tags.txt",
            ],
          },
        },
        {
          scope: "supported-language",
          language: "uk",
          backendCode: "uk-UA",
          kind: "spelling-dictionary",
          name: "ukrainian-spelling-dictionary",
          representation: "maven-gav",
          artifact: {
            groupId: "ua.net.nlp",
            artifactId: "morfologik-ukrainian-lt",
            version: "6.8.0",
            sha256: "36ea195cb442c573a66082885ceb709e5b6c69a3b19deaa53b2a2918d847c1c0",
            resourcePaths: [
              "org/languagetool/resource/uk/hunspell/uk_UA.dict",
              "org/languagetool/resource/uk/hunspell/uk_UA.info",
            ],
          },
        },
        {
          scope: "supported-language",
          language: "uk",
          backendCode: "uk-UA",
          kind: "synthesizer-dictionary",
          name: "ukrainian-synthesizer-dictionary",
          representation: "maven-gav",
          artifact: {
            groupId: "ua.net.nlp",
            artifactId: "morfologik-ukrainian-lt",
            version: "6.8.0",
            sha256: "36ea195cb442c573a66082885ceb709e5b6c69a3b19deaa53b2a2918d847c1c0",
            resourcePaths: [
              "org/languagetool/resource/uk/ukrainian_synth.dict",
              "org/languagetool/resource/uk/ukrainian_synth.dict_tags.txt",
              "org/languagetool/resource/uk/ukrainian_synth.info",
            ],
          },
        },
      ],
    },
  },
  analysis: {
    normalization: {
      revision: NORMALIZATION_SEMANTICS_REVISION,
      semantics: "identity-no-unicode-transformation",
      offsetUnits: "utf-16-code-units",
    },
    textUnits: {
      revision: UNIT_SEMANTICS_REVISION,
      semantics: "producer-semantic-units-atomic-no-splitting-or-joining",
    },
    analysisProfileMatrix: {
      revision: ANALYSIS_PROFILE_MATRIX_REVISION,
    },
    capabilityMatrix: {
      revision: CAPABILITY_MATRIX_REVISION,
      languages: [
        {
          lang: "uk",
          status: "supported",
          backendCode: "uk-UA",
          supports: { spelling: true, grammar: true, style: true, punctuation: true },
        },
        {
          lang: "de",
          status: "supported",
          backendCode: "de-DE",
          supports: { spelling: true, grammar: true, style: true, punctuation: true },
        },
        {
          lang: "ru",
          status: "supported",
          backendCode: "ru-RU",
          supports: { spelling: true, grammar: true, style: true, punctuation: true },
        },
        {
          lang: "uz",
          status: "unsupported",
          backendCode: null,
          supports: { spelling: false, grammar: false, style: false, punctuation: false },
        },
      ],
    },
  },
  cache: {
    partitionRevision: CACHE_PARTITION_REVISION,
    unitArtifactSchema: "language-tools/unit-analysis-cache@1",
    rotationBehavior: "semantic-capability-rotation-invalidates-unit-and-pack-cache",
    packFormatVersioning: "pack-schema-inputs-rotate-without-unit-invalidation",
  },
};

export type CapabilityCompositionRegistration = {
  capabilityRevision: string;
  inputs: CapabilityComposition;
};

export const CAPABILITY_COMPOSITIONS: readonly CapabilityCompositionRegistration[] = Object.freeze([
  { capabilityRevision: CAPABILITY_REVISION, inputs: CAPABILITY_COMPOSITION },
]);

export async function computeCapabilityCompositionDigest(
  composition: CapabilityComposition = CAPABILITY_COMPOSITION,
): Promise<string> {
  return `sha256:${await sha256Hex(canonicalJson(composition))}`;
}

export async function computeCapabilityRevisionForComposition(
  composition: CapabilityComposition = CAPABILITY_COMPOSITION,
): Promise<string> {
  const digest = await computeCapabilityCompositionDigest(composition);
  return `ltcap2-${digest.slice("sha256:".length)}`;
}

// @ai-invariant[INV-capability-attribution-01]: Capability composition, evidence, fingerprints, cache identity, and evaluation idempotency attribute the same immutable semantic-unit/matrix generation; rotating that generation invalidates dependent cache and replay identity. (checked-by: test:packages/worker/test/capabilities.test.ts)
export function capabilityCompositionForRevision(
  revision: string,
): CapabilityComposition | undefined {
  return CAPABILITY_COMPOSITIONS.find((entry) => entry.capabilityRevision === revision)?.inputs;
}

export function capabilityMatrixEntry(lang: string): CapabilityMatrixEntry | undefined {
  return CAPABILITY_COMPOSITION.analysis.capabilityMatrix.languages.find(
    (entry) => entry.lang === lang,
  );
}
