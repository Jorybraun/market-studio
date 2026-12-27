export type SqlValue =
  | string
  | number
  | bigint
  | boolean
  | null
  | Uint8Array
  | Buffer
  | Date;

export type SqlRow = Record<string, unknown>;

/** Shared async SQL surface. SQLite stays the local default; Postgres is hosted. */
export interface Queryable {
  dialect: "sqlite" | "postgres";
  exec(sql: string): Promise<void>;
  one<T>(sql: string, ...values: SqlValue[]): Promise<T | undefined>;
  many<T>(sql: string, ...values: SqlValue[]): Promise<T[]>;
  write(sql: string, ...values: SqlValue[]): Promise<number>;
  run(sql: string, ...values: SqlValue[]): Promise<number>;
  tx<T>(fn: () => Promise<T>): Promise<T>;
}

const placeholders = (sql: string) => {
  let index = 0;
  return sql.replace(/\?/g, () => "$" + ++index);
};

/** Translate the SQLite dialect this codebase already uses into Postgres. */
export function toPostgres(sql: string) {
  let next = sql;
  next = next.replace(
    /json_extract\(\s*([^,]+?)\s*,\s*'\$\.([^']+)'\s*\)/g,
    "(($1)::jsonb ->> '$2')",
  );
  next = next.replace(
    /json_each\(\s*([^,]+?)\s*,\s*'\$\.([^']+)'\s*\)/g,
    "jsonb_array_elements(($1)::jsonb -> '$2')",
  );
  next = next.replace(/\binsert or ignore\b/gi, "insert");
  next = next.replace(/\binsert or replace\b/gi, "insert");
  next = next.replace(/\border by rowid\b/gi, "order by 1");
  next = next.replace(/\br\.rowid\b/g, "r.id");
  next = next.replace(/\? is null/gi, "?::text is null");
  if (/^\s*insert or ignore\b/i.test(sql) && !/on conflict/i.test(next))
    next += " on conflict do nothing";
  return placeholders(next);
}

export function rewriteInsertIgnore(original: string, translated: string) {
  if (
    /^\s*insert or ignore\b/i.test(original) &&
    !/on conflict/i.test(translated)
  )
    return translated + " on conflict do nothing";
  return translated;
}
