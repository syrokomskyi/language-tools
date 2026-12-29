#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

const root = fileURLToPath(new URL("..", import.meta.url));
const {
  CAPABILITY_COMPOSITION,
  CAPABILITY_REVISION,
  capabilityCompositionSchema,
  computeCapabilityCompositionDigest,
  computeCapabilityRevisionForComposition,
} = await import(new URL("../packages/language-tools/dist/index.js", import.meta.url));

const rawArgs = process.argv.slice(2);
const options = parseArgs(rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs);
if (!options.image || !options.output) {
  console.error(
    "Usage: node scripts/probe-capability-composition.mjs --image <image> --output <report.json>",
  );
  process.exit(2);
}

const checks = [];
const startedAt = new Date().toISOString();

check(
  "schema-valid",
  capabilityCompositionSchema.safeParse(CAPABILITY_COMPOSITION).success,
  "typed capability composition validates against language-tools/capability-composition@2",
);

const compositionDigest = await computeCapabilityCompositionDigest(CAPABILITY_COMPOSITION);
check(
  "composition-digest",
  /^sha256:[a-f0-9]{64}$/.test(compositionDigest),
  `composition digest ${compositionDigest}`,
);
check(
  "future-revision-format",
  (await computeCapabilityRevisionForComposition(CAPABILITY_COMPOSITION)) ===
    `ltcap2-${compositionDigest.slice("sha256:".length)}`,
  "future semantic generations derive ltcap2 revisions from the canonical composition digest",
);
check(
  "legacy-revision-preserved",
  CAPABILITY_COMPOSITION.backend.serverVersion === "6.8" &&
    CAPABILITY_REVISION === "languagetool-6.8+e807fcde.secoverlay-1.unit-atomic-1.matrix-1.cache-3",
  "current cache-3 revision names the immutable semantic-unit/matrix generation",
);

check(
  "semantic-unit-matrix-surface",
  CAPABILITY_COMPOSITION.analysis?.textUnits?.semantics ===
    "producer-semantic-units-atomic-no-splitting-or-joining" &&
    CAPABILITY_COMPOSITION.analysis?.analysisProfileMatrix?.revision ===
      "analysis-profile-matrix-1" &&
    CAPABILITY_COMPOSITION.cache?.unitArtifactSchema === "language-tools/unit-analysis-cache@1",
  "composition exposes producer semantic units, matrix revision, and unit cache artifact identity",
);

await checkDockerfileParity();
await checkImageLabels(options.image);
await checkDefaultRuleClasspath(options.image);
await checkEmbeddedPaths(options.image);
await checkMavenArtifacts(options.image);
await checkSecurityOverrideArtifacts(options.image);

const failures = checks.filter((entry) => entry.status === "fail");
const report = {
  schema: "language-tools/capability-composition-probe@2",
  startedAt,
  completedAt: new Date().toISOString(),
  capabilityRevision: CAPABILITY_REVISION,
  capabilityCompositionDigest: compositionDigest,
  futureCapabilityRevision: await computeCapabilityRevisionForComposition(CAPABILITY_COMPOSITION),
  image: options.image,
  checks,
  verdict: {
    status: failures.length === 0 ? "pass" : "fail",
    failedChecks: failures.map((entry) => entry.id),
  },
};

await mkdir(dirname(resolve(options.output)), { recursive: true });
await writeFile(resolve(options.output), `${JSON.stringify(report, null, 2)}\n`, "utf8");
await chmod(resolve(options.output), 0o600);
console.log(
  JSON.stringify(
    {
      outputPath: resolve(options.output),
      verdict: report.verdict,
      checks: checks.length,
    },
    null,
    2,
  ),
);
if (failures.length > 0) {
  process.exitCode = 1;
}

function parseArgs(args) {
  const result = {};
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    if (!key.startsWith("--")) {
      throw new Error(`unexpected positional argument: ${key}`);
    }
    const value = args[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`missing value for ${key}`);
    }
    result[key.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
    index += 1;
  }
  return result;
}

function check(id, ok, detail, extra = {}) {
  checks.push({
    id,
    status: ok ? "pass" : "fail",
    detail,
    ...extra,
  });
}

function run(command, args, options = {}) {
  return spawnSync(command, args, {
    cwd: root,
    encoding: options.binary ? "buffer" : "utf8",
    maxBuffer: options.maxBuffer ?? 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function dockerfileArg(dockerfileText, name) {
  const match = dockerfileText.match(new RegExp(`^ARG ${name}=([^\\s]+)`, "m"));
  if (!match) {
    throw new Error(`container/Dockerfile does not define ARG ${name}`);
  }
  return match[1];
}

async function checkDockerfileParity() {
  const dockerfileText = await readFile(join(root, "container", "Dockerfile"), "utf8");
  const build = CAPABILITY_COMPOSITION.backend.build;
  const mismatches = [];
  const expectedArgs = [
    ["baseImages.build", build.baseImages.build, dockerfileArg(dockerfileText, "MAVEN_IMAGE")],
    ["baseImages.runtime", build.baseImages.runtime, dockerfileArg(dockerfileText, "JRE_IMAGE")],
    [
      "backend.serverVersion",
      CAPABILITY_COMPOSITION.backend.serverVersion,
      dockerfileArg(dockerfileText, "LANGUAGETOOL_VERSION"),
    ],
    [
      "backend.upstreamCommit",
      CAPABILITY_COMPOSITION.backend.upstreamCommit,
      dockerfileArg(dockerfileText, "LANGUAGETOOL_COMMIT"),
    ],
  ];
  for (const [key, actual, expected] of expectedArgs) {
    if (actual !== expected) {
      mismatches.push({ key, actual, expected });
    }
  }
  const overrideArgs = {
    grpc: "GRPC",
    guava: "GUAVA",
    jackson: "JACKSON",
    lettuce: "LETTUCE",
    opennlp: "OPENNLP",
  };
  for (const [key, arg] of Object.entries(overrideArgs)) {
    const actual = build.dependencySecurityOverrides[key];
    const expected = dockerfileArg(dockerfileText, `SECURITY_OVERRIDE_${arg}_VERSION`);
    if (actual !== expected) {
      mismatches.push({ key: `dependencySecurityOverrides.${key}`, actual, expected });
    }
  }
  check(
    "dockerfile-parity",
    mismatches.length === 0,
    mismatches.length === 0
      ? "base images, upstream version/commit, and security override versions match Dockerfile ARGs"
      : "composition build inputs drifted from Dockerfile ARGs",
    mismatches.length === 0 ? {} : { mismatches },
  );
}

async function checkImageLabels(image) {
  const result = run("docker", ["image", "inspect", image, "--format", "{{json .Config.Labels}}"]);
  let labels = {};
  if (result.status === 0) {
    try {
      labels = JSON.parse(result.stdout.trim() || "{}");
    } catch {
      labels = {};
    }
  }
  const version = labels["org.opencontainers.image.version"];
  const revision = labels["org.opencontainers.image.revision"];
  check(
    "image-provenance-labels",
    result.status === 0 &&
      version === CAPABILITY_COMPOSITION.backend.serverVersion &&
      revision === CAPABILITY_COMPOSITION.backend.upstreamCommit,
    `image labels version=${version ?? "<missing>"} revision=${revision ?? "<missing>"}`,
  );
}

function shellQuote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

async function checkDefaultRuleClasspath(image) {
  const paths = CAPABILITY_COMPOSITION.backend.inventory.rules.enabledInventory.resourcePaths;
  const command = paths
    .map(
      (path) =>
        `test -e ${shellQuote(`/LanguageTool/${path}`)} || echo ${shellQuote(`missing:${path}`)}`,
    )
    .join("; ");
  const result = run("docker", ["run", "--rm", "--entrypoint", "/bin/sh", image, "-c", command]);
  const missing = result.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("missing:"));
  check(
    "default-rule-classpath",
    result.status === 0 && missing.length === 0,
    `${paths.length} default rule classpath root(s) checked inside the product-owned image`,
    { checkedPaths: paths, missing },
  );
}

async function checkEmbeddedPaths(image) {
  const entries = CAPABILITY_COMPOSITION.backend.inventory.dictionariesAndModels.filter(
    (entry) => entry.representation === "embedded-classpath",
  );
  const command = entries
    .map(
      (entry) =>
        `test -e ${shellQuote(`/LanguageTool/${entry.classpath.path}`)} || echo ${shellQuote(`missing:${entry.classpath.path}`)}`,
    )
    .join("; ");
  const result = run("docker", ["run", "--rm", "--entrypoint", "/bin/sh", image, "-c", command]);
  const missing = result.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("missing:"));
  check(
    "embedded-classpath-paths",
    result.status === 0 && missing.length === 0,
    `${entries.length} embedded classpath dictionary/model resource paths checked inside the product-owned image`,
    { checkedPaths: entries.map((entry) => entry.classpath.path), missing },
  );
}

async function checkMavenArtifacts(image) {
  const entries = CAPABILITY_COMPOSITION.backend.inventory.dictionariesAndModels.filter(
    (entry) => entry.representation === "maven-gav",
  );
  const tempDir = await mkdtemp(join(tmpdir(), "lt-capability-inventory-"));
  const failures = [];
  const verified = [];
  try {
    for (const entry of entries) {
      const artifact = entry.artifact;
      const jarName = `${artifact.artifactId}.jar`;
      const imagePath = `/LanguageTool/libs/${jarName}`;
      const localPath = join(tempDir, jarName);
      const readResult = run("docker", ["run", "--rm", "--entrypoint", "cat", image, imagePath], {
        binary: true,
        maxBuffer: 64 * 1024 * 1024,
      });
      if (readResult.status !== 0 || readResult.stdout.length === 0) {
        failures.push({ name: entry.name, reason: `missing ${imagePath}` });
        continue;
      }
      await writeFile(localPath, readResult.stdout);
      const actualVersion = readArtifactVersion(localPath, artifact);
      const actualSha256 = createHash("sha256").update(readResult.stdout).digest("hex");
      const missingResourcePaths = (artifact.resourcePaths ?? []).filter(
        (resourcePath) => run("unzip", ["-p", localPath, resourcePath]).status !== 0,
      );
      if (actualVersion !== artifact.version) {
        failures.push({
          name: entry.name,
          reason: `version mismatch: expected ${artifact.version}, got ${actualVersion ?? "<missing>"}`,
        });
        continue;
      }
      if (actualSha256 !== artifact.sha256) {
        failures.push({
          name: entry.name,
          reason: `sha256 mismatch: expected ${artifact.sha256}, got ${actualSha256}`,
        });
        continue;
      }
      if (missingResourcePaths.length > 0) {
        failures.push({
          name: entry.name,
          reason: `missing artifact resource paths: ${missingResourcePaths.join(", ")}`,
        });
        continue;
      }
      verified.push({
        name: entry.name,
        jar: `libs/${jarName}`,
        groupId: artifact.groupId,
        artifactId: artifact.artifactId,
        version: artifact.version,
        sha256: artifact.sha256,
        resourcePathsChecked: artifact.resourcePaths?.length ?? 0,
      });
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
  check(
    "maven-artifact-versions",
    failures.length === 0,
    `${verified.length}/${entries.length} Maven dictionary/model artifacts verified inside the product-owned image`,
    { verified, failures },
  );
}

async function checkSecurityOverrideArtifacts(image) {
  const overrides = CAPABILITY_COMPOSITION.backend.build.dependencySecurityOverrides;
  const representatives = {
    grpc: [
      ["grpc-api.jar", "io.grpc", "grpc-api"],
      ["grpc-core.jar", "io.grpc", "grpc-core"],
      ["grpc-netty-shaded.jar", "io.grpc", "grpc-netty-shaded"],
      ["grpc-stub.jar", "io.grpc", "grpc-stub"],
    ],
    guava: [["guava.jar", "com.google.guava", "guava"]],
    jackson: [
      ["jackson-core.jar", "com.fasterxml.jackson.core", "jackson-core"],
      ["jackson-databind.jar", "com.fasterxml.jackson.core", "jackson-databind"],
    ],
    lettuce: [["lettuce-core.jar", "io.lettuce", "lettuce-core"]],
    opennlp: [["opennlp-tools.jar", "org.apache.opennlp", "opennlp-tools"]],
  };
  const tempDir = await mkdtemp(join(tmpdir(), "lt-security-overrides-"));
  const failures = [];
  const verified = [];
  try {
    for (const [key, artifacts] of Object.entries(representatives)) {
      for (const [jarName, groupId, artifactId] of artifacts) {
        const localPath = join(tempDir, jarName);
        const readResult = run(
          "docker",
          ["run", "--rm", "--entrypoint", "cat", image, `/LanguageTool/libs/${jarName}`],
          { binary: true, maxBuffer: 32 * 1024 * 1024 },
        );
        if (readResult.status !== 0 || readResult.stdout.length === 0) {
          failures.push({ override: key, jar: jarName, reason: "missing jar" });
          continue;
        }
        await writeFile(localPath, readResult.stdout);
        const actualVersion = readArtifactVersion(localPath, { groupId, artifactId });
        if (actualVersion !== overrides[key]) {
          failures.push({
            override: key,
            jar: jarName,
            reason: `version mismatch: expected ${overrides[key]}, got ${actualVersion ?? "<missing>"}`,
          });
          continue;
        }
        verified.push({ override: key, jar: `libs/${jarName}`, version: actualVersion });
      }
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
  check(
    "security-override-artifact-versions",
    failures.length === 0,
    `${verified.length} security-override representative jars verified inside the product-owned image`,
    { verified, failures },
  );
}

function readArtifactVersion(jarPath, artifact) {
  const pomPath = `META-INF/maven/${artifact.groupId}/${artifact.artifactId}/pom.properties`;
  const pom = run("unzip", ["-p", jarPath, pomPath]);
  if (pom.status === 0) {
    const version = pom.stdout.match(/^version=(\S+)\s*$/m)?.[1];
    if (version) {
      return version;
    }
  }
  const manifest = run("unzip", ["-p", jarPath, "META-INF/MANIFEST.MF"]);
  if (manifest.status === 0) {
    return manifest.stdout.match(/^Implementation-Version:\s*(\S+)\s*$/m)?.[1];
  }
  return undefined;
}
