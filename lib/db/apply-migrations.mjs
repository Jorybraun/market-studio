/**
 * The CLI and hosted workers can cold-start together. Acquire the same
 * transaction lock before even creating or reading the version table.
 * Releasing it on commit or rollback also works through a transaction pool.
 * @param {import("pg").Client} client
 * @param {readonly {version: number, name: string, sql: string}[]} migrations
 */
export async function applyMigrations(client, migrations) {
  await client.query("begin isolation level read committed");
  try {
    await client.query("select pg_advisory_xact_lock(872315)");
    await client.query(`
      create table if not exists studio_migrations(
        version integer primary key,
        applied_at timestamptz not null default now()
      )
    `);
    const { rows } = await client.query(
      "select version from studio_migrations",
    );
    const applied = new Set(rows.map((row) => row.version));
    const installed = [];
    for (const migration of migrations) {
      if (applied.has(migration.version)) continue;
      await client.query(migration.sql);
      await client.query("insert into studio_migrations(version) values($1)", [
        migration.version,
      ]);
      installed.push(migration.name);
    }
    await client.query("commit");
    return installed;
  } catch (error) {
    // A lost connection can also reject the rollback. Preserve the cause.
    await client.query("rollback").catch(() => {});
    throw error;
  }
}
