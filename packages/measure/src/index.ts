import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { performance } from "node:perf_hooks";
import {
  LanguageToolsApiError,
  LanguageToolsClient,
  type CheckResponse,
} from "@warpgogol/language-tools";

type CliOptions = {
  baseUrl: string;
  iterations: number;
  warmup: number;
  concurrency: number;
  tenantNamespace: string;
  outputDir: string;
  includeColdStart: boolean;
  observeLocalContainer: boolean;
};

type MeasurementSample = {
  name: string;
  iteration: number;
  startedAt: string;
  durationMs: number;
  outcome: "success" | "error";
  errorCode?: string;
  httpStatus?: number;
  backendMs?: number;
  backendServiceMs?: number;
  resultTotalMs?: number;
  coverageStatus?: string;
  unitCount?: number;
  checkedUnitCount?: number;
  findingCount?: number;
};

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const options = parseCliOptions(args[0] === "--" ? args.slice(1) : args);
  const clientId = process.env.CF_ACCESS_CLIENT_ID;
  const clientSecret = process.env.CF_ACCESS_CLIENT_SECRET;
  const client = new LanguageToolsClient({
    baseUrl: options.baseUrl,
    ...(clientId && clientSecret
      ? {
          auth: {
            clientId,
            clientSecret,
          },
        }
      : {}),
  });

  const startedAt = new Date();
  const samples: MeasurementSample[] = [];
  const healthBefore = await client.health();
  const capabilities = await client.capabilities();

  if (options.includeColdStart) {
    samples.push(await timedCheck(client, options, "cold-start-candidate", 0));
  }

  for (let warmup = 0; warmup < options.warmup; warmup++) {
    await timedCheck(client, options, "warmup", warmup);
  }

  const concurrencyStarted = performance.now();
  const concurrentSamples = await measureConcurrent(client, options);
  samples.push(...concurrentSamples);
  const measuredWallMs = performance.now() - concurrencyStarted;
  const healthAfter = await client.health();
  const localContainer = observeLocalContainer(options);
  const successfulLatency = samples.filter(
    (sample) => sample.outcome === "success" && sample.name !== "cold-start-candidate",
  );
  const latencies = successfulLatency.map((sample) => sample.durationMs).sort((a, b) => a - b);
  const backendLatencies = successfulLatency
    .map((sample) => sample.backendMs)
    .filter((value): value is number => typeof value === "number")
    .sort((a, b) => a - b);

  const report = {
    schema: "language-tools/measurement-report@2",
    generatedAt: new Date().toISOString(),
    startedAt: startedAt.toISOString(),
    target: {
      baseUrl: options.baseUrl,
      authConfigured: Boolean(clientId && clientSecret),
      tenantNamespace: options.tenantNamespace,
    },
    configuration: {
      iterations: options.iterations,
      warmup: options.warmup,
      concurrency: options.concurrency,
      includeColdStart: options.includeColdStart,
    },
    platform: {
      productRevision: healthAfter.productRevision,
      capabilityRevision: capabilities.capabilityRevision,
      backendModeBefore: healthBefore.backend.mode,
      backendModeAfter: healthAfter.backend.mode,
      coldStartControlled: healthBefore.backend.mode === "standby",
    },
    coldStart: coldStartEvidence(samples, options, healthBefore.backend.mode === "standby"),
    latency: {
      sampleCount: latencies.length,
      client: summarizeLatencies(latencies),
      backendReported: summarizeLatencies(backendLatencies),
    },
    throughput: {
      attemptedRequests: concurrentSamples.length,
      successfulRequests: concurrentSamples.filter((sample) => sample.outcome === "success").length,
      failedRequests: concurrentSamples.filter((sample) => sample.outcome === "error").length,
      measuredWallMs,
      successfulRequestsPerSecond:
        measuredWallMs > 0
          ? round(
              (concurrentSamples.filter((sample) => sample.outcome === "success").length * 1000) /
                measuredWallMs,
              3,
            )
          : undefined,
    },
    resourceUse: {
      backendServiceMsApprox: round(
        successfulLatency.reduce((sum, sample) => sum + (sample.backendServiceMs ?? 0), 0),
        3,
      ),
      containerActiveMs: {
        status: "not-measured",
        reason:
          "Container active time is platform-side allocation time, not the sum of backend request durations; use Cloudflare observability before deriving cost.",
      },
      memory: localContainer,
    },
    costEvidence: {
      status: "input-only",
      measuredInputs: {
        successfulRequests: successfulLatency.length,
        measuredWallMs,
        backendServiceMsApprox: round(
          successfulLatency.reduce((sum, sample) => sum + (sample.backendServiceMs ?? 0), 0),
          3,
        ),
      },
      missingEvidence: [
        "Cloudflare Containers active time by instance type",
        "memory utilization",
        "Durable Object request/storage duration",
        "Worker invocation and CPU time",
        "account pricing inputs for the deployment date",
      ],
    },
    samples,
  };

  const invocationCwd = process.env.INIT_CWD ?? process.cwd();
  const outputDir = path.resolve(invocationCwd, options.outputDir);
  await mkdir(outputDir, { recursive: true });
  const outputPath = path.join(
    outputDir,
    `language-tools-measurement-${startedAt.toISOString().replaceAll(":", "").replaceAll(".", "-")}.json`,
  );
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(JSON.stringify({ outputPath, report }, null, 2));
}

function coldStartEvidence(samples: MeasurementSample[], options: CliOptions, controlled: boolean) {
  if (!options.includeColdStart) {
    return {
      status: "not-measured",
      reason: "cold-start measurement was disabled by --no-cold-start",
    };
  }
  const sample = samples.find((value) => value.name === "cold-start-candidate");
  return {
    status: sample?.outcome === "success" ? "measured" : "error",
    controlled,
    durationMs: sample?.durationMs,
    backendMs: sample?.backendMs,
    outcome: sample?.outcome,
    errorCode: sample?.errorCode,
    interpretation:
      "First client-visible end-to-end check after health reported standby against the configured target. This can include Durable Object/container startup plus JVM/backend first-use work. Whether the target is local or remote, it is a small development measurement and not production percentile or cost evidence.",
  };
}

async function measureConcurrent(
  client: LanguageToolsClient,
  options: CliOptions,
): Promise<MeasurementSample[]> {
  const samples = new Array<MeasurementSample>(options.iterations);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    for (;;) {
      const iteration = nextIndex;
      nextIndex += 1;
      if (iteration >= options.iterations) {
        return;
      }
      samples[iteration] = await timedCheck(client, options, "check", iteration);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(options.concurrency, options.iterations) }, () => worker()),
  );
  return samples;
}

async function timedCheck(
  client: LanguageToolsClient,
  options: CliOptions,
  name: string,
  iteration: number,
): Promise<MeasurementSample> {
  const startedAt = new Date();
  const started = performance.now();
  try {
    const response = await client.check({
      schema: "language-tools/check-request@2",
      tenantNamespace: options.tenantNamespace,
      documentId: `measurement-${startedAt.toISOString()}`,
      unitRegistryRevision: "language-tools-measurement-registry-2",
      lang: "de",
      detailLevel: "diagnostic",
      units: [
        {
          unitId: "measurement-de",
          unitKind: "paragraph",
          analysisProfile: "prose",
          text: "Das ist ein kurzer messtechnischer Testsatz.",
        },
        {
          unitId: "measurement-uk",
          unitKind: "paragraph",
          analysisProfile: "prose",
          lang: "uk",
          text: "Це короткий вимірювальний тестовий текст.",
        },
        {
          unitId: "measurement-ru",
          unitKind: "paragraph",
          analysisProfile: "prose",
          lang: "ru",
          text: "Это короткий измерительный тестовый текст.",
        },
      ],
    });
    return sampleFromResponse(name, iteration, startedAt, started, response);
  } catch (error) {
    return {
      name,
      iteration,
      startedAt: startedAt.toISOString(),
      durationMs: round(performance.now() - started, 3),
      outcome: "error",
      errorCode:
        error instanceof LanguageToolsApiError
          ? error.code
          : error instanceof Error
            ? error.name
            : "unknown_error",
      httpStatus: error instanceof LanguageToolsApiError ? error.status : undefined,
    };
  }
}

function sampleFromResponse(
  name: string,
  iteration: number,
  startedAt: Date,
  started: number,
  response: CheckResponse,
): MeasurementSample {
  const backendDurations = response.results
    .map((result) => result.diagnostics?.timings?.backendMs)
    .filter((value): value is number => typeof value === "number");
  const firstResult = response.results[0];
  return {
    name,
    iteration,
    startedAt: startedAt.toISOString(),
    durationMs: round(performance.now() - started, 3),
    outcome: "success",
    backendMs: backendDurations.length ? Math.max(...backendDurations) : undefined,
    backendServiceMs: backendDurations.length
      ? round(
          backendDurations.reduce((sum, duration) => sum + duration, 0),
          3,
        )
      : undefined,
    resultTotalMs: firstResult?.diagnostics?.timings?.totalMs,
    coverageStatus: response.coverage.status,
    unitCount: response.coverage.facts.length,
    checkedUnitCount: response.coverage.facts.filter((fact) => fact.checked).length,
    findingCount: response.results.reduce((sum, result) => sum + result.findings.length, 0),
  };
}

function summarizeLatencies(values: number[]) {
  return {
    min: values.length ? round(values[0], 3) : undefined,
    p50: percentile(values, 0.5),
    p95: percentile(values, 0.95),
    max: values.length ? round(values[values.length - 1], 3) : undefined,
  };
}

function percentile(sortedValues: number[], quantile: number): number | undefined {
  if (sortedValues.length === 0) {
    return undefined;
  }
  const index = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil(sortedValues.length * quantile) - 1),
  );
  return round(sortedValues[index], 3);
}

function round(value: number, digits: number): number {
  return Number(value.toFixed(digits));
}

function parseCliOptions(args: string[]): CliOptions {
  return {
    baseUrl:
      valueOf(args, "--base-url") ?? process.env.LANGUAGE_TOOLS_BASE_URL ?? "http://localhost:5173",
    iterations: positiveInteger(valueOf(args, "--iterations"), 20),
    warmup: nonNegativeInteger(valueOf(args, "--warmup"), 2),
    concurrency: positiveInteger(valueOf(args, "--concurrency"), 1),
    tenantNamespace: valueOf(args, "--tenant") ?? "language-tools-measurement",
    outputDir: valueOf(args, "--output-dir") ?? "artifacts/measurements",
    includeColdStart: !args.includes("--no-cold-start"),
    observeLocalContainer: args.includes("--observe-local-container"),
  };
}

function observeLocalContainer(options: CliOptions) {
  if (!options.observeLocalContainer) {
    return {
      status: "not-collected",
      reason:
        "Local Docker memory observation was not requested; Cloudflare production memory requires Cloudflare observability evidence.",
    };
  }

  const ps = spawnSync("docker", ["ps", "--format", "{{.ID}}\t{{.Names}}\t{{.Image}}"], {
    encoding: "utf8",
  });
  if (ps.status !== 0) {
    return {
      status: "gap",
      reason: "docker ps failed while observing the local backend container",
    };
  }
  const row = ps.stdout
    .split("\n")
    .map((line) => line.split("\t"))
    .find(
      ([id, name, image]) =>
        Boolean(id) &&
        ((name ?? "").includes("languagetoolbackend") ||
          (image ?? "").includes("languagetoolbackend")),
    );
  if (!row) {
    return {
      status: "gap",
      reason: "no running local LanguageTool backend container was found",
    };
  }

  const [id, name, image] = row;
  const stats = spawnSync("docker", ["stats", "--no-stream", "--format", "{{json .}}", id], {
    encoding: "utf8",
  });
  if (stats.status !== 0) {
    return {
      status: "gap",
      reason: "docker stats failed while observing the local backend container",
      container: { id, name, image },
    };
  }

  try {
    const parsed = JSON.parse(stats.stdout.trim()) as {
      CPUPerc?: string;
      MemUsage?: string;
      MemPerc?: string;
      PIDs?: string;
    };
    const [memoryUsage, memoryLimit] = (parsed.MemUsage ?? "").split("/").map((v) => v.trim());
    return {
      status: "observed-local-docker",
      observedAt: new Date().toISOString(),
      container: { id, name, image },
      memoryUsage,
      memoryUsageBytes: parseDockerSize(memoryUsage),
      memoryLimit,
      memoryLimitBytes: parseDockerSize(memoryLimit),
      memoryPercent: parsed.MemPerc,
      cpuPercent: parsed.CPUPerc,
      processCount: parsed.PIDs,
      interpretation:
        "Local Docker observation after the measurement run. The limit is host memory, not the Cloudflare instance allocation; use this only as lower-fidelity sizing evidence.",
    };
  } catch {
    return {
      status: "gap",
      reason: "docker stats output was not valid JSON",
      container: { id, name, image },
    };
  }
}

function parseDockerSize(value: string | undefined): number | undefined {
  if (!value) {
    return undefined;
  }
  const match = value.match(/^([0-9.]+)\s*([KMGT]i?B|B)$/i);
  if (!match) {
    return undefined;
  }
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const factors: Record<string, number> = {
    b: 1,
    kib: 1024,
    mib: 1024 ** 2,
    gib: 1024 ** 3,
    tib: 1024 ** 4,
    kb: 1000,
    mb: 1000 ** 2,
    gb: 1000 ** 3,
    tb: 1000 ** 4,
  };
  return factors[unit] === undefined ? undefined : round(amount * factors[unit], 0);
}

function nonNegativeInteger(value: string | undefined, fallback: number): number {
  if (!value) {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

function valueOf(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function positiveInteger(value: string | undefined, fallback: number): number {
  if (!value) {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
