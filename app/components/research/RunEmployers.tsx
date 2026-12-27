import { useState } from "react";
import { BuyerChecks } from "./BuyerChecks";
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
  row.document + row.url + row.title + row.employer;

// Employers found by this run's own sources, judged against its saved market.
export function RunEmployers({
  employers,
  version,
  open,
  markets = [],
  replay,
}: {
  employers: EmployerResult[];
  version?: IngestVersion;
  open: (document: number) => void;
  // Other saved versions of this workflow's market, and a replay of the
  // run's saved postings against one of them. Nothing is read again.
  markets?: IngestVersion[];
  replay?: (version: number) => Promise<ReplayResult[]>;
}) {
  const [other, setOther] = useState<{
    version?: IngestVersion;
    rows?: Map<string, ReplayResult>;
    error?: boolean;
  }>({});
  function compare(value: string) {
    const version = markets.find((m) => m.id === Number(value));
    setOther({ version });
    if (!version || !replay) return;
    replay(version.id)
      .then((rows) =>
        setOther((now) =>
          now.version === version
            ? { version, rows: new Map(rows.map((r) => [id(r), r])) }
            : now,
        ),
      )
      .catch(() =>
        setOther((now) =>
          now.version === version ? { version, error: true } : now,
        ),
      );
  }
  const changed = other.rows
    ? employers.filter(
        (row) => other.rows?.get(id(row))?.decision !== row.decision,
      ).length
    : 0;
  const rows = employers.toSorted(
    (a, b) => order.indexOf(a.decision) - order.indexOf(b.decision),
  );
  const lead = rows[0]?.decision === "investigate" && rows[0];
  return (
    <section className="saved-evidence" aria-label="Employers from this run">
      <h3>Employers from this run · {rows.length}</h3>
      <p>
        {!rows.length
          ? "This run saved no job postings to judge."
          : lead
            ? "Research " +
              lead.employer +
              " first. Investigate means worth researching, not cleared to approach."
            : "No employer is ready to research. Each hold is explained below."}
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
                  rows.length +
                  " decisions change under v" +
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
          <strong>
            {label[row.decision]} · {row.employer}
          </strong>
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
            {row.origin === "live" ? "Public page" : "Fixture, not evidence"} ·{" "}
            {row.agentId} · {row.coverage} · read{" "}
            {row.observed.slice(0, 16).replace("T", " ")} UTC · saved v
            {row.revision}
          </small>
          <Replayed
            row={row}
            other={other.rows?.get(id(row))}
            revision={other.version?.revision}
          />
          <button onClick={() => open(row.document)}>
            Saved receipt #{row.document}
          </button>
          <details>
            <summary>Buyer and agency checks</summary>
            <BuyerChecks result={row} version={version} />
          </details>
        </article>
      ))}
    </section>
  );
}

function Replayed({
  row,
  other,
  revision,
}: {
  row: EmployerResult;
  other?: ReplayResult;
  revision?: number;
}) {
  if (!other) return null;
  const same = other.decision === row.decision && other.reason === row.reason;
  return (
    <p className="rule-reason">
      <b>
        Under v{revision}:{" "}
        {same
          ? "unchanged"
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
