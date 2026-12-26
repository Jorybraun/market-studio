import { useEffect, useMemo, useRef, useState } from "react";
import {
  industries,
  titles,
  type Definition,
  type Result,
} from "../../lib/contracts";
import { included, testIndustry } from "../../lib/discovery";
import type { Event, Preview, Run, Version } from "../../lib/store";

export function Sample({
  preview,
  close,
  example,
}: {
  preview: Preview;
  close: () => void;
  example: boolean;
}) {
  const [filter, select] = useState("All");
  const rows = preview.flatMap((p) => p.results);
  const filters: Record<string, (r: Result) => boolean> = {
    All: () => true,
    Matches: included,
    Review: (r) => r.decision === "unresolved",
    Outside: (r) => r.decision === "out of scope",
    Duplicates: (r) => r.decision === "duplicate",
  };
  return (
    <section className="surface inspection" aria-label="Preview decisions">
      <div className="line wrap">
        <b>Sample only · no writes</b>
        <button className="push" onClick={close}>
          Close sample
        </button>
      </div>
      {example && <strong>Fictional example · banking and mining</strong>}
      {preview.map((p, i) => (
        <small key={i}>
          {p.params} · {p.results.length} of {p.total} rows
        </small>
      ))}
      <div className="line wrap">
        {Object.entries(filters).map(([name, keep]) => (
          <button
            key={name}
            onClick={() => select(name)}
            aria-pressed={filter === name}
          >
            {name} · {rows.filter(keep).length}
          </button>
        ))}
      </div>
      {rows.filter(filters[filter]).map((r, i) => (
        <article key={i}>
          <strong>{r.row.company_name || "Unnamed company"}</strong>
          <small>
            {r.row.registration_number || "No registration number"} ·{" "}
            {r.row.source_ref || "No source reference"}
          </small>
          <span>
            {r.decision} · {r.reason}
          </span>
        </article>
      ))}
    </section>
  );
}

export function Receipt({
  event,
  config,
  replay,
}: {
  replay?: boolean;
  event: Event;
  config: Definition;
}) {
  const data = JSON.parse(event.detail);
  const steps: Record<string, number> = data.steps ?? {};
  return (
    <details className="surface" open={replay}>
      <summary>
        {event.label}
        <small>{event.at}</small>
      </summary>
      {Object.entries(steps).map(([id, count]) => {
        const step = config.card.nodes.find((n) => n.id === id);
        return (
          <div className="line receipt-count" key={id}>
            {step ? titles[step.operation] : id}
            <b className="push">
              {count} {count === 1 ? "row" : "rows"}
            </b>
          </div>
        );
      })}
      <details>
        <summary>Receipt details</summary>
        <pre>{JSON.stringify(data, null, 2)}</pre>
      </details>
    </details>
  );
}

export function RuleTest({
  config,
  rows,
  run,
  versions,
  apply,
  close,
}: {
  config: Definition;
  rows: Result[];
  run?: Run;
  versions: Version[];
  apply: (code: string, name: string) => void;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  const needsCopy =
    run &&
    versions.some((v) => v.name === run.name && v.revision > run.revision);
  const [name, rename] = useState("");
  const taken = versions.some((v) => v.name === name.trim());
  const [code, setCode] = useState(config.market.sic[0]);
  const [filter, show] = useState("Left view");
  const [limit, more] = useState(25);
  const cutoff = run && (run.plan[0].cutoff ?? Date.parse(run.created));
  const result = useMemo(
    () => testIndustry(config, rows, code, cutoff),
    [config, rows, code, cutoff],
  );
  const filtered = result.changes.filter((r) => r.label === filter);
  return (
    <dialog
      className="rule-test"
      ref={ref}
      aria-label="Test a change"
      onCancel={close}
    >
      <div className="line">
        <h2>Test a change</h2>
        <button className="push" onClick={close}>
          Cancel
        </button>
      </div>
      <p>
        {run ? "Frozen CSV · run " + run.id : "Fictional example"} ·{" "}
        {rows.length} rows · no writes
      </p>
      <label>
        Keep only one industry
        <select
          value={code}
          onChange={(e) => {
            setCode(e.target.value);
            more(25);
          }}
        >
          {config.market.sic.map((s) => (
            <option key={s} value={s}>
              {s} · {industries[s]}
            </option>
          ))}
        </select>
      </label>
      <h2 aria-live="polite">
        {result.before} → {result.after} matches
      </h2>
      <p>
        {run
          ? "Companies that leave this view stay in " +
            config.market.destination +
            "."
          : "This example does not change your draft or saved lists."}
      </p>
      <div className="line wrap">
        {["Left view", "Joined", "Changed", "Retained", "Review"].map(
          (label) => (
            <button
              key={label}
              aria-pressed={label === filter}
              onClick={() => {
                show(label);
                more(25);
              }}
            >
              {label} ·{" "}
              {label === "Review"
                ? result.review.length
                : result.changes.filter((c) => c.label === label).length}
            </button>
          ),
        )}
      </div>
      <div className="inspection">
        {filter === "Review"
          ? result.review.slice(0, limit).map((r) => (
              <article key={r.index}>
                <b>{r.row.company_name || "Unnamed company"}</b>
                {r.reason}
                <small>{r.row.source_ref}</small>
              </article>
            ))
          : filtered.slice(0, limit).map((c) => (
              <article key={c.key}>
                <strong>{c.company}</strong>
                <small>
                  {c.key} · {c.source}
                </small>
                {c.from === c.to ? c.from : c.from + " → " + c.to}
              </article>
            ))}
        {(filter === "Review" ? result.review.length : filtered.length) >
          limit && <button onClick={() => more(limit + 25)}>Show more</button>}
      </div>
      {run && (
        <>
          {needsCopy && (
            <label>
              New workflow name
              <input
                maxLength={80}
                value={name}
                onChange={(e) => rename(e.target.value)}
              />
              <small>
                {taken
                  ? "That name is in use. Choose another."
                  : "A newer version exists. Name a copy to test this earlier version."}
              </small>
            </label>
          )}
          <button
            className="primary"
            disabled={needsCopy && (!name.trim() || taken)}
            onClick={() => apply(code, needsCopy ? name.trim() : config.name)}
          >
            Use rule in draft
          </button>
        </>
      )}
    </dialog>
  );
}

export const exampleCSV = [
  "company_name,jurisdiction,registration_number,industry_code,status,source_ref,observed_at",
  ...[
    ["Alder Bank", "ZZ000001", "64191"],
    ["Birch Bank", "ZZ000002", "64191"],
    ["Cedar Bank", "ZZ000003", "64191"],
    ["Dale Mining", "ZZ000004", "05101"],
    ["Elm Mining", "ZZ000005", "05101"],
    ["Firth Mining", "ZZ000006", "05101"],
    ["Alder Bank", "ZZ000001", "64191"],
    ["Grove Software", "ZZ000007", "62012"],
    ["Limehouse Bank", "", "64191"],
    ["Heath Mining", "ZZ000008", "unknown"],
  ].map(([name, id, code], i) =>
    [
      name,
      "GB",
      id,
      code,
      "active",
      "fictional:" + (i + 1),
      "2025-01-01T00:00:00Z",
    ].join(","),
  ),
].join("\n");
