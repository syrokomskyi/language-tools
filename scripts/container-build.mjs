#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const dockerfilePath = join(root, "container", "Dockerfile");
const dockerfileText = readFileSync(dockerfilePath, "utf8");
const imageTag = process.env.IMAGE_TAG ?? "warpgogol/language-tools-languagetool:6.8";

function dockerfileArg(name) {
  const match = dockerfileText.match(new RegExp(`^ARG ${name}=([^\\s]+)`, "m"));
  if (!match) {
    throw new Error(`container/Dockerfile does not define ARG ${name}`);
  }
  return match[1];
}

function dependencySecurityOverrides() {
  return Object.fromEntries(
    [...dockerfileText.matchAll(/^ARG SECURITY_OVERRIDE_([A-Z]+)_VERSION=([^\s]+)/gm)].map(
      ([, name, version]) => [name.toLowerCase(), version],
    ),
  );
}

function sourcePatches() {
  const patchesDir = join(root, "container", "patches");
  if (!existsSync(patchesDir)) {
    return [];
  }
  return readdirSync(patchesDir)
    .filter((name) => name.endsWith(".patch"))
    .sort()
    .map((name) => {
      const path = join(patchesDir, name);
      return {
        path: `container/patches/${name}`,
        sha256: sha256File(path),
      };
    });
}
const outputDir = join(root, "artifacts", "container");
mkdirSync(outputDir, { recursive: true });

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: "utf8",
    stdio: options.capture ? "pipe" : "inherit",
    env: { ...process.env, DOCKER_BUILDKIT: "1" },
  });
  return {
    command: [command, ...args],
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error?.message,
  };
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function ensurePinnedTrivy() {
  const version = "0.77.0";
  const expectedSha256 = "c9504e6ff8184b91e8e7266c84ad8538f76347f1e5488e07cb083855883cd9a6";
  const toolingDir = join(outputDir, "tooling");
  const binaryPath = join(toolingDir, `trivy-${version}`);
  mkdirSync(toolingDir, { recursive: true });
  if (existsSync(binaryPath)) {
    return { path: binaryPath, version };
  }

  const archiveName = `trivy_${version}_Linux-64bit.tar.gz`;
  const archivePath = join(toolingDir, archiveName);
  const url = `https://github.com/aquasecurity/trivy/releases/download/v${version}/${archiveName}`;
  const download = run("curl", ["-fsSL", url, "-o", archivePath], { capture: true });
  if (download.status !== 0) {
    throw new Error(`pinned Trivy download failed: ${download.stderr.trim()}`);
  }
  const actualSha256 = sha256File(archivePath);
  if (actualSha256 !== expectedSha256) {
    throw new Error(`pinned Trivy checksum mismatch: got ${actualSha256}`);
  }
  const extract = run("tar", ["-xzf", archivePath, "-C", toolingDir, "trivy"], {
    capture: true,
  });
  if (extract.status !== 0) {
    throw new Error(`pinned Trivy extraction failed: ${extract.stderr.trim()}`);
  }
  renameSync(join(toolingDir, "trivy"), binaryPath);
  return { path: binaryPath, version };
}

function curlJson(url, args = []) {
  const result = run("curl", ["-fsS", "--max-time", "10", ...args, url], { capture: true });
  if (result.status !== 0) {
    return { status: result.status, error: result.stderr.trim() };
  }
  try {
    return { status: 0, payload: JSON.parse(result.stdout) };
  } catch (error) {
    return { status: 1, error: error instanceof Error ? error.message : String(error) };
  }
}

function runtimeSmokeTest(image) {
  const name = `language-tools-evidence-${process.pid}-${Date.now()}`;
  const started = performance.now();
  let containerStarted = false;
  try {
    const runResult = run(
      "docker",
      ["run", "-d", "--rm", "--name", name, "-p", "127.0.0.1::8010", image],
      { capture: true },
    );
    if (runResult.status !== 0) {
      return { status: "fail", error: `docker run failed: ${runResult.stderr.trim()}` };
    }
    containerStarted = true;

    const portResult = run("docker", ["port", name, "8010/tcp"], { capture: true });
    const address = portResult.stdout.trim().split("\n")[0]?.trim();
    if (portResult.status !== 0 || !address) {
      return { status: "fail", error: "docker did not publish the runtime smoke-test port" };
    }
    const baseUrl = `http://${address}`;
    let info;
    let lastError = "runtime smoke-test readiness timed out";
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      const result = curlJson(`${baseUrl}/v2/info`);
      if (result.status === 0) {
        info = result.payload;
        lastError = undefined;
        break;
      }
      lastError = result.error;
      run("sleep", ["0.5"], { capture: true });
    }
    if (!info) {
      return { status: "fail", error: lastError };
    }

    const httpReadinessMs = Math.round(performance.now() - started);
    const provenance = {
      version: info.software?.version,
      commit: info.software?.commit,
    };
    if (provenance.version !== "6.8" || provenance.commit !== "e807fcd") {
      return {
        status: "fail",
        httpReadinessMs,
        provenance,
        error: "runtime smoke-test backend provenance did not match the pinned build",
      };
    }

    const checks = [];
    for (const check of [
      ["de-DE", "das ist ein fehler."],
      ["uk-UA", "Це короткий тестовий текст."],
      ["ru-RU", "Это текст с ашипкой."],
    ]) {
      const [language, text] = check;
      const result = curlJson(`${baseUrl}/v2/check`, [
        "--data-urlencode",
        `text=${text}`,
        "--data",
        `language=${language}`,
      ]);
      if (result.status !== 0 || !Array.isArray(result.payload?.matches)) {
        checks.push({ language, status: "fail", error: result.error ?? "invalid response" });
      } else {
        checks.push({ language, status: "pass", matchCount: result.payload.matches.length });
      }
    }

    const statsResult = run("docker", ["stats", name, "--no-stream", "--format", "{{json .}}"], {
      capture: true,
    });
    let memory;
    if (statsResult.status === 0 && statsResult.stdout.trim()) {
      try {
        const parsed = JSON.parse(statsResult.stdout.trim().split("\n")[0]);
        memory = {
          usage: parsed.MemUsage,
          percent: parsed.MemPerc,
        };
      } catch {
        memory = { raw: statsResult.stdout.trim().split("\n")[0] };
      }
    }

    return {
      status: checks.every((check) => check.status === "pass") ? "pass" : "fail",
      httpReadinessMs,
      provenance,
      checks,
      memory,
    };
  } finally {
    if (containerStarted) {
      run("docker", ["stop", name], { capture: true });
    }
  }
}

const dockerInfo = run("docker", ["info", "--format", "{{.Driver}}"], { capture: true });
const driver = dockerInfo.stdout.trim();
const supportsLocalAttestations = driver === "containerd";
const metadataPath = join(outputDir, "buildkit-metadata.json");
const buildArgs = ["buildx", "build", "--load", "--tag", imageTag, "--metadata-file", metadataPath];

if (supportsLocalAttestations) {
  buildArgs.push("--sbom=true", "--provenance=mode=max");
}

buildArgs.push(join(root, "container"));
const build = run("docker", buildArgs);
if (build.status !== 0) {
  process.exitCode = build.status;
}

let scan = {
  status: "not-run",
  reason: "build failed",
};
let softwareBillOfMaterials = {
  status: "not-run",
  reason: "build failed",
};
let runtimeSmoke = {
  status: "not-run",
  reason: "build failed",
};

if (build.status === 0) {
  runtimeSmoke = runtimeSmokeTest(imageTag);
  let scanner;
  try {
    scanner = ensurePinnedTrivy();
  } catch (error) {
    scan = {
      status: "gap",
      reason: error instanceof Error ? error.message : String(error),
    };
  }

  if (scanner) {
    const reportPath = join(outputDir, "image-vulnerability-scan.json");
    const result = run(scanner.path, [
      "image",
      "--scanners",
      "vuln",
      "--severity",
      "HIGH,CRITICAL",
      "--format",
      "json",
      "--output",
      reportPath,
      "--exit-code",
      "1",
      "--ignorefile",
      join(root, "container", ".trivyignore.yaml"),
      imageTag,
    ]);
    let vulnerabilitySummary;
    try {
      const report = JSON.parse(readFileSync(reportPath, "utf8"));
      const counts = {};
      for (const target of report.Results ?? []) {
        for (const vulnerability of target.Vulnerabilities ?? []) {
          counts[vulnerability.Severity] = (counts[vulnerability.Severity] ?? 0) + 1;
        }
      }
      vulnerabilitySummary = counts;
    } catch {
      vulnerabilitySummary = { status: "unavailable" };
    }
    scan = {
      scanner: "trivy",
      scannerVersion: scanner.version,
      status: result.status === 0 ? "pass" : "fail",
      exitCode: result.status,
      reportPath: "artifacts/container/image-vulnerability-scan.json",
      severityGate: "HIGH,CRITICAL",
      ignoreFile: {
        path: "container/.trivyignore.yaml",
        sha256: sha256File(join(root, "container", ".trivyignore.yaml")),
      },
      vulnerabilitySummary,
    };

    const sbomPath = join(outputDir, "image-sbom.cyclonedx.json");
    const sbomResult = run(scanner.path, [
      "image",
      "--format",
      "cyclonedx",
      "--output",
      sbomPath,
      imageTag,
    ]);
    softwareBillOfMaterials = {
      generator: `trivy-${scanner.version}`,
      format: "CycloneDX JSON",
      status: sbomResult.status === 0 ? "generated" : "gap",
      path: "artifacts/container/image-sbom.cyclonedx.json",
      ...(sbomResult.status === 0 ? {} : { reason: sbomResult.stderr.trim() }),
    };
  }
}

const evidence = {
  schema: "language-tools/container-image-build@1",
  imageTag,
  dockerfile: "container/Dockerfile",
  upstream: {
    name: "languagetool",
    version: "6.8",
    commit: "e807fcde6a6506191e1470744d2345da28c26be6",
  },
  baseImages: {
    build: dockerfileArg("MAVEN_IMAGE"),
    runtime: dockerfileArg("JRE_IMAGE"),
  },
  dependencySecurityOverrides: dependencySecurityOverrides(),
  sourcePatches: sourcePatches(),
  build: {
    status: build.status === 0 ? "pass" : "fail",
    exitCode: build.status,
    metadataPath: "artifacts/container/buildkit-metadata.json",
  },
  runtimeSmoke,
  softwareBillOfMaterials,
  attestations: supportsLocalAttestations
    ? { status: "requested", sbom: true, provenance: "mode=max" }
    : {
        status: "gap",
        reason: `local Docker driver ${JSON.stringify(driver)} does not retain OCI attestations on --load; use containerd image store or CI registry output for retained SBOM/provenance`,
      },
  scan,
  createdAt: new Date().toISOString(),
};

writeFileSync(
  join(outputDir, "image-build-evidence.json"),
  `${JSON.stringify(evidence, null, 2)}\n`,
);
console.log(JSON.stringify(evidence, null, 2));

if (build.status !== 0 || scan.status === "fail" || runtimeSmoke.status !== "pass") {
  process.exitCode = 1;
}
