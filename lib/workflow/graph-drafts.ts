import { randomUUID } from "node:crypto";
import type { Queryable } from "../db/sql";
import {
  graphDefinition,
  type GraphDefinition,
  type GraphLayout,
} from "./contract";

export type DraftSave = { draft: string; version: number; layout: GraphLayout };
export const consumeDraft =
  "delete from workflow_graph_drafts where draft=? and version=? and base_revision=? and expires>?";
export const staleDraft =
  "Draft expired or changed. Inspect the latest draft before editing.";

// MCP requests are stateless. Keep incomplete edits separate from saved
// revisions, which can receive events and be pinned by other graphs.
export function graphDrafts(db: Queryable, now: () => number) {
  const time = () => new Date(now()).toISOString();
  const expiry = () => new Date(now() + 86400000).toISOString();
  function encode(definition: GraphDefinition) {
    const json = JSON.stringify(definition);
    if (Buffer.byteLength(json) > 1_000_000)
      throw Error(
        "Draft exceeds 1 MB. Split the graph into smaller subgraphs.",
      );
    return json;
  }
  return {
    async begin(definition: GraphDefinition, baseRevision: number) {
      const draft = randomUUID();
      await db.run(
        "delete from workflow_graph_drafts where expires<=?",
        time(),
      );
      await db.run(
        "insert into workflow_graph_drafts(draft,version,base_revision,definition,expires) values(?,1,?,?,?)",
        draft,
        baseRevision,
        encode(definition),
        expiry(),
      );
      return { draft, version: 1 };
    },
    async read(draft: string, expected?: number) {
      const row = await db.one<{
        definition: string;
        version: number;
        base_revision: number;
      }>(
        "select definition,version,base_revision from workflow_graph_drafts where draft=? and expires>?",
        draft,
        time(),
      );
      if (!row || (expected !== undefined && row.version !== expected))
        throw Error(staleDraft);
      return {
        definition: graphDefinition.parse(JSON.parse(row.definition)),
        baseRevision: row.base_revision,
        version: row.version,
      };
    },
    async update(draft: string, version: number, definition: GraphDefinition) {
      const changed = await db.run(
        "update workflow_graph_drafts set definition=?,version=version+1,expires=? where draft=? and version=? and expires>?",
        encode(definition),
        expiry(),
        draft,
        version,
        time(),
      );
      if (!changed) throw Error(staleDraft);
      return { draft, version: version + 1 };
    },
  };
}
