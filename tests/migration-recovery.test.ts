import pg from "pg";
import { afterEach, expect, it, vi } from "vitest";
import { applyMigrations } from "../lib/db/apply-migrations.mjs";
import * as migrations from "../lib/db/migrate";
import { workflowServer } from "../lib/workflow-server";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("locks before reading versions and rolls back a failed migration before retrying", async () => {
  const commands: string[] = [];
  let fail = true;
  const client = Object.assign(new pg.Client(), {
    async query(sql: string) {
      commands.push(sql.trim());
      if (sql === "migration two" && fail) throw Error("Interrupted");
      return { rows: [{ version: 1 }] };
    },
  });
  const files = [
    { version: 1, name: "one", sql: "migration one" },
    { version: 2, name: "two", sql: "migration two" },
  ];
  await expect(applyMigrations(client, files)).rejects.toThrow("Interrupted");
  const first = [
    "begin isolation level read committed",
    expect.stringContaining("pg_advisory_xact_lock"),
    expect.stringMatching(/^create table if not exists studio_migrations/),
    "select version from studio_migrations",
    "migration two",
  ];
  expect(commands).toEqual([...first, "rollback"]);
  commands.length = 0;
  fail = false;
  expect(await applyMigrations(client, files)).toEqual(["two"]);
  expect(commands).toEqual([
    ...first,
    expect.stringMatching(/^insert into studio_migrations/),
    "commit",
  ]);
});

it("shares a failed workflow startup only until the next request", async () => {
  vi.stubEnv("STUDIO_HOSTED", "1");
  vi.stubEnv("DATABASE_URL", "unused");
  const start = vi
    .spyOn(migrations, "migratePostgres")
    .mockRejectedValueOnce(Error("Temporarily unavailable"))
    .mockRejectedValue(Error("New attempt"));
  const first = workflowServer();
  expect(workflowServer()).toBe(first);
  await expect(first).rejects.toThrow("Temporarily unavailable");
  await expect(workflowServer()).rejects.toThrow("New attempt");
  expect(start).toHaveBeenCalledTimes(2);
});
