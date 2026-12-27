import { BuyerChecks } from "./BuyerChecks";
import { EmployerApproach } from "./EmployerApproach";
import { savedHypothesis } from "../../../lib/research/buyer-checks";
import type { EmployerResult } from "../../../lib/ingest/employers";
import type { IngestVersion } from "../../../lib/ingest/plan";

const order = ["investigate", "hold", "exclude"];
// A lead's URL drops its query; the saved source keeps a job ID carried there.
const link = (row: EmployerResult) =>
  row.sourceUrl.split(/[?#]/)[0] === row.url ? row.sourceUrl : row.url;
const label = { investigate: "Investigate", hold: "Hold", exclude: "Excluded" };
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
}: {
  employers: EmployerResult[];
  mixed?: ReadonlySet<EmployerResult>;
  version?: IngestVersion;
  open: (document: number) => void;
}) {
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
      {rows.map((row) => (
        <article
          key={JSON.stringify([row.document, row.url, row.title, row.employer])}
        >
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
