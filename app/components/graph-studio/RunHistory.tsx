"use client";
import { useState } from "react";
import type { RunHistory } from "../../../lib/workflow/run-inspection";
import { errorText, send } from "./client";
import { RunActivity } from "./RunActivity";
import { RunEvaluation } from "./RunEvaluation";
import { words } from "./model";
import { CompareRuns, type RecordedRun } from "./RunComparison";

function decisionLabel(item: RunHistory["recent"][number]) {
  const choice = words(item.choice);
  switch (item.kind) {
    case "effect":
      return "call recovery · " + choice;
    case "handoff":
      return (
        "draft handoff · " +
        (["sent", "failed"].includes(item.choice) ? "reported " : "") +
        choice
      );
    case "reply":
      if (item.actor === "timer" && item.choice === "noReply")
        return "reply timed out";
      return item.choice === "replied"
        ? "reply reported"
        : "reply status · " + choice;
    case "wait":
      return "review · " + choice;
  }
}

export function HistoryPanel({
  run,
  runs,
  activityPath,
  title,
  onShow,
}: {
  run: RecordedRun;
  runs: RecordedRun[];
  activityPath?: string[];
  title: (path: string[], revision?: number) => string;
  onShow: (path: string[]) => void;
}) {
  const [history, setHistory] = useState<RunHistory>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const inspect = async () => {
    setBusy(true);
    setError("");
    setHistory(undefined);
    try {
      setHistory(
        await send<RunHistory>({ op: "inspectRun", run: run.id, activityPath }),
      );
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  };
  if (!history)
    return (
      <div className="gs-line">
        <button type="button" onClick={inspect} disabled={busy}>
          {busy ? "Reading history…" : "Inspect run history"}
        </button>
        {error && <span role="alert">{error}</span>}
      </div>
    );
  const { outputOrigins, unresolvedOutputs, handoffs, decisions, recent } =
    history;
  const count =
    decisions.operator + decisions.agent + decisions.timer + decisions.other;
  return (
    <section
      className="gs-explain"
      aria-label="Run history"
      style={{ gridTemplateColumns: "minmax(0,1fr)", overflowWrap: "anywhere" }}
    >
      <div className="gs-line">
        <h4>Run history · r{history.revision}</h4>
        <button
          className="gs-quiet"
          type="button"
          onClick={() => setHistory(undefined)}
        >
          Close history
        </button>
      </div>
      <small>
        {history.mode === "test"
          ? "Simulation"
          : history.mode === "live"
            ? "Live mode"
            : "Data mode unknown"}{" "}
        · {history.status}
      </small>
      {history.status !== "complete" && (
        <button type="button" onClick={inspect}>
          Refresh history
        </button>
      )}
      {history.graph === run.graph && history.revision === run.revision && (
        <RunActivity
          history={history}
          focus={activityPath}
          title={title}
          onShow={(path) => {
            setHistory(undefined);
            onShow(path);
          }}
        />
      )}
      {history.status === "complete" &&
        history.graph === run.graph &&
        history.revision === run.revision &&
        history.mode === run.dataMode && (
          <>
            <CompareRuns current={run} runs={runs} title={title} />
            {history.routeChoices && (
              <RunEvaluation
                run={run}
                choices={history.routeChoices}
                title={title}
              />
            )}
          </>
        )}
      {outputOrigins.length > 0 && (
        <>
          <strong>Final outputs</strong>
          {outputOrigins.map((row) => (
            <button
              key={row.output}
              type="button"
              title={`${row.graph} r${row.revision} / ${row.path.join(" / ")}`}
              style={{
                display: "grid",
                gap: 3,
                textAlign: "left",
                whiteSpace: "normal",
                overflowWrap: "anywhere",
              }}
              onClick={() => {
                setHistory(undefined);
                onShow(row.path);
              }}
            >
              <span>
                {words(row.output)} · {title(row.path)}
              </span>
              <small>
                Graph r{row.revision} · {row.operation} r{row.operationRevision}{" "}
                · {row.port}
              </small>
            </button>
          ))}
          <small>Open a card to check its record and citations.</small>
        </>
      )}
      {unresolvedOutputs.length > 0 && (
        <p>Origin unresolved for {unresolvedOutputs.map(words).join(", ")}.</p>
      )}
      <strong>Decisions</strong>
      <span>
        {count} recorded · {decisions.pending} unanswered · {decisions.retries}{" "}
        retries authorized
      </span>
      {!!recent.length && (
        <details>
          <summary>Recent decisions ({recent.length})</summary>
          {recent.map((item, i) => (
            <p key={i}>
              {words(item.actor)} · {decisionLabel(item)}
              <br />
              <small>{item.at.replace("T", " ")}</small>
            </p>
          ))}
        </details>
      )}
      {Object.values(handoffs).some(Boolean) && (
        <>
          <strong>Draft handoffs</strong>
          <span>
            {handoffs.offered} offered · {handoffs.claimed} awaiting report
          </span>
          <span>
            {handoffs.reportedSent} reported sent · {handoffs.reportedFailed}{" "}
            reported failed
          </span>
          {!!handoffs.unresolved && (
            <span>{handoffs.unresolved} unresolved</span>
          )}
          <small>
            Delivery is unconfirmed. These are reports from the sender.
          </small>
        </>
      )}
    </section>
  );
}
