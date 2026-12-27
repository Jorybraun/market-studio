import type { Store } from "../store";
import { hosted } from "../hosted";
import { postgresQueryable } from "./postgres";
import { sqliteQueryable } from "./sqlite";
import type { Queryable } from "./sql";

export function workspaceDb(store?: Store): Queryable {
  if (hosted()) return postgresQueryable;
  if (!store) throw Error("Local workspace needs the SQLite store");
  return sqliteQueryable(store);
}
