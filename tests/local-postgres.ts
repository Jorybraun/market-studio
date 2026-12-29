import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type pg from "pg";
import { vi } from "vitest";

export async function withLocalPostgres(
  check: (admin: pg.Client, env: NodeJS.ProcessEnv) => Promise<void>,
) {
  const root = mkdtempSync(join(tmpdir(), "studio-pg-"));
  const data = join(root, "data");
  const env: NodeJS.ProcessEnv = {
    HOME: root,
    PATH: process.env.PATH,
    LC_ALL: "C",
    NODE_ENV: "test",
  };
  const control = (...args: string[]) =>
    execFileSync("pg_ctl", ["-D", data, "-w", "-t", "10", ...args], { env });
  try {
    execFileSync(
      "initdb",
      [
        "-D",
        data,
        "-U",
        "fixture_owner",
        "--no-sync",
        "--encoding=UTF8",
        "--auth-local=trust",
        "--auth-host=reject",
      ],
      { env },
    );
    appendFileSync(
      join(data, "postgresql.conf"),
      `\nlisten_addresses = ''\nunix_socket_directories = '${root.replaceAll("'", "''")}'\n`,
    );
    control("start", "-l", join(root, "postgres.log"));
    // No inherited database configuration, machine credentials or TCP hosts.
    for (const key of Object.keys(process.env))
      if (/^(PG|POSTGRES_|DATABASE_URL)/.test(key)) vi.stubEnv(key, undefined);
    const url = (user: string) =>
      "postgresql:///postgres?" +
      new URLSearchParams({
        user,
        host: root,
        port: "5432",
        sslmode: "disable",
      });
    const owner = url("fixture_owner");
    vi.stubEnv("DATABASE_URL_UNPOOLED", owner);
    vi.stubEnv("DATABASE_URL", url("fixture_writer"));
    const { default: pg } = await import("pg");
    const admin = new pg.Client({ connectionString: owner });
    await admin.connect();
    try {
      await admin.query(
        "create role fixture_writer login nosuperuser nobypassrls",
      );
      await check(admin, { ...env, DATABASE_URL_UNPOOLED: owner });
    } finally {
      await admin.end();
    }
  } finally {
    vi.unstubAllEnvs();
    if (existsSync(join(data, "postmaster.pid"))) control("stop", "-m", "fast");
    rmSync(root, { recursive: true, force: true });
  }
}
