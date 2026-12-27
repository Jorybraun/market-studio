"use client";
import { useState } from "react";
import type { GraphDefinition } from "../../../lib/workflow/contract";
import { bodyOf, operationOf, type SavedGraph, type Workspace } from "./model";

function access(
  definition: GraphDefinition,
  workspace: Workspace,
  found = new Set<string>(),
) {
  for (const node of definition.nodes) {
    for (const g of operationOf(node, workspace)?.grants ?? []) found.add(g);
    const body = bodyOf(node, workspace);
    if (body) access(body, workspace, found);
  }
  return found;
}

export function RunPanel({
  saved,
  workspace,
  start,
  close,
}: {
  saved: SavedGraph;
  workspace: Workspace;
  start: (event: string, grants: string[]) => Promise<void>;
  close: () => void;
}) {
  const needed = [...access(saved.definition, workspace)].map(
    (id) =>
      workspace.grants.find((g) => g.id === id) ?? {
        id,
        title: id,
        ready: false,
      },
  );
  const [event, setEvent] = useState("Campaign requested");
  const [allowed, setAllowed] = useState(
    () => new Set(needed.filter((g) => g.ready).map((g) => g.id)),
  );
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="gs-run"
      aria-label="Start a run"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        await start(event, [...allowed]);
        setBusy(false);
      }}
    >
      <strong>
        Run {saved.definition.name} r{saved.revision}
      </strong>
      <label>
        Event
        <input
          required
          maxLength={120}
          value={event}
          onChange={(e) => setEvent(e.target.value)}
        />
      </label>
      {needed.length > 0 && (
        <fieldset className="gs-rows">
          <legend>Access for this run</legend>
          {needed.map((g) => (
            <label key={g.id} className="gs-check">
              <input
                type="checkbox"
                disabled={!g.ready}
                checked={allowed.has(g.id)}
                onChange={(e) => {
                  const next = new Set(allowed);
                  if (e.target.checked) next.add(g.id);
                  else next.delete(g.id);
                  setAllowed(next);
                }}
              />
              {g.title}
              {!g.ready && " · not connected"}
            </label>
          ))}
        </fieldset>
      )}
      <small>
        {workspace.testData
          ? "Test data. No provider or model is called."
          : "This run can read live sources and call models you allow above."}
      </small>
      <div className="gs-line">
        <button className="primary" disabled={busy}>
          Start run
        </button>
        <button type="button" onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}
