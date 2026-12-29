"use client";
import { Plus, X } from "lucide-react";
import { useState } from "react";
import {
  dataDefinition,
  fieldKinds,
  type DataDefinition,
  type SavedData,
} from "../../../lib/workflow/data";
import { latestData } from "./model";

const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+|-+$/g, "")
    .slice(0, 50) || "data";

export function DataTypes({
  data,
  save,
  compact = false,
}: {
  compact?: boolean;
  data: SavedData[];
  save: (definition: DataDefinition, baseRevision: number) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<SavedData | null>(null);
  const [problem, setProblem] = useState("");
  const latest = latestData(data);
  const show = (next: SavedData | null) => {
    setDraft(next);
    setProblem("");
  };
  if (!draft) {
    const types = latest.map((d) => (
      <button
        key={d.definition.id}
        className="gs-quiet"
        onClick={() => show(d)}
      >
        {d.definition.name} r{d.revision}
      </button>
    ));
    return (
      <section aria-label="Your data">
        {compact && types.length ? (
          <details>
            <summary>Record types ({types.length})</summary>
            {types}
          </details>
        ) : (
          <h4>
            {compact ? "Define a record for inputs and outputs" : "Your data"}
          </h4>
        )}
        {!compact && types}
        <button
          className="gs-quiet"
          onClick={() =>
            show({
              revision: 0,
              definition: {
                id: "",
                name: "",
                description: "",
                fields: [{ name: "", kind: "text", description: "" }],
              },
            })
          }
        >
          <Plus size={13} /> New data
        </button>
      </section>
    );
  }

  const { definition, revision } = draft;
  const edit = (next: Partial<DataDefinition>) =>
    setDraft({ revision, definition: { ...definition, ...next } });
  const { fields } = definition;
  const set = (i: number, next: Partial<(typeof fields)[number]>) =>
    edit({ fields: fields.map((f, j) => (j === i ? { ...f, ...next } : f)) });
  const submit = async () => {
    let id = definition.id || slug(definition.name);
    if (!revision)
      for (let i = 2; latest.some((d) => d.definition.id === id); i++)
        id = slug(definition.name) + "-" + i;
    const parsed = dataDefinition.safeParse({ ...definition, id });
    if (!parsed.success) {
      const { path, message } = parsed.error.issues[0];
      const field = path[0] === "fields" && typeof path[1] === "number";
      setProblem(
        field && path[2] === "name"
          ? `Field ${Number(path[1]) + 1} needs a one-word name starting lowercase.`
          : path[0] === "name"
            ? "Name this data."
            : message,
      );
      return;
    }
    if (await save(parsed.data, revision)) show(null);
  };
  return (
    <section aria-label="Your data">
      <h4>{revision ? `${definition.name} r${revision}` : "New data"}</h4>
      <label>
        Data name
        <input
          value={definition.name}
          onChange={(e) => edit({ name: e.target.value })}
        />
      </label>
      <fieldset className="gs-rows">
        <legend>Fields</legend>
        {fields.map((f, i) => (
          <div className="gs-row" key={i}>
            <label>
              Field name
              <input
                value={f.name}
                onChange={(e) => set(i, { name: e.target.value })}
              />
            </label>
            <label>
              Kind
              <select
                value={f.kind}
                onChange={(e) =>
                  set(i, { kind: e.target.value as (typeof f)["kind"] })
                }
              >
                {fieldKinds.map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
            </label>
            <label>
              Meaning
              <input
                value={f.description}
                onChange={(e) => set(i, { description: e.target.value })}
              />
            </label>
            <button
              className="gs-icon"
              aria-label={`Remove field ${i + 1}`}
              onClick={() => edit({ fields: fields.filter((_, j) => j !== i) })}
            >
              <X size={13} />
            </button>
          </div>
        ))}
        <button
          className="gs-quiet"
          onClick={() =>
            edit({
              fields: [...fields, { name: "", kind: "text", description: "" }],
            })
          }
        >
          <Plus size={13} /> Add field
        </button>
      </fieldset>
      <p className="gs-note">
        Every value keeps its source, date and quote. A value nobody can support
        stays unknown.
      </p>
      {problem && (
        <p className="gs-note" role="alert">
          {problem}
        </p>
      )}
      <div className="gs-line">
        <button onClick={() => void submit()}>Save data r{revision + 1}</button>
        <button onClick={() => show(null)}>Cancel</button>
      </div>
    </section>
  );
}
