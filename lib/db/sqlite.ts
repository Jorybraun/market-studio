import type { SQLInputValue } from "node:sqlite";
import type { Store } from "../store";
import type { Queryable, SqlValue } from "./sql";

const asSqlite = (values: SqlValue[]) => values as SQLInputValue[];

/** Async wrapper around the local SQLite workspace. */
export function sqliteQueryable(store: Store): Queryable {
  return {
    dialect: "sqlite",
    async exec(sql) {
      store.db.exec(sql);
    },
    async one<T>(sql: string, ...values: SqlValue[]) {
      return store.one<T>(sql, ...asSqlite(values));
    },
    async many<T>(sql: string, ...values: SqlValue[]) {
      return store.many<T>(sql, ...asSqlite(values));
    },
    async write(sql: string, ...values: SqlValue[]) {
      return store.write(sql, ...asSqlite(values));
    },
    async run(sql: string, ...values: SqlValue[]) {
      return Number(store.db.prepare(sql).run(...asSqlite(values)).changes);
    },
    async tx<T>(fn: () => Promise<T>) {
      store.db.exec("begin immediate");
      try {
        const value = await fn();
        store.db.exec("commit");
        return value;
      } catch (error) {
        store.db.exec("rollback");
        throw error;
      }
    },
  };
}
