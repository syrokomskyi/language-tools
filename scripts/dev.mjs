#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const workerDir = join(root, "packages/worker");
const rawForwardedArgs = process.argv.slice(2);
const forwardedArgs = rawForwardedArgs[0] === "--" ? rawForwardedArgs.slice(1) : rawForwardedArgs;
const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const defaultLocalD1DatabaseId = "7ca1d1db-0000-4000-8000-000000000001";
const localD1DatabaseId =
  process.env.LANGUAGE_TOOLS_LOCAL_D1_DATABASE_ID ?? defaultLocalD1DatabaseId;
if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(localD1DatabaseId)) {
  throw new Error("LANGUAGE_TOOLS_LOCAL_D1_DATABASE_ID must be a UUID when set.");
}
const cfArgs = ["--dir", workerDir, "exec", "cf", "dev", "--mode", "development"];
if (forwardedArgs.length > 0) {
  cfArgs.push("--", ...forwardedArgs);
}

ensureLocalWorkerSecrets();

const contractBuild = spawnSync(pnpm, ["--filter", "@warpgogol/language-tools", "build"], {
  cwd: root,
  env: process.env,
  stdio: "inherit",
});
if (contractBuild.status !== 0) {
  process.exit(contractBuild.status ?? 1);
}

applyLocalD1Migrations(localD1DatabaseId);

const child = spawn(pnpm, cfArgs, {
  cwd: root,
  env: {
    ...process.env,
    LANGUAGE_TOOLS_LOCAL_ACCESS_SIMULATION: "1",
    LANGUAGE_TOOLS_DEV_D1_DATABASE_ID: localD1DatabaseId,
  },
  stdio: "inherit",
});

function applyLocalD1Migrations(databaseId) {
  const migrationApply = spawnSync(
    pnpm,
    [
      "--dir",
      workerDir,
      "exec",
      "cf",
      "d1",
      "migrations",
      "apply",
      databaseId,
      "--local",
      "--dir",
      join(workerDir, "migrations"),
    ],
    {
      cwd: root,
      env: process.env,
      stdio: "inherit",
    },
  );
  if (migrationApply.status !== 0) {
    process.exit(migrationApply.status ?? 1);
  }
}

function validVersionedKey(value) {
  if (!value?.startsWith("v1.")) {
    return false;
  }
  try {
    return Buffer.from(value.slice(3), "base64").length === 32;
  } catch {
    return false;
  }
}

function secretLine(existing, name) {
  return existing.match(new RegExp(String.raw`^${name}=(\S+)\s*$`, "m"));
}

function ensureLocalWorkerSecrets() {
  const devVarsPath = join(workerDir, ".dev.vars");
  const fileExists = existsSync(devVarsPath);
  const existing = fileExists ? readFileSync(devVarsPath, "utf8") : "";
  const names = ["LANGUAGE_TOOLS_INPUT_KEK", "LANGUAGE_TOOLS_CACHE_KEY"];
  const values = new Map();
  const malformed = [];
  for (const name of names) {
    const match = secretLine(existing, name);
    if (match && validVersionedKey(match[1])) {
      values.set(name, match[1]);
    } else if (match) {
      malformed.push(name);
    } else if (validVersionedKey(process.env[name])) {
      values.set(name, process.env[name]);
    } else {
      values.set(name, `v1.${randomBytes(32).toString("base64")}`);
    }
  }
  if (malformed.length > 0) {
    throw new Error(
      `${devVarsPath} contains malformed ${malformed.join(", ")}; fix or remove it deliberately instead of rotating protected local state silently`,
    );
  }
  const missing = names.filter((name) => !secretLine(existing, name));
  if (missing.length === 0) {
    return;
  }

  const lines = missing.map((name) => `${name}=${values.get(name)}\n`).join("");
  if (fileExists) {
    appendFileSync(
      devVarsPath,
      `${existing.endsWith("\n") || existing.length === 0 ? "" : "\n"}${lines}`,
      { mode: 0o600 },
    );
  } else {
    writeFileSync(devVarsPath, `# Local-only Worker secrets. Never commit this file.\n${lines}`, {
      mode: 0o600,
    });
  }
  chmodSync(devVarsPath, 0o600);
  console.error(`[dev] generated local-only ${missing.join(", ")} in packages/worker/.dev.vars`);
}

const mitigatedContainers = new Set();
const sidecarMitigationEnabled = isSidecarMitigationEnabled();
let bridgeCidr;
let stopping = false;

function isSidecarMitigationEnabled() {
  const override = process.env.LANGUAGE_TOOLS_CONTAINER_SIDECAR_MITIGATION;
  if (override === "1") {
    return true;
  }
  if (override === "0") {
    return false;
  }
  try {
    return readFileSync("/proc/sys/net/ipv4/conf/all/src_valid_mark", "utf8").trim() === "1";
  } catch {
    return false;
  }
}

function docker(args) {
  return spawnSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function getBridgeCidr() {
  if (bridgeCidr) {
    return bridgeCidr;
  }
  const result = docker([
    "network",
    "inspect",
    "bridge",
    "--format",
    "{{range .IPAM.Config}}{{.Subnet}} {{end}}",
  ]);
  bridgeCidr = result.status === 0 ? result.stdout.split(/\s+/).find(Boolean) : undefined;
  return bridgeCidr;
}

function mitigateProxy(id, name) {
  if (mitigatedContainers.has(id)) {
    return;
  }
  const cidr = getBridgeCidr();
  if (!cidr) {
    return;
  }
  const ruleArgs = ["-t", "mangle", "-C", "PREROUTING", "-s", cidr, "-d", cidr, "-j", "RETURN"];
  const exists = docker(["exec", id, "iptables", ...ruleArgs]);
  if (exists.status === 0) {
    mitigatedContainers.add(id);
    return;
  }
  const insert = docker([
    "exec",
    id,
    "iptables",
    "-t",
    "mangle",
    "-I",
    "PREROUTING",
    "1",
    "-s",
    cidr,
    "-d",
    cidr,
    "-j",
    "RETURN",
  ]);
  if (insert.status === 0) {
    mitigatedContainers.add(id);
    console.error(
      `[dev] inserted local container bridge bypass in ${name}; workaround for workerd local-development sidecar issue`,
    );
  }
}

function scanProxies() {
  if (stopping) {
    return;
  }
  const result = docker(["ps", "--format", "{{.ID}} {{.Names}}"]);
  if (result.status !== 0) {
    return;
  }
  for (const line of result.stdout.split("\n")) {
    const [id, ...nameParts] = line.trim().split(/\s+/);
    const name = nameParts.join(" ");
    if (id && name.startsWith("workerd-") && name.endsWith("-proxy")) {
      mitigateProxy(id, name);
    }
  }
}

const interval = sidecarMitigationEnabled ? setInterval(scanProxies, 250) : undefined;
if (sidecarMitigationEnabled) {
  console.error(
    "[dev] local container sidecar mitigation enabled because net.ipv4.conf.all.src_valid_mark=1",
  );
  scanProxies();
}

function stop(signal) {
  stopping = true;
  if (interval) {
    clearInterval(interval);
  }
  if (!child.killed) {
    child.kill(signal);
  }
}

process.on("SIGINT", () => stop("SIGINT"));
process.on("SIGTERM", () => stop("SIGTERM"));

child.on("exit", (code, signal) => {
  stopping = true;
  if (interval) {
    clearInterval(interval);
  }
  if (signal) {
    process.exitCode = signal === "SIGINT" ? 130 : 143;
    return;
  }
  process.exitCode = code ?? 1;
});
