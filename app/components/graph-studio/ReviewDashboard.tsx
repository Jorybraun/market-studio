"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChartNoAxesColumn, RotateCw, X } from "lucide-react";
import {
  dashboard,
  dashboardFields,
  dashboardMetrics,
  defaultDashboard,
  type Dashboard,
} from "../../../lib/workflow/dashboard";
import { type Revisions, type RunDataMode, words } from "./model";
import { send, errorText } from "./client";
import {
  reviewedDashboard,
  type Contributor,
  type ReviewedList,
} from "./review-dashboard";
import styles from "./review-dashboard.module.css";
import { FollowUpQueue } from "./FollowUpQueue";

type Props = {
  graph: string;
  revisions: Revisions;
  localFollowUps?: boolean;
  initial?: Dashboard;
  mode: RunDataMode;
  apply?: (spec: Dashboard) => void;
};
export function ReviewDashboard(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>
        <ChartNoAxesColumn size={15} /> Dashboard
      </button>
      {open && <Board {...props} close={() => setOpen(false)} />}
    </>
  );
}
const description = {
  coverage:
    "Checked passages on either side of the question. Mixed means both verdicts appear.",
  contradictions:
    "At least one verifier found contrary evidence. Absence of a contradiction does not prove a claim.",
  recency:
    "Latest observation month for each company. The publication date may differ.",
  gaps: "Unknown means no checked passage in scope. Packet-level gaps are shown only without field or date filters.",
};
function Board({
  graph,
  revisions,
  localFollowUps,
  initial,
  mode,
  apply,
  close,
}: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(initial ?? defaultDashboard);
  const [revision, setRevision] = useState("");
  const saved = useMemo(
    () =>
      Object.entries(revisions)
        .flatMap(([key, definition]) =>
          definition.id === graph && definition.dashboard
            ? [
                {
                  key,
                  number: Number(key.slice(graph.length + 1)),
                  view: definition.dashboard,
                },
              ]
            : [],
        )
        .sort((a, b) => b.number - a.number),
    [graph, revisions],
  );
  const historical = saved.find((item) => item.key === revision);
  const spec = historical?.view ?? draft;
  const [entries, setEntries] = useState<ReviewedList[]>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(true);
  const [slice, setSlice] = useState<{ index: number; label: string }>();
  const update = (patch: Partial<Dashboard>) => {
    setDraft((s) => ({ ...s, ...patch }));
    setSlice(undefined);
  };
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    let active = true;
    void send<ReviewedList[]>({ op: "accounts" })
      .then((data) => {
        if (active) setEntries(data);
      })
      .catch((e) => {
        if (active) setProblem(errorText(e));
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
      el.close();
    };
  }, []);
  const refresh = async () => {
    setBusy(true);
    try {
      setEntries(await send<ReviewedList[]>({ op: "accounts" }));
      update({ snapshot: undefined });
      setProblem("");
    } catch (e) {
      setProblem(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const view = useMemo(
    () => entries && reviewedDashboard(spec, graph, mode, entries),
    [spec, graph, mode, entries],
  );
  const invalid = dashboard.safeParse(spec).error?.issues[0].message;
  const title = spec.title || "Evidence by company";
  const shown = view && !("error" in view) ? view : undefined;
  const selected =
    slice &&
    shown?.groups[slice.index]?.buckets.find(
      (bucket) => bucket.label === slice.label,
    );
  const companies = selected?.companies ?? shown?.total.members ?? [];
  return (
    <dialog
      ref={dialog}
      className={styles.board}
      aria-labelledby="view-heading"
      onCancel={close}
    >
      <div className={styles.head}>
        <div>
          <small>
            {mode === "test"
              ? "Fictional test data"
              : mode === "live"
                ? "Workspace data"
                : "Unknown data mode"}{" "}
            · {spec.snapshot ? "Pinned selection" : "Reviewed lists"}
          </small>
          <h2 id="view-heading">{title}</h2>
        </div>
        {saved.length > 0 && (
          <select
            className={styles.revisions}
            aria-label="Dashboard revision"
            value={revision}
            disabled={busy}
            onChange={(event) => {
              setRevision(event.target.value);
              setSlice(undefined);
            }}
          >
            <option value="">Current view</option>
            {saved.map(({ key, number, view }) => (
              <option key={key} value={key}>
                r{number} · {view.title} · Read only
              </option>
            ))}
          </select>
        )}
        <button disabled={busy || !!historical} onClick={refresh}>
          <RotateCw size={14} />
          Refresh lists
        </button>
        <button
          className="gs-icon"
          aria-label="Close dashboard"
          onClick={close}
        >
          <X size={16} />
        </button>
      </div>
      <details className={styles.settings}>
        <summary>
          View settings · {words(spec.metric)} ·{" "}
          {spec.population === "graph" ? "This graph" : "Workspace"}
        </summary>
        <fieldset aria-label="Dashboard settings" disabled={!!historical}>
          <label>
            Dashboard title
            <input
              maxLength={80}
              value={spec.title}
              onChange={(e) => update({ title: e.target.value })}
            />
          </label>
          <label>
            Population
            <select
              value={spec.population}
              onChange={(e) =>
                update({
                  population: e.target.value as Dashboard["population"],
                  snapshot: undefined,
                })
              }
            >
              <option value="graph">This graph</option>
              <option value="workspace">All reviewed lists</option>
            </select>
          </label>
          <label>
            Metric
            <select
              value={spec.metric}
              onChange={(e) =>
                update({ metric: e.target.value as Dashboard["metric"] })
              }
            >
              {dashboardMetrics.map((m) => (
                <option value={m} key={m}>
                  {words(m)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Evidence type
            <select
              value={spec.field}
              onChange={(e) =>
                update({ field: e.target.value as Dashboard["field"] })
              }
            >
              {dashboardFields.map((f) => (
                <option value={f} key={f}>
                  {words(f.replaceAll("_", " "))}
                </option>
              ))}
            </select>
          </label>
          <label>
            Grouping
            <select
              value={spec.grouping}
              onChange={(e) =>
                update({ grouping: e.target.value as Dashboard["grouping"] })
              }
            >
              <option value="together">Distinct companies</option>
              <option value="by list">By list</option>
            </select>
          </label>
          <label>
            Chart
            <select
              value={spec.chart}
              onChange={(e) =>
                update({ chart: e.target.value as Dashboard["chart"] })
              }
            >
              <option value="bars">Bars</option>
              <option value="counts">Counts</option>
            </select>
          </label>
          <label>
            Observed from
            <input
              type="date"
              value={spec.observedFrom ?? ""}
              onChange={(e) => update({ observedFrom: e.target.value || null })}
            />
          </label>
          <label>
            Observed through
            <input
              type="date"
              value={spec.observedThrough ?? ""}
              onChange={(e) =>
                update({ observedThrough: e.target.value || null })
              }
            />
          </label>
        </fieldset>
      </details>
      {problem ? (
        <p role="alert">{problem}</p>
      ) : invalid ? (
        <p role="alert">{invalid}</p>
      ) : view && "error" in view ? (
        <p role="alert">{view.error}</p>
      ) : !shown ? (
        <p role="status">Opening reviewed lists…</p>
      ) : (
        <>
          <div className={styles.grid}>
            <section aria-label="Company counts">
              <button
                className={styles.total}
                onClick={() => setSlice(undefined)}
                aria-pressed={!selected}
              >
                <strong>{shown.total.members.length}</strong> distinct companies
              </button>
              <p>
                {shown.lists} approved {shown.lists === 1 ? "list" : "lists"} ·{" "}
                {shown.from
                  ? shown.from + " – " + shown.through + " UTC"
                  : "No dated observations"}
              </p>
              <p>{description[spec.metric]}</p>
              {shown.groups.map((g, index) => (
                <div className={styles.group} key={index}>
                  <h3>{g.title}</h3>
                  {g.buckets.map((b) => (
                    <button
                      key={b.label}
                      aria-pressed={
                        slice?.index === index && slice.label === b.label
                      }
                      className={styles.bar}
                      onClick={() => setSlice({ index, label: b.label })}
                    >
                      <span>{b.label}</span>
                      <b>
                        {b.companies.length} / {g.members.length}
                      </b>
                      {spec.chart === "bars" && (
                        <span className={styles.track}>
                          <i
                            data-unknown={b.label === "Unknown"}
                            style={{
                              width:
                                (100 * b.companies.length) / g.members.length +
                                "%",
                            }}
                          />
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              ))}
              {shown.total.separate.length > 0 && (
                <details>
                  <summary>
                    {shown.total.separate.length} records counted separately
                  </summary>
                  {shown.total.separate.map((r) => (
                    <p key={r.key}>
                      {r.latest.row.name} · {r.separate} · Run {r.latest.number}
                    </p>
                  ))}
                </details>
              )}
            </section>
            <section aria-label="Contributing companies">
              <h3>
                {selected?.label ?? "All companies"} · {companies.length}
              </h3>
              {!companies.length && (
                <p>
                  No resolved companies in this selection. Choose another
                  population or review a research packet.
                </p>
              )}
              {companies.map((c) => (
                <Company key={c.record.key} row={c} />
              ))}
            </section>
          </div>
          {localFollowUps &&
            apply &&
            !historical &&
            mode !== "unknown" &&
            spec.population === "graph" && (
              <FollowUpQueue
                key={graph + "-" + mode}
                graph={graph}
                mode={mode}
              />
            )}
          <div className={styles.foot}>
            {apply && !historical ? (
              <>
                <p>
                  Pin these lists, then save the graph revision to reproduce
                  this view.
                </p>
                <button
                  className="primary"
                  disabled={busy || shown.snapshot.reviews.length > 1000}
                  onClick={() => {
                    apply(
                      dashboard.parse({ ...spec, snapshot: shown.snapshot }),
                    );
                    close();
                  }}
                >
                  Pin to graph
                </button>
              </>
            ) : (
              <p>
                {historical
                  ? "Viewing saved r" +
                    historical.number +
                    " read only. Select Current view to return."
                  : "Inspecting this revision. Return to editing to change the saved view."}
              </p>
            )}
          </div>
        </>
      )}
    </dialog>
  );
}
function Company({ row }: { row: Contributor }) {
  const { record, evidence, gaps } = row;
  return (
    <details className={styles.company}>
      <summary>
        {record.latest.row.name} · {row.label}
      </summary>
      <small>
        {record.latest.row.accountId} · {record.runs}{" "}
        {record.runs === 1 ? "run" : "runs"}
      </small>
      {record.history.map(
        ({
          list,
          graph,
          listName,
          question,
          number,
          revision,
          row: appearance,
        }) => {
          const claims = evidence.filter((claim) => claim.list === list);
          return (
            <div className={styles.origin} key={list}>
              <small>
                {listName || graph} · Run {number} · r{revision}
              </small>
              <h4>{question}</h4>
              {!claims.length && <p>No checked evidence in this selection.</p>}
              {claims.map((claim, index) => (
                <article key={index}>
                  <b>
                    {words(claim.kind.replaceAll("_", " "))} · {claim.verdict}
                  </b>
                  <p>Claim under review — {claim.proposition}</p>
                  <blockquote>{claim.quote}</blockquote>
                  {claim.url && (
                    <a href={claim.url} target="_blank" rel="noreferrer">
                      {new URL(claim.url).hostname}
                    </a>
                  )}
                  <small>
                    Published {claim.dated?.slice(0, 10) ?? "date unknown"} ·
                    Observed {claim.date ?? "date unknown"}
                  </small>
                </article>
              ))}
              {gaps
                .filter((g) => appearance.gaps.includes(g))
                .map((g) => (
                  <p key={g}>{g}</p>
                ))}
            </div>
          );
        },
      )}
    </details>
  );
}
