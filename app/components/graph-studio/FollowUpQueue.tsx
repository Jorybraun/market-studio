"use client";
import { useState } from "react";
import type {
  FollowUpBoard,
  FollowUpChoice,
  FollowUpTask,
} from "../../../lib/workflow/follow-up";
import { send, errorText } from "./client";
import styles from "./follow-up.module.css";

export function FollowUpQueue({
  graph,
  mode,
}: {
  graph: string;
  mode: "test" | "live";
}) {
  const [choices, setChoices] = useState<FollowUpChoice[]>();
  const [history, setHistory] = useState<FollowUpTask[]>([]);
  const [selected, setSelected] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const choice = choices?.[selected];
  const check = async () => {
    setBusy(true);
    setError("");
    setChoices(undefined);
    setHistory([]);
    try {
      const board = await send<FollowUpBoard>({ op: "followUps", graph, mode });
      setChoices(board.choices);
      setHistory(board.tasks);
      setSelected(0);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className={styles.follow}>
      <summary>Compare approvals and review past follow-ups</summary>
      <p>
        Compare the two latest approvals for each market in this graph,
        including lists outside this dashboard’s filters.
      </p>
      <button disabled={busy} onClick={check}>
        {busy ? "Working…" : "Check for changes"}
      </button>
      {error && <p role="alert">{error}</p>}
      {history.length > 0 && (
        <section className={styles.tasks} aria-label="Follow-up history">
          <h3>Follow-up history</h3>
          {history.map((item) => (
            <article key={item.run}>
              <a
                href={"?run=" + encodeURIComponent(item.run)}
                target="_blank"
                rel="noreferrer"
              >
                {item.goal}
              </a>
              <small>
                {item.market} · Run {item.from} → Run {item.to} · r
                {item.revision} · Cap ${(item.budgetCents / 100).toFixed(2)}
              </small>
              <strong>
                {item.status === "held" ? "On hold" : item.status}
                {item.result && " · " + item.result}
              </strong>
            </article>
          ))}
        </section>
      )}
      {choices?.length === 0 && (
        <p role="status">
          No eligible change. This needs two unambiguous approvals of the same
          market and the same companies, with different coverage.
        </p>
      )}
      {choice && (
        <fieldset disabled={busy}>
          {choices && choices.length > 1 && (
            <label>
              Market comparison
              <select
                value={selected}
                onChange={(e) => setSelected(Number(e.target.value))}
              >
                {choices.map((item, i) => (
                  <option key={item.after} value={i}>
                    {item.market} · Runs {item.from} and {item.to}
                  </option>
                ))}
              </select>
            </label>
          )}
          <strong>
            {choice.market} · Run {choice.from} → Run {choice.to}
          </strong>
          <p>{choice.question}</p>
          <small>Supported / contrary / mixed / unknown</small>
          <ul>
            {choice.changes.map((change) => (
              <li key={change}>{change}</li>
            ))}
          </ul>
        </fieldset>
      )}
    </details>
  );
}
