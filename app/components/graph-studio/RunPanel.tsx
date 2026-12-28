"use client";
import { useState } from "react";
import type { GraphDefinition } from "../../../lib/workflow/contract";
import {
  bodyOf,
  grantsFor,
  typeLabel,
  words,
  type SavedGraph,
  type StartValues,
  type Workspace,
} from "./model";
import { dataOf, RecordForm, toRecord, type Typed } from "./RecordForm";

function access(
  definition: GraphDefinition,
  workspace: Workspace,
  found = new Set<string>(),
) {
  for (const node of definition.nodes) {
    for (const g of grantsFor(node, workspace)) found.add(g);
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
  start: (
    event: string,
    grants: string[],
    values: StartValues,
  ) => Promise<void>;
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
  const listener = saved.definition.nodes.find(
    (n) => n.kind === "operation" && n.operation === "event",
  );
  const config = listener?.kind === "operation" ? listener.config : undefined;
  const carried = config && dataOf(String(config.data), workspace);
  const inputs = Object.entries(saved.definition.inputs).map(
    ([name, { type, required }]) => ({
      name,
      type,
      required,
      definition: dataOf(type, workspace),
    }),
  );
  // Lists and built-in values come from another graph or an agent.
  const blocked = inputs.find((i) => i.required && !i.definition);
  const [payload, setPayload] = useState<Typed>({});
  const [values, setValues] = useState<Record<string, Typed>>({});
  const [event, setEvent] = useState(
    config
      ? String(config.event)
      : saved.definition.nodes.some(
            (n) => n.kind === "operation" && n.operation === "review-packet",
          )
        ? "Research requested"
        : "Campaign requested",
  );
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
        await start(event, [...allowed], {
          inputs: Object.fromEntries(
            inputs.flatMap(({ name, required, definition }) =>
              definition && (required || values[name])
                ? [[name, toRecord(definition, values[name] ?? {})]]
                : [],
            ),
          ),
          ...(carried && { payload: toRecord(carried, payload) }),
        });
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
          readOnly={!!config}
          onChange={(e) => setEvent(e.target.value)}
        />
      </label>
      {carried && (
        <RecordForm
          label="Event data"
          definition={carried}
          typed={payload}
          onChange={setPayload}
        />
      )}
      {inputs.map(
        ({ name, definition }) =>
          definition && (
            <RecordForm
              key={name}
              label={words(name)}
              definition={definition}
              typed={values[name] ?? {}}
              onChange={(typed) => setValues({ ...values, [name]: typed })}
            />
          ),
      )}
      {blocked && (
        <p className="gs-note" role="alert">
          {words(blocked.name)} needs {typeLabel(blocked.type, workspace)},
          which cannot be typed here. Run this inside another graph, or have an
          agent start it.
        </p>
      )}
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
        <button className="primary" disabled={busy || !!blocked}>
          Start run
        </button>
        <button type="button" onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}
