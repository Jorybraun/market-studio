import { execFile, execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type pg from "pg";
import { expect, it, vi } from "vitest";
import { BusinessContext, ReviewChanged } from "../lib/business/context";

async function raceMigrations(admin: pg.Client, env: NodeJS.ProcessEnv) {
  const { migratePostgres, listHostedMigrations } =
    await import("../lib/db/migrate");
  // Hold the shared lock until both migrators have reached it.
  await admin.query("select pg_advisory_lock(872315)");
  const pending = Promise.allSettled([
    promisify(execFile)(process.execPath, ["scripts/migrate.mjs"], { env }),
    migratePostgres(),
  ]);
  try {
    await expect
      .poll(
        async () => {
          const result = await admin.query(
            "select pid from pg_locks where locktype='advisory' and not granted",
          );
          return result.rowCount;
        },
        { timeout: 5000 },
      )
      .toBe(2);
  } finally {
    await admin.query("select pg_advisory_unlock(872315)");
    await pending;
  }
  for (const result of await pending)
    if (result.status === "rejected") throw result.reason;
  const versions = await admin.query(
    "select version from studio_migrations order by version",
  );
  expect(versions.rows).toEqual(
    listHostedMigrations().map(({ version }) => ({ version })),
  );
}

async function checkBusinessContext() {
  const { postgresQueryable: sql, closePostgres } =
    await import("../lib/db/postgres");
  const brief = {
    business: "Fictional Kilns",
    offer: "Shift logs",
    goals: "Review firing delays.",
    constraints: "",
    research: "",
    lessons: "",
  };
  const review = { op: "review", base: null, brief };
  const read = { op: "read" };
  const visible = () =>
    sql.many("select tenant_id from studio_business_context");
  try {
    vi.stubEnv("STUDIO_TENANT_ID", "kilns");
    expect(
      await sql.one(`
        select current_user as actor, tableowner <> current_user as separate_owner,
               row_security_active('studio_business_context') as protected
        from pg_tables where schemaname='public' and tablename='studio_business_context'
      `),
    ).toEqual({ actor: "brief_writer", separate_owner: true, protected: true });
    const a = new BusinessContext(sql, "kilns");
    const first = await a.handle(review);
    const linked = await a.handle({
      op: "attach",
      base: first.version,
      reference: {
        title: "Shift sample",
        summary: "Fictional loading schedule",
      },
    });
    const reference = linked.references[0].id;

    vi.stubEnv("STUDIO_TENANT_ID", "tiles");
    const b = new BusinessContext(sql, "tiles");
    expect(await visible()).toEqual([]);
    const other = await b.handle(review);
    expect(await visible()).toEqual([{ tenant_id: "tiles" }]);
    await expect(
      b.handle({ op: "revoke", base: other.version, reference }),
    ).rejects.toThrow(ReviewChanged);
    await expect(
      sql.run("update studio_business_context set tenant_id='other'"),
    ).rejects.toMatchObject({ code: "42501" });

    vi.stubEnv("STUDIO_TENANT_ID", "kilns");
    expect(await visible()).toEqual([{ tenant_id: "kilns" }]);
    expect(await a.handle(read)).toEqual(linked);
    const revoke = { op: "revoke", base: linked.version, reference };
    const writes = await Promise.allSettled([
      a.handle(revoke),
      a.handle(revoke),
    ]);
    expect(writes.filter((w) => w.status === "fulfilled")).toHaveLength(1);
    expect(writes.find((w) => w.status === "rejected")?.reason).toBeInstanceOf(
      ReviewChanged,
    );
    expect(await a.handle(read)).toMatchObject({ revision: 3, references: [] });
    vi.stubEnv("STUDIO_TENANT_ID", "tiles");
    expect(await b.handle(read)).toEqual(other);
  } finally {
    await closePostgres();
  }
}

// Opt in with STUDIO_LOCAL_POSTGRES_TEST=1 and initdb + pg_ctl on PATH.
it.skipIf(process.env.STUDIO_LOCAL_POSTGRES_TEST !== "1")(
  "concurrent CLI and hosted migrations preserve tenant isolation, revocation and conflicting edits on local Postgres",
  async () => {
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
        if (/^(PG|POSTGRES_|DATABASE_URL)/.test(key))
          vi.stubEnv(key, undefined);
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
      vi.stubEnv("DATABASE_URL", url("brief_writer"));
      const { default: pg } = await import("pg");
      const admin = new pg.Client({ connectionString: owner });
      await admin.connect();
      try {
        await raceMigrations(admin, { ...env, DATABASE_URL_UNPOOLED: owner });
        await admin.query(`
          create role brief_writer login nosuperuser nobypassrls;
          grant usage on schema public to brief_writer;
          grant select, insert, update on studio_business_context to brief_writer;
        `);
        await checkBusinessContext();
      } finally {
        await admin.end();
      }
    } finally {
      vi.unstubAllEnvs();
      if (existsSync(join(data, "postmaster.pid")))
        control("stop", "-m", "fast");
      rmSync(root, { recursive: true, force: true });
    }
  },
  45000,
);
