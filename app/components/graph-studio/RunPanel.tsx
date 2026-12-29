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
import {
  dataOf,
  emptyRecord,
  pendingSource,
  RecordForm,
  toRecord,
  type RecordDraft,
} from "./RecordForm";
import { readRunInputs } from "./run-inputs";

type Row = { key: string; draft: RecordDraft };
const newRow = (key = "row-1"): Row => ({ key, draft: emptyRecord() });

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
    ([name, { type, required }]) => {
      const base = baseType(type);
      const list = type === listOf(base);
      return {
        name,
        type,
        required,
        list,
        definition: type === base || list ? dataOf(base, workspace) : undefined,
      };
    },
  );
  // A file can supply saved custom records, never built-in decisions or grants.
  const blocked = inputs.find((i) => i.required && !i.definition);
  const fileAvailable =
    inputs.length > 0 && inputs.every((i) => !!i.definition);
  const [importing, setImporting] = useState(
    fileAvailable && inputs.some((i) => i.required && i.list),
  );
  const [loaded, setLoaded] = useState<StartValues["inputs"] | null>(null);
  const [fileError, setFileError] = useState("");
  const [reading, setReading] = useState(false);
  const [payload, setPayload] = useState(emptyRecord);
  const [values, setValues] = useState(new Map<string, Row[]>());
  const rowsOf = (name: string) => values.get(name) ?? [newRow()];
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
  const pending =
    (carried && pendingSource(payload)) ||
    (!importing &&
      [...values.values()].some((rows) =>
        rows.some((row) => pendingSource(row.draft)),
      ));
  const canSubmit =
    !busy && !reading && !pending && (importing ? !!loaded : !blocked);
  const clearAccess = () => {
    if (!workspace.testData && allowed.size) setAllowed(new Set());
  };
  const replaceRows = (name: string, rows: Row[]) => {
    clearAccess();
    setValues(new Map(values).set(name, rows));
  };
  const records = (): StartValues["inputs"] => {
    const result: StartValues["inputs"] = {};
    for (const { name, definition, list, required } of inputs) {
      if (!definition || (!required && !values.has(name))) continue;
      const entries = rowsOf(name).map(({ key, draft }) => ({
        key,
        value: toRecord(definition, draft.values, draft.sources),
      }));
      result[name] = list ? entries : entries[0].value;
    }
    return result;
  };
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
          inputs: importing && loaded ? loaded : records(),
          ...(carried && {
            payload: toRecord(carried, payload.values, payload.sources),
          }),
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
      {(carried || inputs.some((i) => i.definition)) && (
        <div className="gs-entry-note">
          <p>
            Only cited values can support an agent answer. Studio saves your
            inputs with this run. It does not open or verify source links.
          </p>
          {!workspace.testData && needed.length > 0 && (
            <p>
              Enabled models may receive these records. Choose access after
              editing.
            </p>
          )}
        </div>
      )}
      {carried && (
        <RecordForm
          label="Event data"
          definition={carried}
          draft={payload}
          onChange={(next) => {
            clearAccess();
            setPayload(next);
          }}
        />
      )}
      {fileAvailable && !blocked && (
        <label className="gs-check">
          <input
            type="checkbox"
            checked={importing}
            disabled={reading || busy}
            onChange={(e) => {
              clearAccess();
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
            To enter records and attach sources here, uncheck Use JSON inputs.
          </small>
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
        inputs.map(({ name, definition, list }) => {
          if (!definition) return null;
          const rows = rowsOf(name);
          const label = words(name);
          return (
            <div key={name} className="gs-entry-rows">
              {rows.map(({ key, draft }, index) => (
                <div className="gs-entry-row" key={key}>
                  <RecordForm
                    label={list ? label + " · " + key : label}
                    definition={definition}
                    draft={draft}
                    onChange={(next) =>
                      replaceRows(
                        name,
                        rows.map((row) =>
                          row.key === key ? { key, draft: next } : row,
                        ),
                      )
                    }
                  />
                  {list && rows.length > 1 && (
                    <button
                      type="button"
                      className="gs-quiet"
                      aria-label={"Remove " + label + " " + key}
                      onClick={() =>
                        replaceRows(
                          name,
                          rows.filter((_, i) => i !== index),
                        )
                      }
                    >
                      Remove row
                    </button>
                  )}
                </div>
              ))}
              {list && (
                <button
                  type="button"
                  onClick={() => {
                    let n = rows.length + 1;
                    while (rows.some((r) => r.key === "row-" + n)) n++;
                    replaceRows(name, [...rows, newRow("row-" + n)]);
                  }}
                >
                  Add row to {label}
                </button>
              )}
            </div>
          );
        })}
      {pending && (
        <p role="status">
          Attach or remove each pending source before starting.
        </p>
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
          ? "Test data. No live model or provider is called."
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
