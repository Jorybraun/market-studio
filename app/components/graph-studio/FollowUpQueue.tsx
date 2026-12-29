"use client";
import { useState } from "react";
import type {
  FollowUpBoard,
  FollowUpChoice,
  FollowUpTask,
} from "../../../lib/workflow/follow-up";
import { send, errorText } from "./client";
import styles from "./follow-up.module.css";

type Task = { run: string; revision: number; status: string };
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
  const [goal, setGoal] = useState("");
  const [budget, setBudget] = useState("50");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [task, setTask] = useState<Task>();
  const choice = choices?.[selected];
  const budgetCents = Number(budget);
  const check = async () => {
    setBusy(true);
    setError("");
    setTask(undefined);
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
  const queue = async () => {
    if (!choice || busy) return;
    setBusy(true);
    setError("");
    try {
      setTask(
        await send<Task>({
          op: "queueFollowUp",
          mode,
          graph,
          request: {
            before: choice.before,
            after: choice.after,
            goal,
            budgetCents,
            grant: "model.call",
          },
        }),
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className={styles.follow}>
      <summary>Follow up on changed evidence</summary>
      <p>
        Compare the two latest approvals for each market in this graph,
        including lists outside this dashboard’s filters. A repeat with the same
        coverage leaves Eve idle.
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
      {choice && !task && (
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
          <div>
            <label>
              Research goal
              <input
                value={goal}
                maxLength={500}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="What could we check next?"
              />
            </label>
            <label>
              Budget in US cents
              <input
                type="number"
                min={1}
                max={100}
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
              />
            </label>
          </div>
          <p>
            {mode === "test" ? "Simulation only. No live calls. " : ""}Queue an
            editable planning graph with a designer and critic. Approval in the
            run allows up to two rounds under this model budget. Only the goal
            and aggregate counts go to the planners. No experiment runs.
          </p>
          <button
            disabled={
              goal.trim().length < 3 ||
              !Number.isInteger(budgetCents) ||
              budgetCents < 1 ||
              budgetCents > 100
            }
            onClick={queue}
          >
            Queue for review
          </button>
        </fieldset>
      )}
      {task && (
        <p role="status">
          Follow-up r{task.revision} · {task.status} ·{" "}
          <a
            href={"?run=" + encodeURIComponent(task.run)}
            target="_blank"
            rel="noreferrer"
          >
            Open task in Studio
          </a>
        </p>
      )}
    </details>
  );
}
