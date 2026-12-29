"use client";

import { ArrowUpRight, ChevronRight, Search } from "lucide-react";
import { useMemo, useState } from "react";
import {
  accountRecords,
  matchesAccount,
  type AccountEntry,
  type AccountRecord,
} from "./account-history";
import type { ResearchRow } from "./research-list";

type OpenRun = (id: string) => void;
const modes = {
  live: "Workspace",
  test: "Fictional test data",
  unknown: "Data mode unknown",
};
const filters = [
  ["All records", () => true],
  ["Multiple runs", (r) => r.runs > 1],
  ["Contradictions", (r) => r.contradictions > 0],
  ["Open questions", (r) => r.gaps > 0],
  ["Kept separate", (r) => !!r.separate],
] satisfies [string, (record: AccountRecord) => boolean][];

function Evidence({ row }: { row: ResearchRow }) {
  return (
    <>
      {row.claims.map((claim, index) => (
        <div key={index} className="gs-account-claim">
          <h4 className="gs-verdict" data-status={claim.verdict}>
            {claim.verdict === "supported" ? "Supported" : "Contradicted"} ·{" "}
            {claim.kind.replaceAll("_", " ")}
          </h4>
          <p>{claim.proposition}</p>
          <blockquote>{claim.quote}</blockquote>
          {claim.url && (
            <a href={claim.url} target="_blank" rel="noreferrer">
              {new URL(claim.url).hostname}
              <ArrowUpRight size={13} aria-hidden />
            </a>
          )}
          <small>
            {claim.fixture && "Fixture source · "}
            {claim.dated
              ? "Source dated " + claim.dated
              : "Source date unknown"}
            {" · "}
            {claim.observedAt
              ? "Observed " + claim.observedAt
              : "Observation date unknown"}
          </small>
        </div>
      ))}
      {row.gaps.length > 0 && (
        <>
          <h4>{row.status === "held" ? "Reason held" : "Open questions"}</h4>
          <ul>
            {row.gaps.map((gap, i) => (
              <li key={i}>{gap}</li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function CompanyHistory({
  record,
  openRun,
}: {
  record: AccountRecord;
  openRun: OpenRun;
}) {
  const { latest, separate, history, supported, contradictions, gaps } = record;
  return (
    <section className="gs-research-detail" aria-label="Company history">
      <small>
        {latest.row.accountId || "No account ID"} · {modes[latest.dataMode]}
      </small>
      <h3>{latest.row.name || "Unnamed company"}</h3>
      {separate && <p>Kept separate · {separate}</p>}
      <p className="gs-account-counts">
        {supported} supported · {contradictions} contradicted · {gaps} open
      </p>
      {history.map(
        ({ list, listName, question, graph, revision, run, number, row }) => (
          <article key={list}>
            <div className="gs-line">
              <span>
                <strong>{listName || graph}</strong>
                <small>
                  {graph} · Revision {revision}
                </small>
              </span>
              <button onClick={() => openRun(run)}>Open run {number}</button>
            </div>
            <p>{question}</p>
            {row.name !== latest.row.name && (
              <p>Listed as {row.name || "Unnamed company"}</p>
            )}
            <Evidence row={row} />
          </article>
        ),
      )}
    </section>
  );
}

export function AccountHistory({
  entries,
  openRun,
}: {
  entries: AccountEntry[];
  openRun: OpenRun;
}) {
  const [search, setSearch] = useState("");
  const [list, setList] = useState("");
  const [filter, setFilter] = useState(0);
  const [selection, setSelection] = useState("");
  const records = useMemo(() => accountRecords(entries), [entries]);
  const matches = useMemo(
    () =>
      records.filter(
        (record) =>
          (!list ||
            record.history.some((item) => item.list === Number(list))) &&
          matchesAccount(record, search),
      ),
    [list, records, search],
  );
  const results = matches.filter(filters[filter][1]);
  const active = results.find((r) => r.key === selection) ?? results[0];
  return (
    <section className="gs-research gs-accounts" aria-label="Companies">
      <div className="gs-research-title">
        <div>
          <small>
            {entries.length} approved {entries.length === 1 ? "list" : "lists"}
          </small>
          <h2>Companies</h2>
        </div>
      </div>
      <div className="gs-research-tools">
        <label>
          <Search size={16} aria-hidden />
          <input
            type="search"
            aria-label="Search company history"
            placeholder="Search companies, IDs or evidence"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <select
          aria-label="Filter by list"
          value={list}
          onChange={(e) => setList(e.target.value)}
        >
          <option value="">All lists</option>
          {entries.map(({ listName, graph, number }, i) => (
            <option key={i} value={i}>
              {listName || graph} · Run {number}
            </option>
          ))}
        </select>
      </div>
      <div
        className="gs-research-filters"
        role="group"
        aria-label="Filter company records"
      >
        {filters.map(([label, include], i) => (
          <button
            key={label}
            aria-pressed={filter === i}
            onClick={() => setFilter(i)}
          >
            {label} <span>{matches.filter(include).length}</span>
          </button>
        ))}
      </div>
      {active ? (
        <div className="gs-research-body">
          <div className="gs-research-results">
            <ul aria-label="Company records">
              {results.map(({ key, latest, runs, separate }) => (
                <li key={key}>
                  <button
                    aria-pressed={active.key === key}
                    onClick={() => setSelection(key)}
                  >
                    <span>
                      {latest.row.name || "Unnamed company"}
                      <small>
                        {latest.row.accountId || "No account ID"} ·{" "}
                        {modes[latest.dataMode]}
                      </small>
                    </span>
                    <span className="gs-verdict">
                      {separate
                        ? "Separate"
                        : runs === 1
                          ? "1 run"
                          : runs + " runs"}
                    </span>
                    <ChevronRight size={15} aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          </div>
          <CompanyHistory key={active.key} record={active} openRun={openRun} />
        </div>
      ) : (
        <div className="gs-research-empty" role="status">
          {records.length ? (
            <>
              No matching records.{" "}
              <button
                onClick={() => {
                  setSearch("");
                  setList("");
                  setFilter(0);
                }}
              >
                Clear filters
              </button>
            </>
          ) : (
            "Approve a research packet with companies to see its history here."
          )}
        </div>
      )}
      <div className="gs-research-foot">
        Selecting a list keeps each company’s full history. Verdicts apply to
        individual claims.
      </div>
    </section>
  );
}
