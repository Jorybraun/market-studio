import pg from "pg";
import { migrationUrl } from "../hosted";
import { hostedMigrations } from "./hosted-migrations";

let pending: Promise<void> | undefined;

export function listHostedMigrations() {
  return hostedMigrations;
}

export function migratePostgres() {
  pending ??= apply().catch((error) => {
    pending = undefined;
    const message =
      error instanceof Error ? error.message : "Postgres migration failed";
    console.error("Postgres migration failed:", message);
    throw error instanceof Error ? error : Error(message);
  });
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
        : { rejectUnauthorized: true },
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
    for (const migration of listHostedMigrations()) {
      if (applied.has(migration.version)) continue;
      await client.query("begin");
      try {
        await client.query(migration.sql);
        await client.query(
          "insert into studio_migrations(version) values($1)",
          [migration.version],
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
