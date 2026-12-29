#!/usr/bin/env node
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { applyMigrations } from "../lib/db/apply-migrations.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const url =
  process.env.DATABASE_URL_UNPOOLED ||
  process.env.POSTGRES_URL_NON_POOLING ||
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL;

if (!url) {
  console.error("Set DATABASE_URL or POSTGRES_URL before migrating.");
  process.exit(1);
}

const client = new pg.Client({
  connectionString: url,
  ssl:
    url.includes("localhost") || url.includes("127.0.0.1")
      ? undefined
      : { rejectUnauthorized: true },
});

await client.connect();
try {
  const files = readdirSync(join(root, "migrations"))
    .filter((name) => /^\d+_.*\.sql$/.test(name))
    .sort()
    .map((name) => ({
      version: Number(name.split("_")[0]),
      name,
      sql: readFileSync(join(root, "migrations", name), "utf8"),
    }));
  for (const file of await applyMigrations(client, files))
    console.log("Applied", file);
} finally {
  await client.end();
}
