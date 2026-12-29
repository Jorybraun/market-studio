import pg from "pg";
import { applyMigrations } from "./apply-migrations.mjs";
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
    await applyMigrations(client, listHostedMigrations());
  } finally {
    await client.end();
  }
}
