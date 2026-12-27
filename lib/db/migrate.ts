import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { migrationUrl } from "../hosted";

let pending: Promise<void> | undefined;

export function migratePostgres() {
  pending ??= apply();
  return pending;
}

async function apply() {
  const url = migrationUrl();
  if (!url) throw Error("Set DATABASE_URL or POSTGRES_URL");
  const client = new pg.Client({
    connectionString: url,
    ssl:
      url.includes("localhost") || url.includes("127.0.0.1")
        ? undefined
        : { rejectUnauthorized: false },
  });
  await client.connect();
  try {
    await client.query(`
      create table if not exists studio_migrations(
        version integer primary key,
        applied_at timestamptz not null default now()
      )
    `);
    const applied = new Set(
      (await client.query("select version from studio_migrations")).rows.map(
        (row: { version: number }) => row.version,
      ),
    );
    const files = readdirSync(join(process.cwd(), "migrations"))
      .filter((name) => /^\d+_.*\.sql$/.test(name))
      .sort();
    for (const file of files) {
      const version = Number(file.split("_")[0]);
      if (applied.has(version)) continue;
      const sql = readFileSync(join(process.cwd(), "migrations", file), "utf8");
      await client.query("begin");
      try {
        await client.query(sql);
        await client.query(
          "insert into studio_migrations(version) values($1)",
          [version],
        );
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        throw error;
      }
    }
  } finally {
    await client.end();
  }
}
