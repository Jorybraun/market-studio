"use client";
import { useState } from "react";
import type { GraphDefinition } from "../../../lib/workflow/contract";
import { Status } from "./GraphCanvas";
import {
  graphKey,
  runsUnder,
  startsWith,
  statusAt,
  words,
  type Hold,
  type Revisions,
  type RunSnapshot,
} from "./model";

// Turns a trace path into step titles by walking the pinned definitions.
export function pathTitles(
  path: readonly string[],
  root: GraphDefinition | undefined,
  revisions: Revisions,
) {
  let graph = root;
  return path.map((part) => {
    if (part.startsWith("pass:")) return "Pass " + part.slice(5);
    if (part.startsWith("item:")) return part.slice(5).replaceAll("-", " ");
    const node = graph?.nodes.find((n) => n.id === part);
    graph =
      node && node.kind !== "operation"
        ? revisions[graphKey(node.body.graph, node.body.revision)]
        : undefined;
    return node?.title ?? part;
  });
}

function Decision({
  hold,
  title,
  decide,
}: {
  hold: Hold;
  title: string;
  decide: (hold: Hold, choice: string, note: string) => Promise<void>;
}) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const retry = hold.choices.length === 1 && hold.choices[0] === "retry";
  return (
    <section className="gs-hold" aria-label={`Decision: ${title}`}>
      <strong>{title}</strong>
      <p>{hold.reason}</p>
      {!retry && (
        <label>
          Note
          <input value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
      )}
      <div className="gs-line">
        {hold.choices.map((choice) => (
          <button
            key={choice}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await decide(hold, choice, note);
              setBusy(false);
            }}
          >
            {words(choice)}
          </button>
        ))}
      </div>
    </section>
  );
}

export function Trace({
  run,
  revisions,
  prefix,
  node,
  decide,
  onShow,
}: {
  run: RunSnapshot;
  revisions: Revisions;
  prefix: string[];
  node?: string;
  decide: (hold: Hold, choice: string, note: string) => Promise<void>;
  onShow: (path: readonly string[]) => void;
}) {
  const root = revisions[graphKey(run.graph, run.revision)];
  const at = node ? [...prefix, node] : prefix;
  const items = node ? runsUnder(run.trace, at) : [];
  const events = run.trace.filter(
    (t) => startsWith(t.path, at) && (t.summary || t.status !== "running"),
  );
  const visible = events.slice(-200);
  const title = (path: readonly string[]) =>
    pathTitles(path, root, revisions).slice(prefix.length).join(" / ");
  return (
    <div className="gs-trace">
      <div className="gs-line">
        <span>
          Run {run.number} · {run.event.name}
        </span>
        <Status value={run.state} />
      </div>
      <small>
        {root?.name} r{run.revision}
      </small>
      {run.holds.map((h) => (
        <Decision
          key={h.path.join("/") + h.attempt}
          hold={h}
          title={pathTitles(h.path, root, revisions).join(" / ")}
          decide={decide}
        />
      ))}
      {items.length > 0 && (
        <section>
          <h4>{items[0].startsWith("item:") ? "Items" : "Passes"}</h4>
          <ul className="gs-items">
            {items.map((i) => {
              const own = statusAt(run.trace, [...at, i]);
              return (
                <li key={i}>
                  <button
                    className="gs-quiet"
                    onClick={() => onShow([...at, i, ""])}
                  >
                    <span>{pathTitles([i], root, revisions)[0]}</span>
                    {own && <Status value={own.status} />}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <h4>Events</h4>
      {!visible.length && <p className="gs-note">Not started.</p>}
      {events.length > visible.length && (
        <small>
          Latest {visible.length} of {events.length}
        </small>
      )}
      <ol className="gs-events" aria-label="Trace events">
        {visible.map((t) => (
          <li key={t.sequence}>
            <button className="gs-quiet" onClick={() => onShow(t.path)}>
              <span className="gs-line">
                <b>{title(t.path) || root?.name}</b>
                <Status value={t.status} />
              </span>
              {t.summary && <span>{t.summary}</span>}
              <small>
                {t.port ? words(t.port) + " · " : ""}
                {t.attempt > 1 ? `attempt ${t.attempt} · ` : ""}
                {new Date(t.at).toLocaleTimeString("en-GB")}
              </small>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
