import type { EmployerResult } from "../ingest/employers";
import type { Company, DocumentRow, IngestRun, Plan } from "../ingest/plan";
import { nameKey, observe } from "./identity";

export type MarketEvidence = {
  documents: DocumentRow[];
  companies: Company[];
  employers?: EmployerResult[];
};

export function marketCoverage(
  run: Pick<IngestRun, "id" | "version" | "revision" | "branches">,
  plan: Plan,
  evidence: MarketEvidence,
) {
  const sources = new Map(plan.sources.map((s) => [s.id, s.kind]));
  const branches = new Map(
    run.branches
      .filter((b) => b.run === run.id)
      .map((b) => [b.source, b.state.status]),
  );
  const documents = new Map(
    evidence.documents
      .filter(
        (d) =>
          d.origin === "live" &&
          sources.has(d.source) &&
          branches.has(d.source),
      )
      .map((d) => [d.id, d]),
  );

  // A register record has one subject. A number printed on a site is
  // still an assertion, even when it appears in this run's register data.
  const subjects = new Map<number, number>();
  for (const row of evidence.companies)
    subjects.set(row.document, (subjects.get(row.document) ?? 0) + 1);
  const accounts = new Set<string>();
  let unresolvedNumbers = 0;
  for (const row of evidence.companies) {
    const doc = documents.get(row.document);
    if (!doc) continue;
    const trusted =
      doc.kind === "record" &&
      sources.get(doc.source) === "registry" &&
      subjects.get(doc.id) === 1 &&
      doc.observed === row.observed &&
      doc.url === row.url;
    const { accountId } = observe(row, doc.observed, undefined, trusted);
    if (accountId) accounts.add(accountId);
    else unresolvedNumbers++;
  }

  // Deduplicate posting labels only. Neither a label nor a shared
  // posting host can join a role to a registered account.
  const groups = new Map<string, EmployerResult[]>();
  const thesis = plan.brief.thesis;
  let skipped = 0;
  let leads = 0;
  for (const row of evidence.employers ?? []) {
    const doc = documents.get(row.document);
    const key = nameKey(row.employer);
    if (
      !thesis ||
      !key ||
      row.mode !== "saved" ||
      row.origin !== "live" ||
      row.run !== run.id ||
      row.version !== run.version ||
      row.revision !== run.revision ||
      plan.revision !== run.revision ||
      !doc ||
      doc.source !== row.agentId ||
      doc.hash !== row.hash ||
      doc.observed !== row.observed ||
      doc.url !== row.sourceUrl ||
      branches.get(row.agentId) !== row.coverage
    ) {
      skipped++;
      continue;
    }
    // A board slug or index lead is not a screened posting, even if its
    // label matches a posting we also saved.
    if (row.kind !== "posting") {
      leads++;
      continue;
    }
    const rows = groups.get(key) ?? [];
    rows.push(row);
    groups.set(key, rows);
  }
  const counts = { investigate: 0, exclude: 0, hold: 0 };
  const mixed = new Set<EmployerResult>();
  const unresolved = [...groups.values()].map((rows) => {
    let decision = rows[0].decision;
    if (rows.some((row) => row.decision !== decision)) {
      decision = "hold";
      for (const row of rows) mixed.add(row);
    }
    counts[decision]++;
    return {
      name: rows[0].employer,
      decision,
      documents: [...new Set(rows.map((row) => row.document))],
    };
  });
  return {
    accounts,
    unresolved,
    unresolvedNumbers,
    names: groups.size,
    mixed,
    counts,
    leads,
    skipped,
    fixtures: evidence.documents.filter((d) => d.origin === "fixture").length,
  };
}
