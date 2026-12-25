import { randomBytes } from "node:crypto";
import process from "node:process";

import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

process.env.LANGUAGE_TOOLS_INPUT_KEK ??= `v1.${randomBytes(32).toString("base64")}`;
process.env.LANGUAGE_TOOLS_CACHE_KEY ??= `v1.${randomBytes(32).toString("base64")}`;

export default defineConfig({
  plugins: [cloudflare({ viteEnvironment: { name: "worker" } })],
  environments: {
    worker: {
      build: {
        sourcemap: true,
      },
    },
  },
});
