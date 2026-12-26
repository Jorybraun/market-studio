import { useState, useEffect, useRef, useMemo } from "react";
import { X, Download, ArrowLeft, Sparkles } from "lucide-react";
import type { Run, Evidence, Filter } from "../lib/store";
import { api, download } from "./client";
import { industries, matches } from "../lib/contracts";

type Bar = { label: string; ids: number[]; pending?: boolean };
type Mode = "Accounts" | "Source rows" | "Saved list" | "Compare";
const included = (r: Evidence) =>
  ["new", "updated", "unchanged"].includes(r.decision);
export function Sheet({
  run,
  runs,
  close,
  corrected,
}: {
  run: Run;
  runs: Run[];
  close: () => void;
  corrected: (id: number) => Promise<void>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [mode, modeSet] = useState<Mode>("Accounts"),
    [records, setRecords] = useState<Evidence[]>([]),
    [previous, setPrevious] = useState<Evidence[]>([]);
  const [compare, compareSet] = useState(
    runs.find((r) => r.id < run.id && r.dest === run.dest)?.id ?? 0,
  );
  const [filter, setFilter] = useState<Filter>({ q: "", sic: "" }),
    [requestedPage, setPage] = useState(0),
    [sort, setSort] = useState("company_name");
  const [selected, select] = useState<Evidence>(),
    [error, fail] = useState(""),
    [note, setNote] = useState("");
  const [bars, setBars] = useState<Bar[]>(),
    [bar, drill] = useState<Bar>(),
    [busy, load] = useState(true);
  const [views, saveViews] = useState<Filter[]>(() =>
    JSON.parse(localStorage.getItem("views:" + run.dest) ?? "[]"),
  );
  const list = mode === "Saved list";
  const sequence = useRef(0);
  const [correction, setCorrection] = useState<{ id: number; file: File }>();
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  useEffect(() => {
    let active = true;
    Promise.all([
      api<Evidence[]>("records", { run: run.id, list }),
      compare
        ? api<Evidence[]>("records", { run: compare, list: false })
        : Promise.resolve([]),
    ])
      .then(([rows, old]) => {
        if (active) {
          setRecords(rows);
          setPrevious(old);
        }
      })
      .catch((e) => {
        if (active) fail(e.message);
      })
      .finally(() => {
        if (active) load(false);
      });
    return () => {
      active = false;
    };
  }, [run.id, list, compare]);
  function beginLoad() {
    setRecords([]);
    setPrevious([]);
    load(true);
  }
  function reset() {
    sequence.current++;
    setPage(0);
    drill(undefined);
    select(undefined);
    setBars(undefined);
    setNote("");
    fail("");
  }
  const changes = useMemo(() => {
    const before = new Map(previous.filter(included).map((r) => [r.key, r])),
      after = new Map(records.filter(included).map((r) => [r.key, r]));
    return [
      ...Array.from(after.values(), (row) => ({
        row,
        label: !before.has(row.key)
          ? "Joined"
          : before.get(row.key)?.business !== row.business
            ? "Changed"
            : "Retained",
      })),
      ...previous
        .filter((r) => included(r) && !after.has(r.key))
        .map((row) => ({ row, label: "Left view" })),
    ];
  }, [records, previous]);
  const rows = useMemo(() => {
    const subset = bar ? new Set(bar.ids) : null;
    return (
      mode === "Compare"
        ? changes
        : records
            .filter((r) => mode !== "Accounts" || included(r) || !!subset)
            .map((row) => ({ row, label: row.decision }))
    )
      .filter(
        ({ row: r }) => (!subset || subset.has(r.id)) && matches(r, filter),
      )
      .sort((a, b) => {
        const left = a.row.row[sort] ?? "",
          right = b.row.row[sort] ?? "";
        if (sort !== "observed_at") return left.localeCompare(right);
        const x = Date.parse(left),
          y = Date.parse(right);
        if (Number.isNaN(x)) return Number.isNaN(y) ? 0 : 1;
        return Number.isNaN(y) ? -1 : x - y;
      });
  }, [changes, records, filter, mode, bar, sort]);
  const page = Math.min(
    requestedPage,
    Math.max(0, Math.ceil(rows.length / 50) - 1),
  );
  async function ask(question: string) {
    const seq = ++sequence.current;
    try {
      const result = await api<Bar[]>("answer", {
        run: run.id,
        list,
        question,
        id: selected?.id,
        filter,
      });
      if (seq === sequence.current) {
        setBars(result.map((b) => ({ ...b, pending: question === "review" })));
        drill(undefined);
        setPage(0);
        fail("");
      }
    } catch (e) {
      if (seq === sequence.current) fail(String(e));
    }
  }
  const counts = records.reduce<Record<string, number>>((a, r) => {
    a[r.decision] = (a[r.decision] ?? 0) + 1;
    return a;
  }, {});
  return (
    <dialog ref={ref} onCancel={close} aria-label="Discovery results">
      <div className="line">
        <span className="eyebrow">
          RUN {run.id} / V{run.revision} · {run.status}
        </span>
        <button className="push" onClick={close}>
          <X size={16} />
          Close
        </button>
      </div>
      <h2>{run.dest}</h2>
      <div className="line wrap">
        {(["Accounts", "Source rows", "Saved list", "Compare"] as Mode[]).map(
          (v) => (
            <button
              key={v}
              aria-pressed={v === mode}
              disabled={
                (v === "Compare" && !compare) ||
                (v === "Saved list" &&
                  !["complete", "stopped", "partial"].includes(run.status))
              }
              onClick={() => {
                reset();
                if ((v === "Saved list") !== list) beginLoad();
                modeSet(v);
              }}
            >
              {v}
            </button>
          ),
        )}
      </div>
      {mode === "Compare" ? (
        <>
          <label>
            Compare against
            <select
              value={compare}
              onChange={(e) => {
                reset();
                beginLoad();
                compareSet(+e.target.value);
              }}
            >
              {runs
                .filter((r) => r.id < run.id && r.dest === run.dest)
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    #{r.id} · {r.name} v{r.revision} · {r.status}
                  </option>
                ))}
            </select>
          </label>
          <p>
            Observed membership only. A company leaving a view stays on the
            list. Different inputs or partial coverage can also explain changes.
          </p>
          <div className="line wrap">
            {["Joined", "Left view", "Changed", "Retained"].map((label) => (
              <button
                key={label}
                onClick={() => {
                  setPage(0);
                  drill({
                    label,
                    ids: changes
                      .filter((c) => c.label === label)
                      .map((c) => c.row.id),
                  });
                }}
              >
                {label} · {changes.filter((c) => c.label === label).length}
              </button>
            ))}
          </div>
        </>
      ) : (
        <p>
          {list
            ? "Cumulative snapshot · latest evidence per account"
            : records.length +
              " source rows · " +
              Object.entries(counts)
                .map(([k, n]) => n + " " + k)
                .join(" · ")}
        </p>
      )}
      <div className="line wrap filters">
        <input
          aria-label="Search companies"
          placeholder="Company or number"
          maxLength={100}
          value={filter.q}
          onChange={(e) => {
            reset();
            setFilter({ ...filter, q: e.target.value });
          }}
        />
        <select
          aria-label="Sector filter"
          value={filter.sic}
          onChange={(e) => {
            reset();
            setFilter({ ...filter, sic: e.target.value });
          }}
        >
          <option value="">Every industry</option>
          {[
            ...new Set([
              ...(mode === "Compare"
                ? changes.map(({ row }) => row)
                : records
              ).flatMap((r) => r.row.industry_code.split(/[;,\s]+/)),
              filter.sic,
            ]),
          ]
            .filter((code) => code && code.length <= 5)
            .map((c) => (
              <option key={c} value={c}>
                {c} ·{" "}
                {Object.hasOwn(industries, c) ? industries[c] : "Unknown SIC"}
              </option>
            ))}
        </select>
        <select
          aria-label="Sort by"
          value={sort}
          onChange={(e) => setSort(e.target.value)}
        >
          <option value="company_name">Company</option>
          <option value="registration_number">Number</option>
          <option value="observed_at">Observed</option>
        </select>
        <button
          onClick={() => {
            const next = [...views, filter];
            saveViews(next);
            localStorage.setItem("views:" + run.dest, JSON.stringify(next));
          }}
        >
          Save view
        </button>
        {views.length > 0 && (
          <select
            aria-label="Load view"
            value=""
            onChange={(e) => {
              reset();
              setFilter(views[+e.target.value]);
            }}
          >
            <option value="" disabled>
              Views
            </option>
            {views.map((f, i) => (
              <option value={i} key={i}>
                {f.q || "All"} · {f.sic || "All"}
              </option>
            ))}
          </select>
        )}
        <button
          disabled={busy || !!error}
          onClick={() =>
            download("results-" + run.id + ".json", {
              run,
              mode,
              filter,
              rows,
              comparisonRun: mode === "Compare" ? compare : undefined,
              selection: bar?.label,
            })
          }
        >
          <Download size={14} />
          Export
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {selected ? (
        <section className="surface form">
          <div>
            <button
              onClick={() => {
                select(undefined);
                setNote("");
              }}
            >
              <ArrowLeft size={14} />
              Rows
            </button>
          </div>
          <strong>
            {selected.row.company_name || "Unnamed record"} · {selected.key}
          </strong>
          <div>
            {selected.decision} · {selected.reason}
          </div>
          <small>
            Run {selected.run} / {selected.sector} · record {selected.position}{" "}
            · evidence #{selected.id} · {selected.at}
          </small>
          <pre>{JSON.stringify(selected.original, null, 2)}</pre>
          {selected.row.source_ref.startsWith(
            "https://find-and-update.company-information.service.gov.uk/company/",
          ) && (
            <a href={selected.row.source_ref} target="_blank" rel="noreferrer">
              View registry entry ↗
            </a>
          )}
          <div>{selected.path.join(" → ")}</div>
          {selected.decision === "unresolved" &&
            (selected.review ? (
              <p>
                {selected.attempt
                  ? "Rechecked in run " + selected.attempt
                  : "Held"}{" "}
                · {selected.review}
              </p>
            ) : (
              <>
                <label>
                  Review note · explain the decision
                  <input
                    value={note}
                    maxLength={500}
                    onChange={(e) => setNote(e.target.value)}
                  />
                </label>
                <button
                  disabled={!note.trim()}
                  onClick={async () => {
                    try {
                      await api("review", { id: selected.id, note });
                      const next = { ...selected, review: note };
                      select(next);
                      sequence.current++;
                      const removeHeld = (b: Bar) =>
                        b.pending
                          ? { ...b, ids: b.ids.filter((id) => id !== next.id) }
                          : b;
                      drill((b) => b && removeHeld(b));
                      setBars((bars) => bars?.map(removeHeld));
                      setRecords((prev) =>
                        prev.map((r) => (r.id === next.id ? next : r)),
                      );
                    } catch (e) {
                      fail(String(e));
                    }
                  }}
                >
                  Record hold
                </button>
                {selected.sector === "CSV" && (
                  <>
                    <label>
                      Or correct this record · one-row CSV with original headers
                      <input
                        type="file"
                        accept=".csv"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          setCorrection(
                            file ? { id: selected.id, file } : undefined,
                          );
                        }}
                      />
                    </label>
                    <button
                      disabled={
                        busy || !note.trim() || correction?.id !== selected.id
                      }
                      onClick={async () => {
                        if (!correction) return;
                        load(true);
                        try {
                          const id = await api<number>("correct", {
                            observation: selected.id,
                            version: run.version,
                            note,
                            text: await correction.file.text(),
                            nonce: crypto.randomUUID(),
                          });
                          await corrected(id);
                        } catch (e) {
                          fail(String(e));
                        } finally {
                          load(false);
                        }
                      }}
                    >
                      Run correction with v{run.revision}
                    </button>
                  </>
                )}
              </>
            ))}
        </section>
      ) : (
        <>
          <div className="line wrap">
            <strong>
              {rows.length} {bar?.label || "results"}
            </strong>
            {bar && (
              <button onClick={() => drill(undefined)}>Clear selection</button>
            )}
            <button
              className="push"
              disabled={!page}
              onClick={() => setPage(page - 1)}
            >
              Previous
            </button>
            {page + 1} / {Math.max(1, Math.ceil(rows.length / 50))}
            <button
              disabled={rows.length <= (page + 1) * 50}
              onClick={() => setPage(page + 1)}
            >
              Next
            </button>
          </div>
          <div className="tablebox">
            {busy ? (
              "Reading saved evidence…"
            ) : (
              <table>
                <thead>
                  <tr>
                    {[
                      "Company",
                      "Registration",
                      "Industry",
                      "Source",
                      "First seen",
                      "Last checked",
                      "Next action",
                    ].map((h) => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows
                    .slice(page * 50, page * 50 + 50)
                    .map(({ row: r, label }) => (
                      <tr key={r.id}>
                        <td>
                          <button
                            onClick={() => {
                              select(r);
                              setBars(undefined);
                            }}
                          >
                            {r.row.company_name || "Unnamed"}
                          </button>
                        </td>
                        <td>{r.key}</td>
                        <td>{r.row.industry_code}</td>
                        <td>
                          {r.sector} · #{r.id}
                        </td>
                        <td>{r.first?.slice(0, 10) || "—"}</td>
                        <td>{r.at.slice(0, 10)}</td>
                        <td>
                          {label === "unresolved"
                            ? r.review
                              ? r.attempt
                                ? "Recheck #" + r.attempt
                                : "Held"
                              : "Review"
                            : label}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
      {mode !== "Compare" && (
        <section className="answers">
          <div className="line wrap">
            <Sparkles size={16} />
            <b>Ask Eve</b>
            <small>Model disconnected · read-only queries, not AI</small>
          </div>
          <div className="line wrap">
            <button disabled={busy} onClick={() => ask("sectors")}>
              Companies by sector
            </button>
            <button disabled={!selected} onClick={() => ask("why")}>
              Why this row?
            </button>
            <button disabled={list || busy} onClick={() => ask("review")}>
              Which need review?
            </button>
          </div>
          {bars && (
            <small>
              Run {run.id} · {list ? "Saved list" : "Run records"} ·{" "}
              {filter.sic || "all industries"} · {filter.q || "all names"} ·
              {run.created.slice(0, 10)} ·{" "}
              {records.filter((r) => included(r) && matches(r, filter)).length}{" "}
              matching companies · multi-code accounts can appear in several
              bars
            </small>
          )}
          {bars?.map((b) => (
            <button
              className="bar"
              key={b.label}
              onClick={() => {
                select(undefined);
                drill(b);
                setPage(0);
              }}
            >
              {industries[b.label] || b.label}
              <span
                style={{
                  width: (b.ids.length / (bars[0].ids.length || 1)) * 38 + "%",
                }}
              />
              {b.ids.length}
            </button>
          ))}
          {bars?.length === 0 && <p>No matching accounts.</p>}
        </section>
      )}
    </dialog>
  );
}
