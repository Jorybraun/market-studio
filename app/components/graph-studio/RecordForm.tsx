"use client";
import type { Json } from "../../../lib/workflow/contract";
import { dataRef, type DataDefinition } from "../../../lib/workflow/data";
import { words, type Workspace } from "./model";

export type Typed = Record<string, string>;

export function dataOf(type: string, { data }: Workspace) {
  const ref = dataRef(type);
  return (
    ref &&
    data.find(
      (d) => d.definition.id === ref.data && d.revision === ref.revision,
    )?.definition
  );
}

// Typed values have no source, and an empty one is unknown.
export const toRecord = ({ fields }: DataDefinition, typed: Typed): Json =>
  Object.fromEntries(
    fields.map(({ name, kind }) => {
      const text = (Object.hasOwn(typed, name) ? typed[name] : "").trim();
      const value = !text
        ? null
        : kind === "number"
          ? Number(text)
          : kind === "boolean"
            ? text === "true"
            : kind === "list"
              ? text.split("\n").flatMap((line) => line.trim() || [])
              : text;
      return [name, { value, evidence: [] }];
    }),
  );

export function RecordForm({
  label,
  definition,
  typed,
  onChange,
}: {
  label: string;
  definition: DataDefinition;
  typed: Typed;
  onChange: (typed: Typed) => void;
}) {
  return (
    <fieldset className="gs-rows">
      <legend>{label}</legend>
      {definition.fields.map(({ name, kind, description }) => {
        const field = {
          value: Object.hasOwn(typed, name) ? typed[name] : "",
          onChange: (e: { target: { value: string } }) =>
            onChange({ ...typed, [name]: e.target.value }),
        };
        return (
          <label key={name} title={description}>
            {words(name)}
            {kind === "boolean" ? (
              <select {...field}>
                <option value="">Unknown</option>
                <option value="true">Yes</option>
                <option value="false">No</option>
              </select>
            ) : kind === "list" ? (
              <textarea rows={3} placeholder="One per line" {...field} />
            ) : (
              <input
                type={
                  kind === "number" || kind === "date" || kind === "url"
                    ? kind
                    : "text"
                }
                step={kind === "number" ? "any" : undefined}
                {...field}
              />
            )}
          </label>
        );
      })}
    </fieldset>
  );
}
