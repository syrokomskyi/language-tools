import { readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  countInflightEvaluations,
  REQUIRED_EVALUATION_MIGRATIONS,
} from "../src/lib/evaluation-store.js";
import {
  applyEvaluationMigrationFixture,
  createMigrationBookkeepingFixture,
  memoryD1,
  type SqliteMigrationDatabase,
} from "./evaluation-migration-utils.js";

function databaseAndEnv() {
  const db = new DatabaseSync(":memory:") as unknown as SqliteMigrationDatabase;
  return {
    db,
    env: { EVALUATION_DB: memoryD1(db) } as unknown as Env,
  };
}

describe("evaluation D1 migrations", () => {
  it("declares every checked-in migration file as runtime-required", () => {
    const migrationFiles = readdirSync(new URL("../migrations/", import.meta.url))
      .filter((name) => name.endsWith(".sql"))
      .sort();
    expect(migrationFiles).toEqual([...REQUIRED_EVALUATION_MIGRATIONS]);
  });

  it("fails closed when migration bookkeeping is absent", async () => {
    const { env } = databaseAndEnv();
    await expect(countInflightEvaluations(env, "token\u001fa")).rejects.toThrow(/not migrated/);
  });

  it("fails closed when a required migration is missing from bookkeeping", async () => {
    const { db, env } = databaseAndEnv();
    createMigrationBookkeepingFixture(db);
    await expect(countInflightEvaluations(env, "token\u001fa")).rejects.toThrow(
      /missing required migration\(s\): 0001_initial_evaluation_schema\.sql/,
    );
  });

  it("applies the real baseline migration before evaluation-store access", async () => {
    const { db, env } = databaseAndEnv();
    applyEvaluationMigrationFixture(db);
    await expect(countInflightEvaluations(env, "token\u001fa")).resolves.toEqual({
      tenantInflight: 0,
      globalInflight: 0,
    });
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => (row as { name: string }).name);
    expect(tables).toEqual(
      expect.arrayContaining([
        "d1_migrations",
        "evaluations",
        "evaluation_input_artifacts",
        "interactive_check_metering",
      ]),
    );
  });
});
