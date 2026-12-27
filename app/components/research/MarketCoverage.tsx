import { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { IngestRun, Plan, Source } from "../../../lib/ingest/plan";
import type { marketCoverage } from "../../../lib/registry/market-coverage";
import { EmployerLists } from "./EmployerLists";

export function MarketCoverage({
  run,
  config,
  market,
  coverage,
  open,
}: {
  run: IngestRun;
  config: Plan;
  market: ReturnType<typeof marketCoverage>;
  coverage: { source: Source; status: string }[];
  open: (document: number) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const {
    accounts,
    unresolvedNumbers,
    names,
    counts,
    fixtures,
    skipped,
    leads,
  } = market;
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
        {names > 0 && (
          <>
            {" "}
            · <b>{names}</b> unresolved employer{" "}
            {names === 1 ? "name" : "names"}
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
      ) : names ? (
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
        <small>
          {leads} {leads === 1 ? "lead" : "leads"} · Not counted as employers or
          ICP matches
        </small>
      )}
      {fixtures > 0 && <small>Fixture documents omitted: {fixtures}</small>}
      {skipped > 0 && (
        <small>
          Employer results without matching public receipts omitted: {skipped}
        </small>
      )}
      {!fixtures && (accounts.size > 0 || names > 0) && (
        <EmployerLists
          key={run.id + ":" + run.epoch}
          run={run.id}
          epoch={run.epoch}
          expected={market.unresolved.map((row) => row.decision)}
          open={open}
        />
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
          {names > 0 && (
            <p>
              Each distinct employer name from public postings counts once.
              Mixed decisions stay on hold.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
