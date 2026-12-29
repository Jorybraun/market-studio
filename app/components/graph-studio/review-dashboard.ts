import type { Dashboard } from "../../../lib/workflow/dashboard";
import {
  accountRecords,
  type AccountEntry,
  type AccountRecord,
} from "./account-history";
import type { RunDataMode } from "./model";

export type ReviewedList = AccountEntry & { review: string };

function observation(value: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toISOString().slice(0, 10);
}
function select(record: AccountRecord, spec: Dashboard) {
  const evidence = record.history.flatMap(
    ({ row, number, revision, run, listName, question, list }) =>
      row.claims.flatMap((claim) => {
        if (spec.field !== "all" && claim.kind !== spec.field) return [];
        const date = observation(claim.observedAt);
        if (spec.observedFrom && (!date || date < spec.observedFrom)) return [];
        if (spec.observedThrough && (!date || date > spec.observedThrough))
          return [];
        return [
          { ...claim, date, number, revision, run, listName, question, list },
        ];
      }),
  );
  const supported = evidence.some((c) => c.verdict === "supported");
  const contrary = evidence.some((c) => c.verdict === "contradicted");
  const latest = evidence
    .flatMap((c) => (c.date ? [c.date] : []))
    .sort()
    .at(-1);
  // Packet-level gaps have no reliable field or observation time. Never
  // attribute an unrelated gap to a filtered slice.
  const gaps =
    spec.field === "all" && !spec.observedFrom && !spec.observedThrough
      ? [...new Set(record.history.flatMap((h) => h.row.gaps))]
      : [];
  const label = () => {
    if (!evidence.length) return "Unknown";
    if (spec.metric === "recency") return latest?.slice(0, 7) ?? "Undated";
    if (spec.metric === "contradictions")
      return contrary ? "Contrary evidence" : "No contradiction recorded";
    if (spec.metric === "gaps")
      return gaps.length ? "Gaps recorded" : "Has checked evidence";
    if (contrary && supported) return "Mixed";
    return contrary ? "Contradicted" : "Supported";
  };
  return { record, evidence, gaps, label: label() };
}
export type Contributor = ReturnType<typeof select>;

function group(title: string, rows: AccountEntry[], spec: Dashboard) {
  const records = accountRecords(rows);
  const separate = records.filter((r) => r.separate);
  const members = records
    .filter((r) => !r.separate)
    .map((r) => select(r, spec));
  const counts = new Map<string, Contributor[]>();
  for (const row of members) {
    const found = counts.get(row.label) ?? [];
    found.push(row);
    counts.set(row.label, found);
  }
  const buckets = [...counts]
    .map(([label, companies]) => ({ label, companies }))
    .sort((a, b) => {
      if (a.label === "Unknown") return 1;
      if (b.label === "Unknown") return -1;
      return spec.metric === "recency"
        ? b.label.localeCompare(a.label)
        : b.companies.length - a.companies.length ||
            a.label.localeCompare(b.label);
    });
  return { title, buckets, members, separate };
}

// Only reviewed packets supplied by the existing accounts API. A pin can
// narrow that set but can never introduce a row or cross the data boundary.
export function reviewedDashboard(
  spec: Dashboard,
  graph: string,
  mode: RunDataMode,
  entries: ReviewedList[],
) {
  if (mode === "unknown" || (spec.snapshot && mode !== spec.snapshot.mode))
    return {
      error: "This dashboard belongs to a different or unknown data mode.",
    } as const;
  const pin = spec.snapshot;
  const runPins = new Set(pin?.runs);
  const reviewPins = new Set(pin?.reviews);
  const eligible = entries.filter(
    (entry) =>
      entry.dataMode === mode &&
      (spec.population === "workspace" || entry.graph === graph) &&
      (!pin || (runPins.has(entry.run) && reviewPins.has(entry.review))),
  );
  const runs = [...new Set(eligible.map((entry) => entry.run))].sort();
  const reviews = eligible.map((entry) => entry.review).sort();
  if (
    new Set(reviews).size !== reviews.length ||
    reviews.some((ref) => !/^[a-f0-9]{64}$/.test(ref))
  )
    return {
      error: "A reviewed list has a missing or ambiguous reference.",
    } as const;
  if (
    pin &&
    (runs.length !== runPins.size || reviews.length !== reviewPins.size)
  )
    return {
      error:
        "A pinned reviewed list is unavailable. Refresh to start a new selection.",
    } as const;
  // The same graph can approve two identically named lists in one run.
  // Number just those duplicates consistently across refreshes and drill-in.
  const heading = (entry: ReviewedList) =>
    JSON.stringify([entry.run, entry.listName || entry.graph]);
  const matching = new Map<string, string[]>();
  for (const entry of eligible) {
    const key = heading(entry);
    if (!matching.has(key)) matching.set(key, []);
    matching.get(key)!.push(entry.review);
  }
  for (const refs of matching.values()) refs.sort();
  const lists = eligible.map((entry) => {
    const refs = matching.get(heading(entry))!;
    return refs.length === 1
      ? entry
      : {
          ...entry,
          listName:
            (entry.listName || entry.graph) +
            " · Approval " +
            (refs.indexOf(entry.review) + 1),
        };
  });
  const groups =
    spec.grouping === "by list"
      ? lists.map((entry) =>
          group(
            (entry.listName ?? entry.graph) +
              " · Run " +
              entry.number +
              " · r" +
              entry.revision,
            [entry],
            spec,
          ),
        )
      : [group("All selected lists", lists, spec)];
  const total =
    spec.grouping === "by list"
      ? group("All selected lists", lists, spec)
      : groups[0];
  const dates = total.members
    .flatMap((m) => m.evidence.flatMap((c) => (c.date ? [c.date] : [])))
    .sort();
  return {
    snapshot: { mode, runs, reviews },
    lists: eligible.length,
    total,
    groups,
    from: dates[0],
    through: dates.at(-1),
  };
}
