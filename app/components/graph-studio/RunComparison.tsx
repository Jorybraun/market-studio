"use client";
import { useState } from "react";
import type { RunComparison } from "../../../lib/workflow/run-comparison";
import { errorText, send } from "./client";
import type { RunSnapshot } from "./model";

export type RecordedRun = Pick<
  RunSnapshot,
  "id" | "graph" | "number" | "revision" | "state" | "dataMode"
>;
type Title = (path: string[], revision: number) => string;

const label = (run: RecordedRun) => `Run ${run.number} · r${run.revision}`;

function States({ rows }: { rows: RunComparison["routes"][number]["before"] }) {
  if (!rows.length) return <span className="gs-note">No record</span>;
  return (
    <ul>
      {rows.map(({ status, port, invocations, maxAttempt }) => (
        <li key={JSON.stringify([status, port])}>
          {status}
          {port && (
            <>
              {" "}
              · <b>{port}</b>
            </>
          )}{" "}
          × {invocations}
          {maxAttempt > 1 && <small>Up to attempt {maxAttempt}</small>}
        </li>
      ))}
    </ul>
  );
}

function Changes({ report, title }: { report: RunComparison; title: Title }) {
  const { before, after, routes, cards, wiringChanged, grantChanges } = report;
  const partial =
    report.partial || before.omittedGroups > 0 || after.omittedGroups > 0;
  function names(path: string[], left: boolean, right: boolean) {
    const a = left && title(path, before.revision);
    const b = right && title(path, after.revision);
    return a && b && a !== b ? a + " → " + b : a || b;
  }
  return (
    <>
      <dl>
        <dt>Model calls</dt>
        <dd>
          {before.effects.modelCalls} → {after.effects.modelCalls}
        </dd>
        <dt>Source reads</dt>
        <dd>
          {before.effects.sourceReads} → {after.effects.sourceReads}
        </dd>
        <dt>Recorded steps</dt>
        <dd>
          {before.invocations} → {after.invocations}
        </dd>
      </dl>
      {report.runtimePinsChanged && (
        <p>Recorded operations or dependencies changed.</p>
      )}
      {!grantChanges ? (
        <p>Recorded grants and spending limits unavailable for comparison.</p>
      ) : Object.values(grantChanges).some(Boolean) ? (
        <div>
          <h4>Recorded permissions changed</h4>
          <p>
            Grants added {grantChanges.added} · removed {grantChanges.removed}
          </p>
          <p>
            Limits raised {grantChanges.limitsRaised} · lowered{" "}
            {grantChanges.limitsLowered}
          </p>
          <small>Includes unused grants. Limits apply to shared grants.</small>
        </div>
      ) : (
        <p>Recorded grants and spending limits unchanged.</p>
      )}
      <div>
        <h4>Root graph</h4>
        {(["added", "removed", "changed"] as const).map((change) =>
          cards[change].map((id) => (
            <div key={change + id}>
              {change === "added"
                ? "Added"
                : change === "removed"
                  ? "Removed"
                  : "Changed"}
              {" · "}
              {names([id], change !== "added", change !== "removed")}{" "}
              <small>({id})</small>
            </div>
          )),
        )}
        {!cards.added.length &&
          !cards.removed.length &&
          !cards.changed.length && <p>No card changes</p>}
        <p>Ports and connections {wiringChanged ? "changed" : "unchanged"}</p>
      </div>
      {partial ? (
        <p role="status">Route comparison unavailable for truncated traces.</p>
      ) : routes.length ? (
        <div>
          <h4>Changed paths ({routes.length})</h4>
          <p className="gs-note">
            Each count shows invocations on that path. Items and passes are
            grouped.
          </p>
          <ol aria-label="Changed paths">
            {routes.map((row) => (
              <li key={JSON.stringify(row.path)}>
                <strong>
                  {names(row.path, !!row.before.length, !!row.after.length)}
                </strong>
                <div className="gs-route-pair">
                  <States rows={row.before} />
                  <span aria-label="to">→</span>
                  <States rows={row.after} />
                </div>
              </li>
            ))}
          </ol>
        </div>
      ) : (
        <p>No recorded route changes.</p>
      )}
    </>
  );
}

// Mount a fresh request and result for each ordered pair. Leaving the run,
// clearing the choice or switching baselines discards even a late response.
function Pair({
  before,
  after,
  title,
}: {
  before?: RecordedRun;
  after: RecordedRun;
  title: Title;
}) {
  const [report, setReport] = useState<RunComparison>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function compare() {
    if (!before || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await send<RunComparison>({
        op: "compareRuns",
        before: before.id,
        after: after.id,
      });
      if (
        result.graph !== after.graph ||
        result.mode !== after.dataMode ||
        result.before.revision !== before.revision ||
        result.after.revision !== after.revision
      )
        throw Error(
          "The comparison does not match the selected runs. Reopen history and try again.",
        );
      setReport(result);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }
  if (report && before)
    return (
      <section aria-label="Run comparison" className="gs-run-diff">
        <strong>
          {label(before)} → {label(after)}
        </strong>
        <Changes report={report} title={title} />
      </section>
    );
  return (
    <>
      <button type="button" onClick={compare} disabled={!before || busy}>
        {busy ? "Comparing…" : "Compare runs"}
      </button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

export function CompareRuns({
  current,
  runs,
  title,
}: {
  current: RecordedRun;
  runs: readonly RecordedRun[];
  title: Title;
}) {
  const [id, setId] = useState("");
  if (current.state !== "complete") return null;
  if (current.dataMode !== "test" && current.dataMode !== "live")
    return <p className="gs-note">Run comparison needs a known data mode.</p>;
  const choices = runs
    .filter(
      (r) =>
        r.id !== current.id &&
        r.graph === current.graph &&
        r.state === "complete" &&
        r.dataMode === current.dataMode,
    )
    .toSorted((a, b) => b.number - a.number);
  if (!choices.length)
    return (
      <p className="gs-note">
        No other completed runs of this graph in the same mode are loaded.
      </p>
    );
  const before = choices.find((r) => r.id === id);
  return (
    <div className="gs-run-compare">
      <label>
        Compare with run {current.number}
        <select
          value={before?.id ?? ""}
          onChange={(event) => setId(event.target.value)}
        >
          <option value="">Choose a baseline run…</option>
          {choices.map((r) => (
            <option key={r.id} value={r.id}>
              {label(r)}
            </option>
          ))}
        </select>
      </label>
      <Pair
        key={JSON.stringify([before?.id, current.id])}
        before={before}
        after={current}
        title={title}
      />
    </div>
  );
}
