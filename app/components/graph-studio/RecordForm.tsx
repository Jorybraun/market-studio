"use client";
import { z } from "zod";
import { citationGuidance, needsIndependentSource } from "./run-inputs";
import type { Json } from "../../../lib/workflow/contract";
import {
  dataRef,
  citationLink,
  evidence,
  type DataDefinition,
  type Evidence,
} from "../../../lib/workflow/data";
import { words, type Workspace } from "./model";

export type Typed = Record<string, string>;
export type SourceEntry = Evidence & { attachedTo?: string };
type Sources = Record<string, SourceEntry>;
export type RecordDraft = { values: Typed; sources: Sources };
export const emptyRecord = (): RecordDraft => ({ values: {}, sources: {} });

export function dataOf(type: string, { data }: Workspace) {
  const ref = dataRef(type);
  return (
    ref &&
    data.find(
      (d) => d.definition.id === ref.data && d.revision === ref.revision,
    )?.definition
  );
}

function own<T>(values: Record<string, T>, key: string) {
  return Object.hasOwn(values, key) ? values[key] : undefined;
}

// Only copy user-supplied evidence, without fetching the link or inferring
// the observation date. Keep the passage verbatim, including whitespace.
export function citationOf(entry: SourceEntry): Evidence | undefined {
  const { source, observedAt, quote } = entry;
  if (
    needsIndependentSource(entry) ||
    !source.trim() ||
    !quote.trim() ||
    !z.iso.date().safeParse(observedAt).success
  )
    return;
  const url = entry.url?.trim() ? citationLink(entry.url) : null;
  if (url === undefined) return;
  const checked = evidence.safeParse({
    source: source.trim(),
    observedAt,
    quote,
    url,
  });
  return checked.success ? checked.data : undefined;
}

function attached(text: string, entry: SourceEntry) {
  return text && entry.attachedTo === text ? citationOf(entry) : undefined;
}

export function pendingSource(draft: RecordDraft) {
  return Object.entries(draft.sources).some(
    ([name, entry]) => !attached(own(draft.values, name)?.trim() ?? "", entry),
  );
}

export const toRecord = (
  { fields }: DataDefinition,
  typed: Typed,
  sources: Sources = {},
): Json =>
  Object.fromEntries(
    fields.map(({ name, kind }) => {
      const text = (own(typed, name) ?? "").trim();
      const value = !text
        ? null
        : kind === "number"
          ? Number(text)
          : kind === "boolean"
            ? text === "true"
            : kind === "list"
              ? text.split("\n").flatMap((line) => line.trim() || [])
              : text;
      const source = own(sources, name);
      const citation = source && attached(text, source);
      if (source && !citation)
        throw Error(
          "Finish or remove the pending source for " + words(name) + ".",
        );
      return [name, { value, evidence: citation ? [citation] : [] }];
    }),
  );

function FieldSource({
  name,
  text,
  entry,
  change,
}: {
  name: string;
  text: string;
  entry?: SourceEntry;
  change: (entry?: SourceEntry) => void;
}) {
  if (!entry)
    return text ? (
      <div className="gs-source-line">
        <small>Uncited</small>
        <button
          type="button"
          aria-label={"Add source for " + name}
          onClick={() =>
            change({ source: "", observedAt: "", url: null, quote: "" })
          }
        >
          Add source
        </button>
      </div>
    ) : null;

  const leadOnly = needsIndependentSource(entry);
  const citation = citationOf(entry);
  const ready = text && entry.attachedTo === text ? citation : undefined;
  const edit = (update: Partial<Evidence> = {}) =>
    change({ ...entry, ...update, attachedTo: undefined });
  return (
    <div
      className="gs-field-source"
      role="group"
      aria-label={"Source for " + name}
    >
      {ready ? (
        <>
          <div>
            <strong>Citable</strong> · {ready.source} · {ready.observedAt}
          </div>
          <p>{ready.quote}</p>
          {ready.url && <small>{ready.url}</small>}
        </>
      ) : (
        <>
          {entry.attachedTo && entry.attachedTo !== text && (
            <p role="alert">
              The value changed. Check the passage before attaching it again.
            </p>
          )}
          <label>
            Source name
            <input
              required
              maxLength={200}
              value={entry.source}
              onChange={(e) => edit({ source: e.target.value })}
            />
          </label>
          <label>
            Date observed
            <input
              required
              type="date"
              value={entry.observedAt}
              onChange={(e) => edit({ observedAt: e.target.value })}
            />
          </label>
          <label>
            Canonical URL (optional)
            <input
              type="url"
              maxLength={4000}
              placeholder="https://"
              value={entry.url ?? ""}
              onChange={(e) => edit({ url: e.target.value || null })}
            />
          </label>
          <label>
            Exact passage
            <textarea
              required
              maxLength={5000}
              rows={3}
              value={entry.quote}
              onChange={(e) => edit({ quote: e.target.value })}
            />
          </label>
          {leadOnly ? (
            <p role="alert">{citationGuidance}</p>
          ) : !text ? (
            <small>Enter a value or remove the source.</small>
          ) : (
            !citation && (
              <small>
                Enter a source, date and passage. Links must use HTTP or HTTPS
                without credentials.
              </small>
            )
          )}
        </>
      )}
      <div className="gs-source-line">
        {ready ? (
          <button type="button" onClick={() => edit()}>
            Edit source
          </button>
        ) : (
          <button
            type="button"
            disabled={!citation || !text}
            onClick={() => change({ ...entry, attachedTo: text })}
          >
            Attach source
          </button>
        )}
        <button type="button" className="gs-quiet" onClick={() => change()}>
          Remove source
        </button>
      </div>
    </div>
  );
}

export function RecordForm({
  label,
  definition,
  draft,
  onChange,
}: {
  label: string;
  definition: DataDefinition;
  draft: RecordDraft;
  onChange: (draft: RecordDraft) => void;
}) {
  return (
    <fieldset className="gs-rows">
      <legend>{label}</legend>
      {definition.fields.map(({ name, kind, description }) => {
        const field = {
          value: own(draft.values, name) ?? "",
          onChange: (e: { target: { value: string } }) =>
            onChange({
              ...draft,
              values: { ...draft.values, [name]: e.target.value },
            }),
        };
        return (
          <div key={name}>
            <label title={description}>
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
            <FieldSource
              name={words(name)}
              text={field.value.trim()}
              entry={own(draft.sources, name)}
              change={(entry) => {
                const sources = { ...draft.sources };
                if (entry) sources[name] = entry;
                else delete sources[name];
                onChange({ ...draft, sources });
              }}
            />
          </div>
        );
      })}
    </fieldset>
  );
}
