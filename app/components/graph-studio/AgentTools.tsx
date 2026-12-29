"use client";
import { Plus, X } from "lucide-react";
import type { ReactNode } from "react";
import type { z } from "zod";
import type { Json } from "../../../lib/workflow/contract";
import { recordPort } from "./agent-connections";
import type { CatalogEntry } from "./model";

type Config = Record<string, Json>;
type Schema = z.core.JSONSchema.BaseSchema;
const strings = (v: Json | undefined) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
const rows = (v: Json | undefined) =>
  Array.isArray(v)
    ? v.filter(
        (x): x is Config => !!x && typeof x === "object" && !Array.isArray(x),
      )
    : [];

export function toolNames(config: Config) {
  return [
    ...rows(config.lookups).map((l) => String(l.name || "Unnamed lookup")),
    ...strings(config.tools),
  ];
}

// The serialized operation contract determines what this revision can offer.
// Editing this assignment does not grant the card access or invoke a tool.
export function AgentTools({
  operation,
  config,
  update,
  children,
}: {
  children?: ReactNode;
  operation: CatalogEntry;
  config: Config;
  update: (config: Config, field: string) => void;
}) {
  const schema = operation.config.properties ?? {};
  const tools = strings(config.tools);
  const available = ((schema.tools as Schema)?.items as Schema)?.enum ?? [];
  const reader = tools.includes("read-page");
  const pages = strings(config.allowedPages);
  const sites = strings(config.sites);
  const withoutReader = () => {
    const next = { ...config };
    delete next.allowedPages;
    next.sites = [];
    next.tools = tools.filter((t) => t !== "read-page");
    return next;
  };
  function toggle(name: string, on: boolean) {
    const next = on ? [...tools, name] : tools.filter((t) => t !== name);
    if (name !== "read-page") return update({ ...config, tools: next }, name);
    if (!on) return update(withoutReader(), name);
    // A new page tool must never start with unrestricted read access.
    update(
      {
        ...config,
        tools: next,
        ...(!pages.length && !sites.length && { allowedPages: [""] }),
      },
      name,
    );
  }
  function scope(field: "allowedPages" | "sites") {
    const exact = field === "allowedPages";
    const values = exact ? pages : sites;
    const label = exact ? "Exact page" : "Allowed site";
    const max = (schema[field] as Schema)?.maxItems;
    const set = (next: string[], id: string) => {
      if (!next.length && !(exact ? sites : pages).length)
        return update(withoutReader(), id);
      const value = { ...config, [field]: next };
      if (exact && !next.length) delete value.allowedPages;
      update(value, id);
    };
    return (
      <div className="gs-scope">
        {values.map((value, i) => (
          <div key={i} className="gs-line">
            <label>
              {label} {i + 1}
              <input
                value={value}
                placeholder={
                  exact ? "https://example.org/guide" : "example.org"
                }
                onChange={(e) =>
                  set(
                    values.map((a, j) => (i === j ? e.target.value : a)),
                    field + i,
                  )
                }
              />
            </label>
            <button
              className="gs-icon"
              aria-label={"Remove " + label.toLowerCase() + " " + (i + 1)}
              onClick={() =>
                set(
                  values.filter((_, j) => j !== i),
                  field + "-remove-" + i,
                )
              }
            >
              <X size={14} />
            </button>
          </div>
        ))}
        <button
          className="gs-quiet"
          disabled={typeof max === "number" && values.length >= max}
          onClick={() => set([...values, ""], field + "-add")}
        >
          <Plus size={13} /> Add {exact ? "exact page" : "site"}
        </button>
      </div>
    );
  }
  const lookups = rows(config.lookups);
  const inputNames = rows(config.inputs).flatMap(({ name, type, required }) =>
    required !== false &&
    typeof name === "string" &&
    name &&
    typeof type === "string" &&
    recordPort(type)
      ? [name]
      : [],
  );
  const max = (schema.lookups as Schema)?.maxItems;
  const unused = inputNames.find(
    (name) => !lookups.some((l) => l.input === name),
  );
  const setLookups = (lookups: Config[], field: string) =>
    update({ ...config, lookups }, field);
  return (
    <fieldset className="gs-rows gs-tools">
      <legend>Tools and sources</legend>
      <p className="gs-note">
        {toolNames(config).length
          ? "Only selected tools are available to this agent. Runs require their own permissions."
          : "This agent can only use the inputs wired to its card."}
      </p>
      {available.map((entry) => {
        const name = String(entry);
        return (
          <label className="gs-check" key={name}>
            <input
              type="checkbox"
              checked={tools.includes(name)}
              onChange={(e) => toggle(name, e.target.checked)}
            />
            {name}
          </label>
        );
      })}
      {reader && (
        <div className="gs-reader">
          <h4>Page access</h4>
          {!sites.length && !pages.length && (
            <p role="alert">
              Any public site is allowed. Limit this card below.
            </p>
          )}
          <p>
            Both limits apply when supplied. Removing the last source turns off
            page access.
          </p>
          {scope("allowedPages")}
          {scope("sites")}
        </div>
      )}
      {children}
      {schema.lookups && (
        <div className="gs-reader">
          <h4>Input lookups</h4>
          <p>
            Give the agent a named search over one required record or list. Only
            matching cited fields go to the model. Removing the lookup makes the
            input available directly.
          </p>
          {lookups.map((row, i) => {
            const set = (key: string, value: string) =>
              setLookups(
                lookups.map((l, j) => (i === j ? { ...row, [key]: value } : l)),
                "lookup-" + i + "-" + key,
              );
            return (
              <div key={i} className="gs-lookup">
                <label>
                  Lookup input
                  <select
                    value={String(row.input)}
                    onChange={(e) => set("input", e.target.value)}
                  >
                    {!inputNames.includes(String(row.input)) && (
                      <option value={String(row.input)} disabled>
                        Missing or optional input · {String(row.input)}
                      </option>
                    )}
                    {inputNames.map((name) => (
                      <option
                        key={name}
                        disabled={lookups.some(
                          (l, j) => i !== j && l.input === name,
                        )}
                        value={name}
                      >
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Tool name
                  <input
                    placeholder="find_terms"
                    maxLength={40}
                    value={String(row.name)}
                    onChange={(e) => set("name", e.target.value)}
                  />
                </label>
                <label>
                  Tool description
                  <textarea
                    rows={2}
                    maxLength={300}
                    value={String(row.description)}
                    onChange={(e) => set("description", e.target.value)}
                  />
                </label>
                <button
                  onClick={() =>
                    setLookups(
                      lookups.filter((_, j) => i !== j),
                      "remove-lookup-" + i,
                    )
                  }
                >
                  Remove lookup
                </button>
              </div>
            );
          })}
          {!inputNames.length && (
            <small>
              Add a required record or list under Inputs to enable a lookup.
            </small>
          )}
          <button
            className="gs-quiet"
            disabled={
              !unused || (typeof max === "number" && lookups.length >= max)
            }
            onClick={() =>
              unused &&
              setLookups(
                [...lookups, { input: unused, name: "", description: "" }],
                "add-lookup",
              )
            }
          >
            <Plus size={13} /> Add lookup
          </button>
        </div>
      )}
    </fieldset>
  );
}
