#!/usr/bin/env node
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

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
      (row) => row.version,
    ),
  );
  const files = readdirSync(join(root, "migrations"))
    .filter((name) => /^\d+_.*\.sql$/.test(name))
    .sort();
  for (const file of files) {
    const version = Number(file.split("_")[0]);
    if (applied.has(version)) continue;
    const sql = readFileSync(join(root, "migrations", file), "utf8");
    await client.query("begin");
    try {
      await client.query(sql);
      await client.query("insert into studio_migrations(version) values($1)", [
        version,
      ]);
      await client.query("commit");
      console.log("Applied", file);
    } catch (error) {
      await client.query("rollback");
      throw error;
    }
  }
} finally {
  await client.end();
}
