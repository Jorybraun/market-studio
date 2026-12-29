"use client";
import { ArrowRight, Plus, X } from "lucide-react";
import type { z } from "zod";
import { researchSkills } from "../../../lib/agents/research-skills";
import industryNames from "../../../lib/sic.json";
import type {
  GraphDefinition,
  GraphEdge,
  GraphNode,
  Json,
  Port,
} from "../../../lib/workflow/contract";
import type { DataDefinition } from "../../../lib/workflow/data";
import { DataTypes } from "./DataTypes";
import { AgentTools } from "./AgentTools";
import { currentRecord, handoff, suppliedInput } from "./agent-connections";
import type { Selection } from "./GraphCanvas";
import {
  bodyOf,
  connect,
  eventTrigger,
  grantsFor,
  reusable,
  operationOf,
  operationsIn,
  portsOf,
  titleOf,
  typeLabel,
  typeOptions,
  words,
  type Context,
  type Issue,
} from "./model";

type Schema = z.core.JSONSchema.BaseSchema;
type Edit = (next: GraphDefinition, merge?: string) => void;

function TypeSelect({
  value,
  options,
  context,
  onChange,
}: {
  value: string;
  options: string[];
  context: Context;
  onChange: (type: string) => void;
}) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      {!value && (
        <option value="" disabled>
          {options.length ? "Choose data…" : "Create data first"}
        </option>
      )}
      {[...new Set([...options, value].filter(Boolean))].map((t) => (
        <option key={t} value={t}>
          {typeLabel(t, context)}
        </option>
      ))}
    </select>
  );
}

function Field({
  name,
  agentInput,
  schema,
  value,
  context,
  onChange,
}: {
  name: string;
  agentInput?: (name: string) => string | undefined;
  context: Context;
  schema: Schema;
  value: Json | undefined;
  onChange: (value: Json) => void;
}) {
  const label = schema.title ?? words(name);
  const item = schema.items as Schema | undefined;
  if (name === "skills" && item?.enum) {
    const chosen = Array.isArray(value) ? value : [];
    return (
      <fieldset className="gs-rows">
        <legend>Research skills</legend>
        <small>
          Each skill takes one step to load. Access stays limited to the tools
          on this card.
        </small>
        {researchSkills
          .filter((skill) => item.enum?.includes(skill.name))
          .map((skill) => (
            <div key={skill.name}>
              <label className="gs-check">
                <input
                  type="checkbox"
                  checked={chosen.includes(skill.name)}
                  onChange={(e) =>
                    onChange(
                      e.target.checked
                        ? [...chosen, skill.name]
                        : chosen.filter((n) => n !== skill.name),
                    )
                  }
                />
                {skill.name}
              </label>
              <details className="gs-explain">
                <summary>{skill.purpose}</summary>
                <dl>
                  <dt>Tools</dt>
                  <dd>{skill.tools.join(", ")}</dd>
                  <dt>Evidence</dt>
                  <dd>{skill.evidence}</dd>
                  <dt>Stop</dt>
                  <dd>{skill.stop}</dd>
                  <dt>Evaluation</dt>
                  <dd>{skill.evaluation}</dd>
                </dl>
              </details>
            </div>
          ))}
      </fieldset>
    );
  }
  if (item?.enum) {
    const chosen = Array.isArray(value) ? value : [];
    return (
      <fieldset className="gs-rows">
        <legend>{label}</legend>
        {item.enum.map((option) => (
          <label key={String(option)} className="gs-check">
            <input
              type="checkbox"
              checked={chosen.includes(option as Json)}
              onChange={(e) =>
                onChange(
                  e.target.checked
                    ? [...chosen, option as Json]
                    : chosen.filter((c) => c !== option),
                )
              }
            />
            {String(option)}
          </label>
        ))}
      </fieldset>
    );
  }
  if (schema.type === "array" && item) {
    const rows = Array.isArray(value) ? value : [];
    const set = (i: number, next: Json) =>
      onChange(rows.map((r, j) => (j === i ? next : r)));
    const fresh = (): Json =>
      item.type === "object"
        ? Object.fromEntries(
            Object.entries(item.properties ?? {}).map(([k, p]) => [
              k,
              ((p as Schema).default ?? "") as Json,
            ]),
          )
        : "";
    return (
      <fieldset className="gs-rows">
        <legend>{label}</legend>
        {rows.map((r, i) => (
          <div key={i} className="gs-row">
            {item.type === "object" ? (
              Object.entries(item.properties ?? {}).map(([k, p]) => {
                if (agentInput && k === "required") {
                  const row = r as Record<string, Json>;
                  const port = String(row.name || i + 1);
                  const required = row.required !== false;
                  const reason = required && agentInput(port);
                  return (
                    <label
                      key={k}
                      className="gs-check"
                      title={reason || undefined}
                    >
                      <input
                        type="checkbox"
                        aria-label={"Required for " + port}
                        checked={required}
                        disabled={!!reason}
                        onChange={(e) =>
                          set(i, { ...row, required: e.target.checked })
                        }
                      />
                      Required
                    </label>
                  );
                }
                return (
                  <Field
                    key={k}
                    name={k}
                    context={context}
                    schema={p as Schema}
                    value={(r as Record<string, Json>)[k]}
                    onChange={(v) =>
                      set(i, { ...(r as Record<string, Json>), [k]: v })
                    }
                  />
                );
              })
            ) : (
              <input
                aria-label={`${label} ${i + 1}`}
                value={String(r)}
                onChange={(e) => set(i, e.target.value)}
              />
            )}
            {name === "industries" && typeof r === "string" && (
              <small>{industryNames[r as keyof typeof industryNames]}</small>
            )}
            <button
              className="gs-icon"
              aria-label={`Remove ${label.toLowerCase()} ${i + 1}`}
              onClick={() => onChange(rows.filter((_, j) => j !== i))}
            >
              <X size={13} />
            </button>
          </div>
        ))}
        <button
          className="gs-quiet"
          onClick={() => onChange([...rows, fresh()])}
        >
          <Plus size={13} /> Add
        </button>
      </fieldset>
    );
  }
  if (schema.type === "boolean")
    return (
      <label className="gs-check">
        <input
          type="checkbox"
          checked={value === true}
          onChange={(e) => onChange(e.target.checked)}
        />
        {label}
      </label>
    );
  return (
    <label>
      {label}
      {schema.types ? (
        <TypeSelect
          value={String(value ?? "")}
          options={typeOptions(
            schema.types as Parameters<typeof typeOptions>[0],
            context,
          )}
          context={context}
          onChange={onChange}
        />
      ) : schema.models ? (
        <select
          value={String(value ?? "")}
          onChange={(e) => onChange(e.target.value)}
        >
          {[...new Set([...context.models, String(value ?? "")])].map((m) => (
            <option key={m} value={m}>
              {m}
              {context.models.includes(m) ? "" : " (not connected)"}
            </option>
          ))}
        </select>
      ) : schema.enum ? (
        <select
          value={String(value ?? "")}
          onChange={(e) => onChange(e.target.value)}
        >
          {schema.enum.map((x) => (
            <option key={String(x)}>{String(x)}</option>
          ))}
        </select>
      ) : schema.type === "integer" || schema.type === "number" ? (
        <input
          type="number"
          min={schema.minimum}
          max={schema.maximum}
          step={schema.type === "integer" ? 1 : "any"}
          value={String(value ?? "")}
          onChange={(e) =>
            onChange(e.target.value === "" ? "" : Number(e.target.value))
          }
        />
      ) : (schema.maxLength ?? 0) >= 400 ? (
        <textarea
          rows={(schema.maxLength ?? 0) > 4000 ? 14 : 3}
          spellCheck={(schema.maxLength ?? 0) <= 4000}
          value={String(value ?? "")}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <input
          value={String(value ?? "")}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </label>
  );
}

function PortList({
  side,
  definition,
  types,
  context,
  edit,
}: {
  side: "inputs" | "outputs";
  definition: GraphDefinition;
  context: Context;
  types: string[];
  edit: Edit;
}) {
  const ports = Object.entries(definition[side]);
  const save = (
    next: [string, Port][],
    renamed?: { from: string; to: string },
  ) => {
    const node = side === "inputs" ? "input" : "output";
    const end = side === "inputs" ? "from" : "to";
    edit({
      ...definition,
      [side]: Object.fromEntries(next),
      edges: definition.edges.map((e) =>
        renamed && e[end].node === node && e[end].port === renamed.from
          ? { ...e, [end]: { node, port: renamed.to } }
          : e,
      ),
    });
  };
  const free = () => {
    const base = side === "inputs" ? "value" : "result";
    let name = base;
    for (let i = 2; name in definition[side]; i++) name = base + i;
    return name;
  };
  return (
    <fieldset className="gs-rows">
      <legend>{side === "inputs" ? "Inputs" : "Outputs"}</legend>
      {ports.map(([name, port], i) => {
        const set = (next: [string, Port]) =>
          ports.map((p, j) => (j === i ? next : p));
        return (
          <div className="gs-row" key={name}>
            <label>
              Name
              <input
                defaultValue={name}
                pattern="[a-z][a-zA-Z0-9]{0,39}"
                title="One word, starting lowercase"
                onBlur={(e) => {
                  const to = e.target.value.trim();
                  if (to === name) return;
                  if (
                    !e.target.checkValidity() ||
                    !to ||
                    to in definition[side]
                  )
                    e.target.value = name;
                  else save(set([to, port]), { from: name, to });
                }}
              />
            </label>
            <label>
              Type
              <TypeSelect
                value={port.type}
                options={types}
                context={context}
                onChange={(type) => save(set([name, { ...port, type }]))}
              />
            </label>
            <label className="gs-check">
              <input
                type="checkbox"
                checked={port.required}
                onChange={(e) =>
                  save(set([name, { ...port, required: e.target.checked }]))
                }
              />
              Required
            </label>
            <button
              className="gs-icon"
              aria-label={`Remove ${name} from ${side}`}
              onClick={() => save(ports.filter((_, j) => j !== i))}
            >
              <X size={13} />
            </button>
          </div>
        );
      })}
      <button
        className="gs-quiet"
        onClick={() =>
          save([...ports, [free(), { type: "company-list", required: true }]])
        }
      >
        <Plus size={13} /> Add {side === "inputs" ? "input" : "output"}
      </button>
    </fieldset>
  );
}

function Connections({
  id,
  definition,
  context,
  edit,
  supply,
}: {
  supply?: boolean;
  id: string;
  definition: GraphDefinition;
  context: Context;
  edit: Edit;
}) {
  const { inputs } = portsOf(id, definition, context.ports);
  const others = ["input", ...definition.nodes.map((n) => n.id)].filter(
    (n) => n !== id,
  );
  if (!Object.keys(inputs).length) return null;
  return (
    <section>
      <h4>Takes from</h4>
      {Object.entries(inputs).map(([name, port]) => {
        const to = { node: id, port: name };
        const source = supply
          ? suppliedInput(definition, to, port.type)
          : undefined;
        const connected = definition.edges.filter(
          (e) => e.to.node === id && e.to.port === name,
        );
        const choices = others.flatMap((n) =>
          Object.keys(portsOf(n, definition, context.ports).outputs).flatMap(
            (p) => {
              const made = connect(
                definition,
                { node: n, port: p },
                to,
                context.ports,
              );
              return "edge" in made
                ? [
                    {
                      edge: made.edge,
                      text: `${titleOf(n, definition)}, ${words(p)}`,
                    },
                  ]
                : [];
            },
          ),
        );
        return (
          <div className="gs-takes" key={name}>
            <small>
              {words(name)} · {typeLabel(port.type, context)}
              {(source ?? port).required ? "" : " · optional"}
            </small>
            {source &&
              !connected.length &&
              !Object.hasOwn(definition.inputs, name) && (
                <button
                  onClick={() => {
                    const next = {
                      ...definition,
                      inputs: { ...definition.inputs, [name]: source },
                    };
                    const made = connect(
                      next,
                      { node: "input", port: name },
                      to,
                      context.ports,
                    );
                    if ("edge" in made)
                      edit({ ...next, edges: [...next.edges, made.edge] });
                  }}
                >
                  <Plus size={13} /> Supply {words(name)} at run time
                </button>
              )}
            {connected.map((e) => (
              <div key={e.id} className="gs-line">
                <span>
                  {titleOf(e.from.node, definition)}, {words(e.from.port)}
                </span>
                <button
                  className="gs-icon"
                  aria-label={`Disconnect ${titleOf(e.from.node, definition)} from ${name}`}
                  onClick={() =>
                    edit({
                      ...definition,
                      edges: definition.edges.filter((x) => x.id !== e.id),
                    })
                  }
                >
                  <X size={13} />
                </button>
              </div>
            ))}
            {choices.length > 0 && (
              <select
                aria-label={`Connect ${name}`}
                value=""
                onChange={(e) => {
                  const edge = choices[Number(e.target.value)].edge;
                  edit({ ...definition, edges: [...definition.edges, edge] });
                }}
              >
                <option value="" disabled>
                  Connect from…
                </option>
                {choices.map((c, i) => (
                  <option key={c.text} value={i}>
                    {c.text}
                  </option>
                ))}
              </select>
            )}
          </div>
        );
      })}
    </section>
  );
}

function graphOutputName(definition: GraphDefinition, preferred: string) {
  let name = preferred;
  for (let i = 2; name in definition.outputs; i++) name = preferred + i;
  return name;
}

function Sends({
  id,
  definition,
  context,
  edit,
  onHandoff,
  onSelect,
}: {
  onHandoff?: (from: GraphEdge["from"]) => void;
  onSelect: (selection: Selection) => void;
  id: string;
  definition: GraphDefinition;
  context: Context;
  edit: Edit;
}) {
  const { outputs } = portsOf(id, definition, context.ports);
  const others = [
    ...definition.nodes.map((n) => n.id),
    ...(Object.keys(definition.outputs).length ? ["output"] : []),
  ].filter((n) => n !== id);
  if (!Object.keys(outputs).length) return null;
  const sendAsOutput = (name: string, type: string) => {
    const taken = definition.edges.some(
      (e) => e.to.node === "output" && e.to.port === name,
    );
    const reuse =
      definition.outputs[name]?.type === type && !taken ? name : undefined;
    const port = reuse ?? graphOutputName(definition, name);
    // A card emits on one route, so extra routes cannot all be required.
    const required = Object.keys(outputs).length === 1;
    const returned = new Set(
      definition.edges
        .filter((e) => e.from.node === id && e.to.node === "output")
        .map((e) => e.to.port),
    );
    const outputsNext = {
      ...definition.outputs,
      [port]: { type, required },
    };
    if (!required)
      for (const existing of returned)
        if (outputsNext[existing])
          outputsNext[existing] = {
            ...outputsNext[existing],
            required: false,
          };
    const next = { ...definition, outputs: outputsNext };
    const made = connect(
      next,
      { node: id, port: name },
      { node: "output", port },
      context.ports,
    );
    if ("error" in made) return;
    edit({ ...next, edges: [...next.edges, made.edge] });
  };
  return (
    <section>
      <h4>Sends to</h4>
      {Object.entries(outputs).map(([name, port]) => {
        const from = { node: id, port: name };
        const linked = definition.edges.filter(
          (e) => e.from.node === id && e.from.port === name,
        );
        const alreadyReturned = linked.some((e) => e.to.node === "output");
        const choices = others.flatMap((n) =>
          Object.keys(portsOf(n, definition, context.ports).inputs).flatMap(
            (p) => {
              const made = connect(
                definition,
                from,
                { node: n, port: p },
                context.ports,
              );
              return "edge" in made
                ? [
                    {
                      edge: made.edge,
                      text: `${titleOf(n, definition)}, ${words(p)}`,
                    },
                  ]
                : [];
            },
          ),
        );
        return (
          <div className="gs-takes" key={name}>
            <small>
              {words(name)} · {typeLabel(port.type, context)}
            </small>
            {linked.map((e) => (
              <div key={e.id} className="gs-line">
                {handoff(definition, e) ? (
                  <button
                    className="gs-quiet"
                    onClick={() => onSelect({ type: "edge", id: e.id })}
                  >
                    Edit handoff to {titleOf(e.to.node, definition)}
                  </button>
                ) : (
                  <span>
                    {titleOf(e.to.node, definition)}, {words(e.to.port)}
                  </span>
                )}
                <button
                  className="gs-icon"
                  aria-label={`Disconnect ${name} from ${titleOf(e.to.node, definition)}`}
                  onClick={() =>
                    edit({
                      ...definition,
                      edges: definition.edges.filter((x) => x.id !== e.id),
                    })
                  }
                >
                  <X size={13} />
                </button>
              </div>
            ))}
            {choices.length > 0 && (
              <select
                aria-label={`Connect ${name} to`}
                value=""
                onChange={(e) => {
                  const edge = choices[Number(e.target.value)].edge;
                  edit({ ...definition, edges: [...definition.edges, edge] });
                }}
              >
                <option value="" disabled>
                  Connect to…
                </option>
                {choices.map((c, i) => (
                  <option key={c.text} value={i}>
                    {c.text}
                  </option>
                ))}
              </select>
            )}
            {onHandoff &&
              currentRecord(definition, from, "outputs", port.type) && (
                <button onClick={() => onHandoff(from)}>
                  <ArrowRight size={14} />{" "}
                  {linked.length ? "Also send" : "Hand off"} {words(name)} to a
                  new agent
                </button>
              )}
            {!alreadyReturned && (
              <button
                className="gs-quiet"
                onClick={() => sendAsOutput(name, port.type)}
              >
                Add {words(name)} as graph output
              </button>
            )}
          </div>
        );
      })}
    </section>
  );
}

export function Config({
  definition,
  context,
  selected,
  issues,
  locked,
  latest,
  edit,
  onOpen,
  onSelect,
  onHandoff,
  onExtractFunction,
  onSaveData,
}: {
  definition: GraphDefinition;
  context: Context;
  selected: Selection;
  issues: Issue[];
  locked: string | null;
  latest: (graph: string) => number;
  edit: Edit;
  onOpen: (node: string) => void;
  onSelect: (selection: Selection) => void;
  onHandoff?: (from: GraphEdge["from"]) => void;
  onExtractFunction: (node: GraphNode & { kind: "operation" }) => Promise<void>;
  onSaveData: (
    definition: DataDefinition,
    baseRevision: number,
  ) => Promise<boolean>;
}) {
  const node =
    selected?.type === "node"
      ? definition.nodes.find((n) => n.id === selected.id)
      : undefined;
  const edge =
    selected?.type === "edge"
      ? definition.edges.find((e) => e.id === selected.id)
      : undefined;
  const transfer = edge && handoff(definition, edge);
  const replace = (next: GraphNode, field: string) =>
    edit(
      {
        ...definition,
        nodes: definition.nodes.map((n) => (n.id === next.id ? next : n)),
      },
      `${next.id}:${field}`,
    );
  const remove = (e: GraphEdge) => {
    edit({
      ...definition,
      edges: definition.edges.filter((x) => x.id !== e.id),
    });
    onSelect(null);
  };
  const touches = new Set(
    definition.edges
      .filter((e) => e.from.node === node?.id || e.to.node === node?.id)
      .map((e) => e.id),
  );
  const shown = issues.filter((i) =>
    node
      ? i.node === node.id || (i.edge && touches.has(i.edge))
      : edge
        ? i.edge === edge.id
        : true,
  );
  const operation = operationOf(node, context);
  const agentTools = operation?.id === "agent" && operation.revision >= 3;
  const properties = operation?.config.properties ?? {};
  function requiredReason(port: string) {
    if (node?.kind !== "operation") return;
    const { inputs, lookups } = node.config;
    if (
      Array.isArray(lookups) &&
      lookups.some(
        (l) =>
          l && typeof l === "object" && !Array.isArray(l) && l.input === port,
      )
    )
      return "Lookup inputs must be required.";
    const wired = definition.edges.filter(({ to }) => to.node === node.id);
    if (!wired.some(({ from }) => from.node !== "input")) return;
    const other =
      Array.isArray(inputs) &&
      inputs.some(
        (p) =>
          p &&
          typeof p === "object" &&
          !Array.isArray(p) &&
          p.name !== port &&
          p.required !== false &&
          wired.some(({ to }) => to.port === p.name),
      );
    if (!other) return "Keep one connected primary input required.";
  }
  const field = (name: string) => {
    const schema = properties[name] as Schema;
    if (node?.kind !== "operation" || !schema) return null;
    return (
      <Field
        key={name}
        name={name}
        context={context}
        schema={schema}
        agentInput={
          agentTools && name === "inputs" ? requiredReason : undefined
        }
        value={node.config[name] ?? (schema.default as Json | undefined)}
        onChange={(value) =>
          replace({ ...node, config: { ...node.config, [name]: value } }, name)
        }
      />
    );
  };
  const connections = (node || selected?.id === "output") && selected && (
    <Connections
      id={selected.id}
      definition={definition}
      context={context}
      edit={edit}
      supply={agentTools && !definition.nodes.some(eventTrigger)}
    />
  );
  const sends = selected?.type === "node" && selected.id !== "output" && (
    <Sends
      id={selected.id}
      definition={definition}
      context={context}
      edit={edit}
      onHandoff={onHandoff}
      onSelect={onSelect}
    />
  );
  const grants = [...grantsFor(node, context)];
  const body = bodyOf(node, context);
  const inside = node ? operationsIn(node, context) : [];
  const list = (values: string[]) => [...new Set(values)].join(", ") || "none";
  const resolved = node ? portsOf(node.id, definition, context.ports) : null;
  const names = (ports: Record<string, { type: string }>) =>
    Object.entries(ports)
      .map(
        ([name, port]) => `${words(name)} (${typeLabel(port.type, context)})`,
      )
      .join(", ") || "Nothing";
  const types = [
    ...new Set([
      "campaign-request",
      ...typeOptions("inputs", context),
      ...Object.values(context.ports).flatMap((p) =>
        [...Object.values(p.inputs), ...Object.values(p.outputs)].map(
          (x) => x.type,
        ),
      ),
      ...Object.values({ ...definition.inputs, ...definition.outputs }).map(
        (x) => x.type,
      ),
    ]),
  ].sort();

  return (
    <div className="gs-config">
      {locked && <p className="gs-note">{locked}</p>}
      {shown.length > 0 && (
        <ul className="gs-issues" aria-label="Needs setup">
          {shown.map((i) => (
            <li key={i.message}>
              <button
                className="gs-quiet"
                onClick={() =>
                  onSelect(
                    i.node
                      ? { type: "node", id: i.node }
                      : i.edge
                        ? { type: "edge", id: i.edge }
                        : null,
                  )
                }
              >
                {i.message}
              </button>
            </li>
          ))}
        </ul>
      )}
      <fieldset className="gs-form" disabled={!!locked}>
        <DataTypes
          data={context.data}
          save={onSaveData}
          compact={agentTools || !!transfer}
        />
        {node && (
          <>
            <label>
              Title
              <input
                value={node.title}
                onChange={(e) =>
                  replace({ ...node, title: e.target.value }, "title")
                }
              />
            </label>
            {node.kind === "operation" && operation && resolved && (
              <>
                {agentTools && (
                  <>
                    {field("goal")}
                    <AgentTools
                      operation={operation}
                      config={node.config}
                      update={(config, field) =>
                        replace({ ...node, config }, field)
                      }
                    >
                      <div className="gs-reader">
                        <h4>Connect records</h4>
                        <p>
                          Add an input and choose its type.{" "}
                          {definition.nodes.some(eventTrigger)
                            ? "Connect the event or a matching output."
                            : "Supply it when you run, or connect a matching output."}
                        </p>
                        {definition.edges.some(
                          (e) =>
                            e.to.node === node.id && e.from.node !== "input",
                        ) && (
                          <p>
                            Keep one primary input required. If it’s missing,
                            this agent skips. Uncheck Required for optional
                            corroboration. A missing source is unknown and
                            counts neither for nor against a claim.
                          </p>
                        )}
                        {field("inputs")}
                        {connections}
                      </div>
                    </AgentTools>
                    <section
                      className="gs-explain"
                      aria-label="Agent outputs and routes"
                    >
                      <h4>Handoffs</h4>
                      <p className="gs-note">
                        Add one output per possible answer. Send each to another
                        step or return it from the graph. Route unanswered
                        separately.
                      </p>
                      {field("outputs")}
                      {sends}
                    </section>
                  </>
                )}
                <section
                  className="gs-explain"
                  aria-label="How this step works"
                >
                  <h4>How this step works</h4>
                  <dl>
                    <dt>Uses</dt>
                    <dd>{names(resolved.inputs)}</dd>
                    <dt>Does</dt>
                    <dd>{operation.description}</dd>
                    <dt>Returns</dt>
                    <dd>{names(resolved.outputs)}</dd>
                    <dt>Runs as</dt>
                    <dd>
                      {eventTrigger(node)
                        ? "Event trigger"
                        : operation.effect === "model"
                          ? "AI agent"
                          : operation.effect === "read"
                            ? "Built-in source connector"
                            : operation.effect === "write"
                              ? "External action"
                              : "Built-in code"}
                    </dd>
                  </dl>
                </section>
                <section className="gs-explain" aria-label="Technical contract">
                  <h4>Technical contract</h4>
                  <dl>
                    <dt>Operation</dt>
                    <dd>
                      {operation.id}@{operation.revision}
                    </dd>
                    <dt>Effect</dt>
                    <dd>{operation.effect}</dd>
                    <dt>Access</dt>
                    <dd>{list(grants)}</dd>
                  </dl>
                </section>
                <h4>Settings</h4>
                {Object.keys(properties)
                  .filter(
                    (name) =>
                      !agentTools ||
                      ![
                        "tools",
                        "sites",
                        "allowedPages",
                        "lookups",
                        "goal",
                        "inputs",
                        "outputs",
                      ].includes(name),
                  )
                  .map(field)}
              </>
            )}
            {node.kind !== "operation" && (
              <section className="gs-explain">
                <h4>How this step works</h4>
                <dl>
                  <dt>Uses</dt>
                  <dd>{resolved ? names(resolved.inputs) : "Unknown"}</dd>
                  <dt>Does</dt>
                  <dd>
                    Runs every step inside {body?.name ?? node.body.graph} r
                    {node.body.revision}.
                  </dd>
                  <dt>Returns</dt>
                  <dd>{resolved ? names(resolved.outputs) : "Unknown"}</dd>
                </dl>
              </section>
            )}
            {node.kind !== "operation" && (
              <section className="gs-explain" aria-label="Technical contract">
                <h4>Technical contract</h4>
                <dl>
                  <dt>Kind</dt>
                  <dd>{node.kind}</dd>
                  <dt>Graph</dt>
                  <dd>
                    {node.body.graph}@{node.body.revision}
                  </dd>
                  <dt>Operations</dt>
                  <dd>{list(inside.map((o) => o.id + "@" + o.revision))}</dd>
                  <dt>Effects</dt>
                  <dd>{list(inside.map((o) => o.effect))}</dd>
                  <dt>Access</dt>
                  <dd>{list(inside.flatMap((o) => o.grants))}</dd>
                </dl>
                <h4>Runs</h4>
                <div className="gs-line">
                  <span>
                    {body?.name ?? node.body.graph} r{node.body.revision}
                  </span>
                  {latest(node.body.graph) > node.body.revision && (
                    <button
                      onClick={() =>
                        replace(
                          {
                            ...node,
                            body: {
                              ...node.body,
                              revision: latest(node.body.graph),
                            },
                          },
                          "revision",
                        )
                      }
                    >
                      Use r{latest(node.body.graph)}
                    </button>
                  )}
                </div>
              </section>
            )}
            {node.kind === "loop" && (
              <>
                <label>
                  Most passes
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={node.maxIterations}
                    onChange={(e) =>
                      replace(
                        { ...node, maxIterations: Number(e.target.value) },
                        "passes",
                      )
                    }
                  />
                </label>
                <p className="gs-note">
                  Repeats when the graph returns continue. Leaves by complete,
                  or by exhausted at the limit.
                </p>
              </>
            )}
            {node.kind === "foreach" && (
              <>
                <label>
                  Most items
                  <input
                    type="number"
                    min={1}
                    max={10000}
                    value={node.maxItems}
                    onChange={(e) =>
                      replace(
                        { ...node, maxItems: Number(e.target.value) },
                        "items",
                      )
                    }
                  />
                </label>
                <label>
                  At the same time
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={node.concurrency}
                    onChange={(e) =>
                      replace(
                        { ...node, concurrency: Number(e.target.value) },
                        "concurrency",
                      )
                    }
                  />
                </label>
                <label>
                  If one fails
                  <select
                    value={node.onItemFailure}
                    onChange={(e) =>
                      replace(
                        {
                          ...node,
                          onItemFailure:
                            e.target.value === "stop" ? "stop" : "collect",
                        },
                        "failure",
                      )
                    }
                  >
                    <option value="collect">Keep going and record it</option>
                    <option value="stop">Fail this step</option>
                  </select>
                </label>
              </>
            )}
            <label>
              Brief
              <textarea
                rows={2}
                value={node.brief}
                onChange={(e) =>
                  replace({ ...node, brief: e.target.value }, "brief")
                }
              />
            </label>
          </>
        )}
        {edge && (
          <section>
            <h4>Connection</h4>
            <p>
              {titleOf(edge.from.node, definition)}, {words(edge.from.port)}{" "}
              <ArrowRight size={12} aria-label="to" />{" "}
              {titleOf(edge.to.node, definition)}, {words(edge.to.port)}
            </p>
            {transfer && !transfer.shared ? (
              <>
                <label>
                  Handoff type
                  <TypeSelect
                    value={transfer.from === transfer.to ? transfer.from : ""}
                    options={typeOptions("outputs", context)}
                    context={context}
                    onChange={(type) => edit(transfer.change(type))}
                  />
                </label>
                <p className="gs-note">
                  {transfer.from !== transfer.to && "The types differ. "}
                  Changes the sending output and the receiving input together.
                </p>
              </>
            ) : (
              <p className="gs-note">
                {typeLabel(
                  portsOf(edge.from.node, definition, context.ports).outputs[
                    edge.from.port
                  ]?.type ?? "Unknown",
                  context,
                )}
                {transfer?.shared &&
                  " · Other connections use this port. Edit each card to change its type."}
              </p>
            )}
            <button onClick={() => remove(edge)}>Remove connection</button>
          </section>
        )}
        {!node && !edge && (
          <>
            <label>
              Graph name
              <input
                value={definition.name}
                onChange={(e) =>
                  edit({ ...definition, name: e.target.value }, "graph:name")
                }
              />
            </label>
            <PortList
              side="inputs"
              context={context}
              definition={definition}
              types={types}
              edit={edit}
            />
            <PortList
              side="outputs"
              context={context}
              definition={definition}
              types={types}
              edit={edit}
            />
          </>
        )}
        {!agentTools && connections}
        {!agentTools && sends}
        {operation && grants.length > 0 && (
          <p className="gs-note">Needs access: {grants.join(", ")}</p>
        )}
        {node?.kind === "operation" && reusable(node) && (
          <button onClick={() => void onExtractFunction(node)}>
            Save as reusable {reusable(node)}
          </button>
        )}
        {node && (
          <button
            onClick={() => {
              edit({
                ...definition,
                nodes: definition.nodes.filter((n) => n.id !== node.id),
                edges: definition.edges.filter(
                  (e) => e.from.node !== node.id && e.to.node !== node.id,
                ),
              });
              onSelect(null);
            }}
          >
            Remove step
          </button>
        )}
      </fieldset>
      {node && node.kind !== "operation" && (
        <button onClick={() => onOpen(node.id)}>
          Open graph <ArrowRight size={13} aria-hidden />
        </button>
      )}
    </div>
  );
}
