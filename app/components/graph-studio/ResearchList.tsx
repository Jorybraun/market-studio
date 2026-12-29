"use client";
import {
  ArrowDownToLine,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  ListFilter,
  Search,
  X,
} from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";
import { researchRows, researchCSV, type ResearchRow } from "./research-list";
import type { RunSnapshot } from "./model";

const labels = {
  supported: "Supported",
  contradicted: "Contradicted",
  mixed: "Mixed",
  unknown: "Unknown",
  held: "Held",
};
const pageSize = 40;
type Filter = keyof typeof labels | "all";

function ClaimDetail({ row }: { row: ResearchRow }) {
  return (
    <section
      className="gs-research-detail"
      aria-label="Selected evidence"
      key={row.key}
    >
      <small>{row.accountId ?? "Identity unresolved"}</small>
      <h3>{row.name || "Unnamed business"}</h3>
      {row.claims.map((claim, index) => (
        <article key={index}>
          <div className="gs-verdict" data-status={claim.verdict}>
            {labels[claim.verdict]} · {claim.kind.replaceAll("_", " ")}
          </div>
          <h4>Reader claim</h4>
          <p>{claim.proposition}</p>
          <h4>Verifier passage</h4>
          <blockquote>{claim.quote}</blockquote>
          {claim.url ? (
            <a href={claim.url} target="_blank" rel="noreferrer">
              {new URL(claim.url).hostname}
              <ArrowUpRight size={13} aria-hidden />
            </a>
          ) : (
            <span>Source link unavailable</span>
          )}
          <small>
            {claim.fixture && "Fixture source · "}
            {claim.dated
              ? "Source dated " + claim.dated.slice(0, 10)
              : "Source date unknown"}{" "}
            ·{" "}
            {claim.observedAt
              ? "Observed " + claim.observedAt.slice(0, 10)
              : "Observation date unknown"}
          </small>
        </article>
      ))}
      {!row.claims.length && <p>No verified passage for this company.</p>}
      {row.gaps.length > 0 && (
        <>
          <h4>Open questions</h4>
          <ul>
            {row.gaps.map((gap, i) => (
              <li key={i}>{gap}</li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export function ResearchList({
  run,
  payload,
  question,
}: {
  run: RunSnapshot;
  payload: unknown;
  question: string;
}) {
  const dataMode = run.dataMode ?? "unknown";
  const modeLabel = {
    test: "Fictional test data",
    live: "Reviewed research",
    unknown: "Data mode unknown",
  }[dataMode];
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [opened, setOpened] = useState(false);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [page, setPage] = useState(0);
  const [selection, setSelection] = useState("");
  const rows = useMemo(
    () => (opened ? researchRows(payload) : []),
    [opened, payload],
  );
  const counts = useMemo(() => {
    const result = {
      all: rows.length,
      supported: 0,
      contradicted: 0,
      mixed: 0,
      unknown: 0,
      held: 0,
    };
    for (const row of rows) result[row.status]++;
    return result;
  }, [rows]);
  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return rows.filter(
      (row) =>
        (filter === "all" || row.status === filter) &&
        (!query ||
          [
            row.name,
            row.accountId,
            ...row.gaps,
            ...row.claims.flatMap((c) => [c.proposition, c.quote, c.url]),
          ].some((v) => v?.toLowerCase().includes(query))),
    );
  }, [rows, search, filter]);
  const fixtureEvidence =
    dataMode !== "test" &&
    filtered.some((row) => row.claims.some((c) => c.fixture));
  const batch = filtered.slice(page * pageSize, (page + 1) * pageSize);
  const active = batch.find((r) => r.key === selection) ?? batch[0];
  function download() {
    const csv = researchCSV(filtered, {
      run: run.id,
      graph: run.graph,
      revision: run.revision,
      question,
      review: "approved",
      dataMode,
    });
    const url = URL.createObjectURL(
      new Blob([csv], { type: "text/csv;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download =
      { test: "fictional-", live: "", unknown: "unknown-" }[dataMode] +
      (fixtureEvidence ? "includes-fixtures-" : "") +
      run.graph +
      "-r" +
      run.revision +
      "-run-" +
      run.number +
      ".csv";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  return (
    <>
      <button
        className="gs-list-open"
        onClick={() => {
          setOpened(true);
          dialog.current?.showModal();
        }}
      >
        <ListFilter size={15} />
        Open company list
      </button>
      <dialog
        className="gs-research"
        ref={dialog}
        aria-labelledby={title}
        onClose={() => {
          setOpened(false);
          setSelection("");
          setSearch("");
          setFilter("all");
          setPage(0);
        }}
      >
        {opened && (
          <>
            <div className="gs-research-title">
              <div>
                <small>
                  {modeLabel}
                  {fixtureEvidence && " · Includes fixture evidence"} · Run{" "}
                  {run.number} · Revision {run.revision}
                </small>
                <h2 id={title}>Company evidence</h2>
                <p>{question}</p>
              </div>
              <button
                className="gs-icon gs-quiet"
                aria-label="Close company list"
                onClick={() => dialog.current?.close()}
              >
                <X size={17} />
              </button>
            </div>
            <div className="gs-research-tools">
              <label>
                <Search size={16} aria-hidden />
                <input
                  type="search"
                  aria-label="Search companies and evidence"
                  placeholder="Search companies and evidence"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(0);
                    setSelection("");
                  }}
                />
              </label>
              <button
                className="primary"
                disabled={!filtered.length}
                onClick={download}
              >
                <ArrowDownToLine size={15} />
                Download CSV ({filtered.length})
              </button>
            </div>
            <div
              className="gs-research-filters"
              role="group"
              aria-label="Filter verdicts"
            >
              {(
                [
                  "all",
                  "supported",
                  "contradicted",
                  "mixed",
                  "unknown",
                  "held",
                ] as const
              ).map((value) => (
                <button
                  key={value}
                  aria-pressed={value === filter}
                  disabled={!counts[value]}
                  onClick={() => {
                    setFilter(value);
                    setPage(0);
                    setSelection("");
                  }}
                >
                  {value === "all" ? "All" : labels[value]}{" "}
                  <span>{counts[value]}</span>
                </button>
              ))}
            </div>
            {active ? (
              <div className="gs-research-body">
                <div className="gs-research-results">
                  <ul aria-label="Matching companies">
                    {batch.map((row) => (
                      <li key={row.key}>
                        <button
                          aria-pressed={row.key === active.key}
                          onClick={() => setSelection(row.key)}
                        >
                          <span>
                            {row.name || "Unnamed business"}
                            <small>
                              {row.accountId ?? "Unresolved identity"}
                            </small>
                          </span>
                          <span className="gs-verdict" data-status={row.status}>
                            {labels[row.status]}
                          </span>
                          <ChevronRight size={15} aria-hidden />
                        </button>
                      </li>
                    ))}
                  </ul>
                  {filtered.length > pageSize && (
                    <div className="gs-research-pages">
                      <button
                        aria-label="Previous companies"
                        disabled={!page}
                        onClick={() => setPage(page - 1)}
                      >
                        <ChevronLeft size={14} />
                      </button>
                      {page * pageSize + 1}–{page * pageSize + batch.length} of{" "}
                      {filtered.length}
                      <button
                        aria-label="Next companies"
                        disabled={(page + 1) * pageSize >= filtered.length}
                        onClick={() => setPage(page + 1)}
                      >
                        <ChevronRight size={14} />
                      </button>
                    </div>
                  )}
                </div>
                <ClaimDetail row={active} key={active.key} />
              </div>
            ) : (
              <div className="gs-research-empty" role="status">
                No matching companies. Try another name or verdict.
              </div>
            )}
            <div className="gs-research-foot">
              Verdicts apply to claims. Assess impact with operating records.
            </div>
          </>
        )}
      </dialog>
    </>
  );
}
