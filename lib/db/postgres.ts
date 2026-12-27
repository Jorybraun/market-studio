import { AsyncLocalStorage } from "node:async_hooks";
import pg from "pg";
import { databaseUrl, hosted, tenantId } from "../hosted";
import {
  rewriteInsertIgnore,
  toPostgres,
  type Queryable,
  type SqlValue,
} from "./sql";

const { Pool } = pg;
// count(*) and bigserial values arrive as strings unless parsed.
pg.types.setTypeParser(20, (value) => Number(value));
pg.types.setTypeParser(1700, (value) => Number(value));

type Client = pg.PoolClient;

const tenantTx = new AsyncLocalStorage<Client>();

let pool: pg.Pool | undefined;

export function postgresPool() {
  if (!pool) {
    const url = databaseUrl();
    if (!url) throw Error("Set DATABASE_URL or POSTGRES_URL");
    pool = new Pool({
      connectionString: url,
      max: 4,
      idleTimeoutMillis: 10_000,
      ssl:
        url.includes("localhost") || url.includes("127.0.0.1")
          ? undefined
          : { rejectUnauthorized: true },
    });
  }
  return pool;
}

function client() {
  return tenantTx.getStore();
}

async function withClient<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const existing = client();
  if (existing) return fn(existing);
  const acquired = await postgresPool().connect();
  try {
    await acquired.query("begin");
    await acquired.query("select set_config('app.tenant_id', $1, true)", [
      tenantId(),
    ]);
    const value = await fn(acquired);
    await acquired.query("commit");
    return value;
  } catch (error) {
    try {
      await acquired.query("rollback");
    } catch {
      // The connection may already be broken.
    }
    throw error;
  } finally {
    acquired.release();
  }
}

function values(params: SqlValue[]) {
  return params.map((value) =>
    value instanceof Uint8Array && !Buffer.isBuffer(value)
      ? Buffer.from(value)
      : value,
  );
}

async function query(sql: string, params: SqlValue[]) {
  const text = rewriteInsertIgnore(sql, toPostgres(sql));
  return withClient((c) => c.query(text, values(params)));
}

export const postgresQueryable: Queryable = {
  dialect: "postgres",
  async exec(sql) {
    await withClient((c) => c.query(sql));
  },
  async one<T>(sql: string, ...params: SqlValue[]) {
    const result = await query(sql, params);
    return result.rows[0] as T | undefined;
  },
  async many<T>(sql: string, ...params: SqlValue[]) {
    const result = await query(sql, params);
    return result.rows as T[];
  },
  async write(sql: string, ...params: SqlValue[]) {
    const insert = /^\s*insert\b/i.test(sql) && !/\breturning\b/i.test(sql);
    const text = rewriteInsertIgnore(
      sql,
      toPostgres(insert ? sql + " returning *" : sql),
    );
    const result = await withClient((c) => c.query(text, values(params)));
    const row = result.rows[0] as Record<string, unknown> | undefined;
    if (!row) return 0;
    const id = row.id ?? row.seq ?? row.sequence;
    return typeof id === "number" ? id : Number(id ?? result.rowCount ?? 0);
  },
  async run(sql: string, ...params: SqlValue[]) {
    const result = await query(sql, params);
    return result.rowCount ?? 0;
  },
  async tx<T>(fn: () => Promise<T>) {
    if (client()) return fn();
    const acquired = await postgresPool().connect();
    try {
      await acquired.query("begin");
      await acquired.query("select set_config('app.tenant_id', $1, true)", [
        tenantId(),
      ]);
      const value = await tenantTx.run(acquired, fn);
      await acquired.query("commit");
      return value;
    } catch (error) {
      try {
        await acquired.query("rollback");
      } catch {
        // Ignore rollback failure after the original error.
      }
      throw error;
    } finally {
      acquired.release();
    }
  },
};

export async function closePostgres() {
  if (!pool) return;
  await pool.end();
  pool = undefined;
}

export function requireHostedDatabase() {
  if (!hosted()) throw Error("Postgres is only used for hosted storage");
  if (!databaseUrl())
    throw Error("Hosted Market Studio needs DATABASE_URL or POSTGRES_URL");
}
