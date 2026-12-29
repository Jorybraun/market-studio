"use client";

import { useState } from "react";
import type { RouteCheck } from "../../../lib/workflow/run-evaluation";
import type {
  RouteEvaluation,
  RunHistory,
} from "../../../lib/workflow/run-inspection";
import { errorText, send } from "./client";
import type { RecordedRun } from "./RunComparison";

type Choices = NonNullable<RunHistory["routeChoices"]>;
type Row = { card: string; exit: string; count: string };
const blank: Row = { card: "", exit: "", count: "1" };

function exits({ ports, stop }: Choices["cards"][number]) {
  return [
    ...ports.map((port) => ({ status: "complete" as const, port })),
    { status: "skipped" as const, port: null },
    ...(stop ? [{ status: "abstained" as const, port: stop }] : []),
  ];
}
const describe = ({ status, port }: { status: string; port: string | null }) =>
  status === "abstained"
    ? "Deliberate abstention · " + port
    : status + (port ? " · " + port : "");

function prepare(rows: Row[], { cards }: Choices) {
  const drafts = new Map<string, RouteCheck>();
  for (const { card, exit, count } of rows) {
    const target = cards[Number(card)];
    const state = target && exits(target)[Number(exit)];
    const invocations = Number(count);
    if (
      !card ||
      !exit ||
      !state ||
      !Number.isSafeInteger(invocations) ||
      invocations < 1
    )
      return {
        problem:
          "Choose a card, an exit and a positive whole count for each row.",
      };
    const check: RouteCheck = drafts.get(card) ?? {
      path: target.path,
      expected: [],
    };
    if (
      check.expected.some(
        (e) =>
          e.port === state.port &&
          (e.status === "skipped") === (state.status === "skipped"),
      )
    )
      return {
        problem: "Count each exit once. Combine repeats in the count field.",
      };
    check.expected.push({ ...state, invocations });
    drafts.set(card, check);
  }
  return { checks: [...drafts.values()] };
}

export function RunEvaluation({
  run,
  choices,
  title,
}: {
  run: RecordedRun;
  choices: Choices;
  title: (path: string[]) => string;
}) {
  const [rows, setRows] = useState<Row[]>([blank]);
  const [report, setReport] = useState<RouteEvaluation>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const prepared = prepare(rows, choices);
  const update = (next: Row[]) => {
    setRows(next);
    setReport(undefined);
    setError("");
  };
  async function evaluate() {
    if (!prepared.checks || busy) return;
    setBusy(true);
    setError("");
    setReport(undefined);
    try {
      const result = await send<RouteEvaluation>({
        op: "evaluateRunRoutes",
        cases: [{ run: run.id, checks: prepared.checks }],
      });
      if (
        result.cases.length !== 1 ||
        result.cases[0].run !== run.id ||
        result.revision !== run.revision ||
        result.graph !== run.graph ||
        result.mode !== run.dataMode
      )
        throw Error("The result belongs to a different run. Reopen history.");
      setReport(result);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  if (!choices.cards.length) return null;
  return (
    <details className="gs-evaluate">
      <summary>Check expected routes</summary>
      <section className="gs-run-diff" aria-label="Expected routes">
        <p className="gs-note">
          Count every exit you expect for each selected card. Items and loop
          passes are grouped. Checking reads run {run.number} without running it
          again.
        </p>
        {choices.limited && (
          <p className="gs-note">
            The card list is shortened. MCP can check omitted paths up to 32
            segments deep, including item and pass markers.
          </p>
        )}
        {rows.map((row, i) => {
          const card = row.card && choices.cards[Number(row.card)];
          const selected = card && row.exit && exits(card)[Number(row.exit)];
          function edit(change: Partial<Row>) {
            update(
              rows.map((r, index) => (index === i ? { ...r, ...change } : r)),
            );
          }
          return (
            <fieldset
              key={i}
              disabled={busy}
              aria-label={"Expectation " + (i + 1)}
            >
              <label>
                Card
                <select
                  value={row.card}
                  onChange={(e) => edit({ card: e.target.value, exit: "" })}
                >
                  <option value="">Choose card…</option>
                  {choices.cards.map(({ path }, index) => (
                    <option key={index} value={index}>
                      {title(path)} · {path.join(" / ")}
                    </option>
                  ))}
                </select>
              </label>
              <div className="gs-expected-exit">
                <label>
                  Expected exit
                  <select
                    value={row.exit}
                    disabled={!card}
                    onChange={(e) => edit({ exit: e.target.value })}
                  >
                    <option value="">Choose exit…</option>
                    {card &&
                      exits(card).map((s, index) => (
                        <option key={index} value={index}>
                          {s.status === "abstained"
                            ? "Abstain by choice"
                            : s.port
                              ? "Exit · " + s.port
                              : s.status}
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  Count
                  <input
                    type="number"
                    min={1}
                    step={1}
                    value={row.count}
                    onChange={(e) => edit({ count: e.target.value })}
                  />
                </label>
                {rows.length > 1 && (
                  <button
                    className="gs-quiet"
                    aria-label={"Remove expectation " + (i + 1)}
                    type="button"
                    onClick={() => update(rows.filter((_, j) => j !== i))}
                  >
                    ×
                  </button>
                )}
              </div>
              {selected &&
                (selected.status === "abstained" ||
                  (selected.port?.length ?? 0) > 10) && (
                  <small>{describe(selected)}</small>
                )}
            </fieldset>
          );
        })}
        <div className="gs-line">
          <button
            type="button"
            disabled={busy || rows.length >= 32}
            onClick={() => update([...rows, blank])}
          >
            Add exit
          </button>
          <button
            type="button"
            className="primary"
            disabled={busy || !prepared.checks}
            onClick={evaluate}
          >
            {busy ? "Checking…" : "Check routes"}
          </button>
        </div>
        {prepared.problem && rows.some((r) => r.card) && (
          <small>{prepared.problem}</small>
        )}
        {error && <p role="alert">{error}</p>}
        {report && (
          <section aria-label="Route check results" aria-live="polite">
            <strong>
              {report.evidence} · Run {run.number} · r{report.revision}
            </strong>
            <p>
              {report.totals.matched} matched · {report.totals.mismatched}{" "}
              mismatched · {report.totals.unscorable} unscorable
            </p>
            <ol>
              {report.cases[0].checks.map(
                ({ path, expected, observed, outcome, reason }) => (
                  <li key={JSON.stringify(path)}>
                    <b>
                      {title(path)} · {outcome}
                    </b>
                    <div>
                      <code>{path.join(" / ")}</code>
                    </div>
                    <dl>
                      {(
                        [
                          ["Expected", expected],
                          ["Recorded", observed],
                        ] as const
                      ).map(([name, states]) => (
                        <div key={name}>
                          <dt>{name}</dt>
                          <dd>
                            {!states.length
                              ? "Unavailable"
                              : states.map((s) => (
                                  <div key={describe(s)}>
                                    {describe(s)} × {s.invocations}
                                  </div>
                                ))}
                          </dd>
                        </div>
                      ))}
                    </dl>
                    {reason && <p>{reason}</p>}
                  </li>
                ),
              )}
            </ol>
            <p className="gs-note">{report.limitation}</p>
          </section>
        )}
      </section>
    </details>
  );
}
