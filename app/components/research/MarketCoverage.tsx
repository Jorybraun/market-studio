import { useMemo, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type {
  IngestRun,
  IngestVersion,
  Source,
} from "../../../lib/ingest/plan";
import {
  marketCoverage,
  type MarketEvidence,
} from "../../../lib/registry/market-coverage";

const decisions = {
  investigate: "Potential match",
  hold: "Hold",
  exclude: "Excluded",
};

export function MarketCoverage({
  run,
  savedVersion,
  data,
  coverage,
}: {
  run: IngestRun;
  savedVersion: IngestVersion;
  data: MarketEvidence;
  coverage: { source: Source; status: string }[];
}) {
  const [expanded, setExpanded] = useState(false);
  const { config } = savedVersion;
  const {
    accounts,
    unresolvedNumbers,
    labels,
    counts,
    fixtures,
    skipped,
    leads,
  } = useMemo(() => marketCoverage(run, config, data), [run, config, data]);
  const { thesis, geography, question } = config.brief;
  const complete = coverage.filter((c) => c.status === "complete").length;
  const Chevron = expanded ? ChevronUp : ChevronDown;
  return (
    <section className="surface site-queue" aria-label="Market coverage">
      <div className="line wrap">
        <h3>Market coverage</h3>
        <span className="pill push">TAM · Not sized</span>
      </div>
      <small>
        {geography === "GB" ? "United Kingdom" : "Any location"} · v
        {run.revision} · {complete} of {coverage.length} sources complete
      </small>
      <div>
        <b>{accounts.size}</b> registered{" "}
        {accounts.size === 1 ? "account" : "accounts"} observed
        {labels.length > 0 && (
          <>
            {" "}
            · <b>{labels.length}</b> unresolved employer{" "}
            {labels.length === 1 ? "name" : "names"}
          </>
        )}
        {unresolvedNumbers > 0 && (
          <small>
            Unresolved company number references: {unresolvedNumbers}
          </small>
        )}
      </div>
      {!thesis ? (
        <small>ICP unknown · No profile saved for this version.</small>
      ) : labels.length ? (
        <div>
          <b>Provisional ICP fit</b> · By name, not legal identity
          <div>
            {counts.investigate} potential{" "}
            {counts.investigate === 1 ? "match" : "matches"} · {counts.exclude}{" "}
            excluded · {counts.hold} on hold
          </div>
        </div>
      ) : (
        <small>ICP unknown · No employer postings to assess.</small>
      )}
      {leads > 0 && (
        <small>Lead observations outside the ICP screen: {leads}</small>
      )}
      {fixtures > 0 && <small>Fixture documents omitted: {fixtures}</small>}
      {skipped > 0 && (
        <small>
          Employer results without matching public receipts omitted: {skipped}
        </small>
      )}
      <div>
        <button
          className="quiet"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          Scope and count details <Chevron size={14} />
        </button>
      </div>
      {expanded && (
        <div>
          <b>Market</b> · {thesis?.segment ?? question}
          {thesis && (
            <>
              <p>
                <b>ICP</b> · {thesis.icp}
              </p>
              <p>
                <b>Exclusions</b> · {thesis.exclusions}
              </p>
            </>
          )}
          <small>
            {coverage.map((c) => c.source.id + ": " + c.status).join(" · ")}
          </small>
          <p>
            Saved sources cover only this run, not the whole market. Each exact
            GB registration counts once. Sites, jobs and names cannot verify an
            account or its ICP fit.
          </p>
          {accounts.size > 0 && (
            <small>Registration numbers: {[...accounts].join(", ")}</small>
          )}
          {labels.length > 0 && (
            <>
              <p>
                Each distinct employer name counts once. Mixed decisions stay on
                hold.
              </p>
              {labels.map(({ name, decision, mixed, rows }) => (
                <p key={name}>
                  <b>{name}</b> · {decisions[decision]}
                  {mixed && " · Mixed evidence"}
                  {rows.map((row, index) => (
                    <small key={index}>
                      #{row.document} · {row.observed.slice(0, 10)} ·{" "}
                      {row.reason}
                    </small>
                  ))}
                </p>
              ))}
            </>
          )}
        </div>
      )}
    </section>
  );
}
