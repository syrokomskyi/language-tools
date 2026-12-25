import { readFileSync } from "node:fs";
import { REQUIRED_EVALUATION_MIGRATIONS } from "../src/lib/evaluation-store.js";

type SqliteStatement = {
  run(...params: unknown[]): { changes: number | bigint };
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
};

export type SqliteMigrationDatabase = {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
};

export function memoryD1(db: SqliteMigrationDatabase) {
  function prepared(query: string, params: unknown[]) {
    return {
      async run() {
        const result = db.prepare(query).run(...params);
        return { meta: { changes: Number(result.changes) } };
      },
      async first() {
        return db.prepare(query).get(...params);
      },
      async all() {
        return { results: db.prepare(query).all(...params) };
      },
    };
  }

  return {
    prepare(query: string) {
      return {
        bind(...params: unknown[]) {
          return prepared(query, params);
        },
        run: () => prepared(query, []).run(),
        first: () => prepared(query, []).first(),
        all: () => prepared(query, []).all(),
      };
    },
  };
}

export function createMigrationBookkeepingFixture(db: SqliteMigrationDatabase): void {
  db.exec(`CREATE TABLE IF NOT EXISTS "d1_migrations"(
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT UNIQUE,
    applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
  )`);
}

export function applyEvaluationMigrationFixture(db: SqliteMigrationDatabase): void {
  createMigrationBookkeepingFixture(db);
  for (const name of REQUIRED_EVALUATION_MIGRATIONS) {
    const migrationSql = readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8");
    db.exec(migrationSql);
    db.exec(`INSERT INTO d1_migrations (name) VALUES ('${name}')`);
  }
}
