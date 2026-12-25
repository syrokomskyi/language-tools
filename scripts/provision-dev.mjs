#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const forwarded = process.argv.slice(2);
const args = forwarded[0] === "--" ? forwarded.slice(1) : forwarded;
const result = spawnSync(
  process.execPath,
  [join(root, "scripts/provision-cloudflare.mjs"), "--environment", "development", ...args],
  {
    cwd: root,
    env: process.env,
    stdio: "inherit",
  },
);
if (result.error) {
  throw result.error;
}
process.exit(result.status ?? 1);
