"use client";
import { useState } from "react";
import type { GraphDefinition } from "../../../lib/workflow/contract";
import { baseType, listOf } from "../../../lib/workflow/data";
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
import { readRunInputs } from "./run-inputs";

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
  // A file can supply saved custom records, never built-in decisions or grants.
  const blocked = inputs.find((i) => i.required && !i.definition);
  const fileAvailable =
    inputs.length > 0 &&
    inputs.every(({ type }) => {
      const base = baseType(type);
      return (
        (type === base || type === listOf(base)) && dataOf(base, workspace)
      );
    });
  const [importing, setImporting] = useState(!!blocked && fileAvailable);
  const [loaded, setLoaded] = useState<StartValues["inputs"] | null>(null);
  const [fileError, setFileError] = useState("");
  const [reading, setReading] = useState(false);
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
  const canSubmit = !busy && !reading && (importing ? !!loaded : !blocked);
  const template = () => {
    const example = Object.fromEntries(
      inputs.map(({ type, name }) => {
        const base = baseType(type);
        const record = toRecord(dataOf(base, workspace)!, {});
        return [
          name,
          type === base ? record : [{ key: "row-1", value: record }],
        ];
      }),
    );
    const href = URL.createObjectURL(
      new Blob([JSON.stringify(example, null, 2)], {
        type: "application/json",
      }),
    );
    const link = document.createElement("a");
    link.href = href;
    link.download =
      saved.definition.id + "-inputs-r" + saved.revision + ".json";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(href), 1500);
  };
  const readFile = async (file: File | undefined) => {
    setLoaded(null);
    setFileError("");
    if (!file) return;
    setReading(true);
    if (!workspace.testData) setAllowed(new Set());
    try {
      if (file.size > 1_000_000)
        throw Error("Choose a JSON file of at most 1 MB.");
      const text = await file.text().catch(() => {
        throw Error("Could not read this file. Choose it again.");
      });
      setLoaded(readRunInputs(text, saved.definition.inputs, workspace.data));
    } catch (err) {
      setFileError(
        err instanceof Error ? err.message : "Check the input file.",
      );
    } finally {
      setReading(false);
    }
  };
  return (
    <form
      className="gs-run"
      aria-label="Start a run"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!canSubmit) return;
        setBusy(true);
        await start(event, [...allowed], {
          inputs:
            importing && loaded
              ? loaded
              : Object.fromEntries(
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
      {fileAvailable && !blocked && (
        <label className="gs-check">
          <input
            type="checkbox"
            checked={importing}
            disabled={reading || busy}
            onChange={(e) => {
              setImporting(e.target.checked);
              setFileError("");
              setLoaded(null);
            }}
          />
          Use JSON inputs
        </label>
      )}
      {importing && (
        <fieldset className="gs-rows">
          <legend>Input records</legend>
          <small>
            Check the data locally. Starting the run saves these records in this
            workspace.
          </small>
          <button type="button" onClick={template}>
            Download input template
          </button>
          <label>
            Input JSON file
            <input
              type="file"
              accept=".json,application/json"
              disabled={reading || busy}
              onChange={(e) => void readFile(e.target.files?.[0])}
            />
          </label>
          {reading && <p role="status">Checking inputs…</p>}
          {fileError && <p role="alert">{fileError}</p>}
          {loaded && (
            <p role="status">
              Ready to run ·{" "}
              {Object.entries(loaded)
                .map(
                  ([name, v]) =>
                    words(name) + " " + (Array.isArray(v) ? v.length : 1),
                )
                .join(" · ")}
            </p>
          )}
        </fieldset>
      )}
      {!importing &&
        inputs.map(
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
      {blocked && !importing && (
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
        <button className="primary" disabled={!canSubmit}>
          Start run
        </button>
        <button type="button" onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}
