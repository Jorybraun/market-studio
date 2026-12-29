"use client";
import { Plus, X } from "lucide-react";
import { Fragment, useState } from "react";
import type {
  GraphDefinition,
  GraphNode,
} from "../../../lib/workflow/contract";
import {
  contains,
  reusable,
  type CatalogEntry,
  type SavedGraph,
  type Workspace,
} from "./model";

export type Container = Exclude<GraphNode["kind"], "operation">;

// The same rules the server applies to a loop or foreach body.
export function fits({ inputs, outputs }: GraphDefinition): Container[] {
  const { continue: next, complete, result } = outputs;
  const routes = Object.keys(outputs).length;
  const loop =
    inputs.state &&
    next?.type === inputs.state.type &&
    !next.required &&
    complete?.required === false &&
    routes === 2;
  const foreach = inputs.item && !inputs.items && result && routes === 1;
  return [
    "subgraph",
    ...(loop ? (["loop"] as const) : []),
    ...(foreach ? (["foreach"] as const) : []),
  ];
}
const uses: Record<Container, string> = {
  subgraph: "Run once",
  loop: "Repeat",
  foreach: "For each",
};

// Only new agents use the preferred installed revision. Saved cards keep theirs.
export const authoringAgent = (catalog: CatalogEntry[]) =>
  catalog.find((o) => o.id === "agent" && o.revision === 4) ??
  catalog.find((o) => o.id === "agent" && o.revision === 3);

export function AddStep({
  workspace,
  graph,
  addOperation,
  addGraph,
  createGraph,
}: {
  workspace: Workspace;
  graph: string;
  addOperation: (entry: CatalogEntry) => void;
  addGraph: (saved: SavedGraph, kind: Container) => void;
  createGraph: (kind: Container) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const authoringRevision = authoringAgent(workspace.catalog)?.revision;
  const matches = (text: string) =>
    text.toLowerCase().includes(search.trim().toLowerCase());
  const pick = (run: () => void) => {
    run();
    setOpen(false);
    setSearch("");
  };
  const graphs = workspace.graphs.filter(
    ({ definition: d, revision, historyOnly, retired }) =>
      revision > 0 &&
      !historyOnly &&
      !retired &&
      d.id !== graph &&
      !contains(d, graph, workspace.revisions) &&
      matches(d.name),
  );
  const own = (kind: "function" | "agent") =>
    graphs.filter(({ definition: d }) => {
      return d.nodes.length === 1 && reusable(d.nodes[0]) === kind;
    });
  const saved = { function: own("function"), agent: own("agent") };
  const flows = graphs.filter(
    (g) => !saved.function.includes(g) && !saved.agent.includes(g),
  );
  const renderGraph = (g: SavedGraph) => (
    <div key={g.definition.id} className="gs-reuse">
      <b>{g.definition.name}</b>
      {fits(g.definition).map((kind) => (
        <button
          key={kind}
          aria-label={`${uses[kind]}: ${g.definition.name}`}
          onClick={() => pick(() => addGraph(g, kind))}
        >
          {uses[kind]}
        </button>
      ))}
    </div>
  );
  if (!open)
    return (
      <button className="gs-add" onClick={() => setOpen(true)}>
        <Plus size={14} /> Add step
      </button>
    );
  return (
    <section
      className="gs-menu"
      aria-label="Add a step"
      onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
    >
      <div className="gs-line">
        <input
          autoFocus
          aria-label="Search steps"
          placeholder="Search steps"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <button
          className="gs-icon"
          aria-label="Close steps"
          onClick={() => setOpen(false)}
        >
          <X size={14} />
        </button>
      </div>
      {!search && (
        <>
          <h4>New graph inside this one</h4>
          <div className="gs-new">
            <button onClick={() => pick(() => createGraph("subgraph"))}>
              Subflow
            </button>
            <button onClick={() => pick(() => createGraph("loop"))}>
              Loop
            </button>
            <button onClick={() => pick(() => createGraph("foreach"))}>
              For each
            </button>
          </div>
        </>
      )}
      <h4>Steps</h4>
      {workspace.catalog
        .filter((o) => o.id !== "agent" || o.revision === authoringRevision)
        .filter(
          (o) =>
            ![
              "company-specialist",
              "design-enrichment-test",
              "challenge-enrichment-test",
            ].includes(o.id) || o.revision === 2,
        )
        .filter((o) => matches(o.title + " " + o.description))
        .map((o) => (
          <button
            key={o.id + o.revision}
            className="gs-quiet"
            onClick={() => pick(() => addOperation(o))}
          >
            <b>{o.title}</b>
            <small>{o.description}</small>
          </button>
        ))}
      {(["function", "agent"] as const).map((type) => (
        <Fragment key={type}>
          {saved[type].length > 0 && <h4>Your {type}s</h4>}
          {saved[type].map((g) => (
            <div key={g.definition.id} className="gs-reuse">
              <b>{g.definition.name}</b>
              <button
                aria-label={`Add ${type}: ${g.definition.name}`}
                onClick={() => pick(() => addGraph(g, "subgraph"))}
              >
                Add {type}
              </button>
              {fits(g.definition)
                .filter((kind) => kind !== "subgraph")
                .map((kind) => (
                  <button
                    key={kind}
                    aria-label={`${uses[kind]}: ${g.definition.name}`}
                    onClick={() => pick(() => addGraph(g, kind))}
                  >
                    {uses[kind]}
                  </button>
                ))}
            </div>
          ))}
        </Fragment>
      ))}
      {flows.length > 0 && <h4>Your graphs</h4>}
      {flows.map(renderGraph)}
    </section>
  );
}
