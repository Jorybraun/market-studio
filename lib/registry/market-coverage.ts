import type { EmployerResult } from "../ingest/employers";
import type { Company, DocumentRow, IngestRun, Plan } from "../ingest/plan";
import { nameKey, observe } from "./identity";

export type MarketEvidence = {
  documents: DocumentRow[];
  companies: Company[];
  employers?: EmployerResult[];
};

export function marketCoverage(
  run: IngestRun,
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

  // Deduplicate labels for the screen only. Neither a label nor a shared
  // posting host can join a role to a registered account.
  const groups = new Map<string, EmployerResult["decision"]>();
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
    const previous = groups.get(key);
    groups.set(
      key,
      previous && previous !== row.decision ? "hold" : row.decision,
    );
  }
  const counts = { investigate: 0, exclude: 0, hold: 0 };
  for (const decision of groups.values()) counts[decision]++;
  return {
    accounts,
    unresolvedNumbers,
    names: groups.size,
    counts,
    leads,
    skipped,
    fixtures: evidence.documents.filter((d) => d.origin === "fixture").length,
  };
}
