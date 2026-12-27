import { useState } from "react";
import { BuyerChecks } from "./BuyerChecks";
import { EmployerApproach } from "./EmployerApproach";
import { savedHypothesis } from "../../../lib/research/buyer-checks";
import type {
  EmployerResult,
  ReplayResult,
} from "../../../lib/ingest/employers";
import type { IngestVersion } from "../../../lib/ingest/plan";

const order = ["investigate", "hold", "exclude"];
// A lead's URL drops its query; the saved source keeps a job ID carried there.
const link = (row: EmployerResult) =>
  row.sourceUrl.split(/[?#]/)[0] === row.url ? row.sourceUrl : row.url;
const label = { investigate: "Investigate", hold: "Hold", exclude: "Excluded" };
const id = (row: EmployerResult | ReplayResult) =>
  JSON.stringify([row.document, row.kind, row.url, row.title, row.employer]);
const evidenceType = {
  posting: "Public page",
  search: "Search result",
  link: "Board link",
};

export function postingTarget({
  document,
  hash,
}: Pick<EmployerResult, "document" | "hash">) {
  return `#posting-${document}-${hash}`;
}

// Employers found by this run's own sources, judged against its saved market.
export function RunEmployers({
  employers,
  mixed,
  version,
  open,
  markets = [],
  replay,
}: {
  employers: EmployerResult[];
  mixed?: ReadonlySet<EmployerResult>;
  version?: IngestVersion;
  open: (document: number) => void;
  // Other saved versions of this workflow's market, and a replay of the
  // run's saved postings against one of them. Nothing is read again.
  markets?: IngestVersion[];
  // Both lists come from one evaluation, so a posting that expired since
  // these results loaded is not counted as a market change.
  replay?: (
    version: number,
  ) => Promise<{ employers: EmployerResult[]; replayed: ReplayResult[] }>;
}) {
  const [other, setOther] = useState<{
    version?: IngestVersion;
    rows?: Map<string, { now: EmployerResult; then: ReplayResult }>;
    error?: boolean;
  }>({});
  function compare(value: string) {
    const version = markets.find((m) => m.id === Number(value));
    setOther({ version });
    if (!version || !replay) return;
    replay(version.id)
      .then(({ employers, replayed }) =>
        setOther((now) =>
          now.version === version
            ? {
                version,
                rows: new Map(
                  replayed.map((then, i) => [
                    id(then),
                    { now: employers[i], then },
                  ]),
                ),
              }
            : now,
        ),
      )
      .catch(() =>
        setOther((now) =>
          now.version === version ? { version, error: true } : now,
        ),
      );
  }
  const pairs = [...(other.rows?.values() ?? [])];
  const changed = pairs.filter(
    (p) => p.then.decision !== p.now.decision,
  ).length;
  const reasons = pairs.filter((p) => p.then.reason !== p.now.reason).length;
  const rows = employers.toSorted(
    (a, b) => order.indexOf(a.decision) - order.indexOf(b.decision),
  );
  const postings = rows.filter((row) => row.kind === "posting");
  const lead = postings.find(
    (row) => row.decision === "investigate" && !mixed?.has(row),
  );
  return (
    <section className="saved-evidence" aria-label="Job evidence from this run">
      <h3>Job evidence from this run</h3>
      <p>
        {!rows.length
          ? "This run saved no job postings to judge."
          : !postings.length
            ? "These are leads only. Board names do not identify employers."
            : lead
              ? "Research " +
                lead.employer +
                " first. Investigate means worth researching, not cleared to approach."
              : "No employer is ready to research. See the reasons below."}
      </p>
      {replay && markets.length > 0 && rows.length > 0 && (
        <div className="line wrap">
          <label>
            Compare saved market{" "}
            <select
              value={other.version?.id ?? ""}
              onChange={(e) => compare(e.target.value)}
            >
              <option value="">This run only · v{version?.revision}</option>
              {markets.map((m) => (
                <option key={m.id} value={m.id}>
                  v{m.revision}
                </option>
              ))}
            </select>
          </label>
          <small role="status">
            {other.error
              ? "Could not compare this saved market."
              : other.rows
                ? changed +
                  " of " +
                  pairs.length +
                  " decisions and " +
                  reasons +
                  " reasons change under v" +
                  other.version?.revision +
                  ". Same saved postings, nothing read again."
                : other.version
                  ? "Comparing…"
                  : "Edit and save the market, then compare it here on the same saved postings."}
          </small>
        </div>
      )}
      {rows.map((row) => (
        <article key={id(row)}>
          <strong
            tabIndex={-1}
            data-posting={
              row.kind === "posting" ? postingTarget(row) : undefined
            }
          >
            {row.kind === "posting"
              ? label[row.decision] + " · " + row.employer
              : (row.kind === "search" ? "Search lead" : "Link lead") +
                " · Board: " +
                row.employer}
          </strong>
          {mixed?.has(row) && (
            <p>
              Employer name on hold · Saved postings disagree. This decision
              applies to this role only.
            </p>
          )}
          <p>
            <a href={link(row)} target="_blank" rel="noreferrer">
              {row.title} ↗
            </a>
            {row.location && " · " + row.location}
          </p>
          <p>{row.reason}</p>
          {row.excerpt && row.excerpt !== row.title && (
            <blockquote>“{row.excerpt}”</blockquote>
          )}
          <small>
            {row.origin === "live"
              ? evidenceType[row.kind]
              : "Fixture, not evidence"}{" "}
            · {row.agentId} · {row.coverage} · observed{" "}
            {row.observed.slice(0, 16).replace("T", " ")} UTC · saved v
            {row.revision}
          </small>
          <Replayed
            pair={other.rows?.get(id(row))}
            revision={other.version?.revision}
          />
          <button onClick={() => open(row.document)}>
            Saved receipt #{row.document}
          </button>
          {row.kind === "posting" && savedHypothesis(row, version) && (
            <>
              <details>
                <summary>Buyer and agency checks</summary>
                <BuyerChecks result={row} version={version} />
              </details>
              <EmployerApproach row={row} />
            </>
          )}
        </article>
      ))}
    </section>
  );
}

function Replayed({
  pair,
  revision,
}: {
  pair?: { now: EmployerResult; then: ReplayResult };
  revision?: number;
}) {
  if (!pair) return null;
  const { now: row, then: other } = pair;
  const same = other.decision === row.decision && other.reason === row.reason;
  return (
    <p className="rule-reason">
      <b>
        Under v{revision}:{" "}
        {same
          ? "unchanged"
          : other.decision === row.decision
            ? "still " + label[row.decision] + ", for a different reason"
            : label[row.decision] + " → " + label[other.decision]}
      </b>
      {!same && (
        <>
          <br />
          {other.reason}
        </>
      )}
    </p>
  );
}
