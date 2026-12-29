import { gbAccountId } from "../../../lib/registry/identity";
import type { RunDataMode } from "./model";
import type { ResearchRow } from "./research-list";

// One approved packet, projected with researchRows before it leaves the server.
export type AccountEntry = {
  run: string;
  number: number;
  graph: string;
  revision: number;
  dataMode: RunDataMode;
  listName?: string;
  question: string;
  rows: ResearchRow[];
};

type Appearance = Omit<AccountEntry, "rows"> & {
  list: number;
  row: ResearchRow;
};

type Group = {
  key: string;
  separate: string | null;
  history: Appearance[];
};

function keepSeparate(
  row: ResearchRow,
  mode: RunDataMode,
  duplicates: Set<string>,
) {
  const id = row.accountId;
  if (row.status === "held") return "Held for review";
  if (!id || !row.name.trim() || gbAccountId(id.slice(3)) !== id)
    return "Unresolved identity";
  if (duplicates.has(id)) return "Repeated ID in this list";
  if (mode !== "live" && mode !== "test") return "Data mode unknown";
  if (mode === "live" && row.claims.some((claim) => claim.fixture))
    return "Includes fixture evidence";
  return null;
}

export function accountRecords(entries: AccountEntry[]) {
  const groups = new Map<string, Group>();
  entries.forEach(({ rows, ...entry }, list) => {
    // A duplicate inside one packet is ambiguous. Isolate both occurrences,
    // including the first, even if another packet has a unique matching ID.
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const { accountId } of rows) {
      if (!accountId) continue;
      if (seen.has(accountId)) duplicates.add(accountId);
      seen.add(accountId);
    }
    rows.forEach((row, index) => {
      const separate = keepSeparate(row, entry.dataMode, duplicates);
      const key = separate
        ? `row:${list}:${index}`
        : `${entry.dataMode}:${row.accountId}`;
      const group: Group = groups.get(key) ?? { key, separate, history: [] };
      group.history.push({ ...entry, list, row });
      groups.set(key, group);
    });
  });

  return [...groups.values()]
    .map(({ history, ...group }) => {
      history.sort((a, b) => b.number - a.number);
      const claims = history.flatMap(({ row }) => row.claims);
      return {
        ...group,
        history,
        latest: history[0],
        runs: new Set(history.map((item) => item.run)).size,
        supported: claims.filter((c) => c.verdict === "supported").length,
        contradictions: claims.filter((c) => c.verdict === "contradicted")
          .length,
        gaps: history.reduce((sum, { row }) => sum + row.gaps.length, 0),
      };
    })
    .sort((a, b) => b.latest.number - a.latest.number);
}

export type AccountRecord = ReturnType<typeof accountRecords>[number];

export function matchesAccount(record: AccountRecord, search: string) {
  const query = search.trim().toLowerCase();
  return (
    !query ||
    record.history.some(({ row, graph, listName, question }) =>
      [
        row.name,
        row.accountId,
        graph,
        listName,
        question,
        ...row.gaps,
        ...row.claims.flatMap((c) => [c.kind, c.proposition, c.quote, c.url]),
      ].some((text) => text?.toLowerCase().includes(query)),
    )
  );
}
