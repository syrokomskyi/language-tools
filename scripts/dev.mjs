#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const workerDir = join(root, "packages/worker");
const rawForwardedArgs = process.argv.slice(2);
const forwardedArgs = rawForwardedArgs[0] === "--" ? rawForwardedArgs.slice(1) : rawForwardedArgs;
const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const cfArgs = ["--dir", workerDir, "exec", "cf", "dev", "--mode", "development"];
if (forwardedArgs.length > 0) {
  cfArgs.push("--", ...forwardedArgs);
}

const child = spawn(pnpm, cfArgs, {
  cwd: root,
  env: {
    ...process.env,
    LANGUAGE_TOOLS_LOCAL_ACCESS_SIMULATION: "1",
  },
  stdio: "inherit",
});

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
