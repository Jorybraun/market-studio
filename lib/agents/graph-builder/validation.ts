import {
  agentGraphProblems,
  agentHandoffProblems,
  connectedAgents,
} from "./agent-graph";
import type {
  GraphDefinition,
  OperationCatalog,
} from "../../workflow/contract";
import type { DataDefinition, SavedData } from "../../workflow/data";
import { findGraph, graphKey, type Library } from "../../workflow/graph";
import { applyPatch } from "./patch";
import type { GraphProposal } from "./proposal";

export type SavedGraph = { revision: number; definition: GraphDefinition };

export type BuildRequest = {
  goal: string;
  composingAgents?: boolean;
  previous?: GraphProposal;
  current: SavedGraph;
  // The step the operator has selected on the canvas.
  selected?: string;
  // Saved graphs that may be pinned as a subgraph or loop body.
  library: readonly SavedGraph[];
  catalog: OperationCatalog;
  models?: ReturnType<typeof import("./market-catalogue").planningModels>;
  data: readonly SavedData[];
  // The runtime's compiler check. Returns one message per problem.
  validate: (
    graph: GraphDefinition,
    library: readonly SavedGraph[],
    // Data types in the proposal that are not saved yet.
    data: readonly DataDefinition[],
  ) => readonly string[];
  signal: AbortSignal;
};

export type BuildResult =
  | {
      status: "proposed";
      baseRevision: number;
      proposal: GraphProposal;
      preview: GraphDefinition;
      marketReview?: import("./market-review").MarketReview;
    }
  | { status: "rejected"; problems: readonly string[] };

// Follow exact body revisions, including already-saved grandchildren. A saved
// graph can still be unfinished. Check each pin once, just as start() does.
export function draftGraphs(
  root: GraphDefinition,
  library: Library,
  proposed: readonly GraphDefinition[] = [],
) {
  const graphs = new Map([[root.id, root]]);
  for (const body of proposed)
    graphs.set(graphKey({ graph: body.id, revision: 1 }), body);
  for (const graph of graphs.values())
    for (const node of graph.nodes) {
      if (node.kind === "operation") continue;
      const key = graphKey(node.body);
      if (graphs.has(key)) continue;
      const body = findGraph(library, node.body);
      if (body) graphs.set(key, body);
    }
  return graphs;
}

export function validateProposal(
  request: BuildRequest,
  proposal: GraphProposal,
) {
  const problems: string[] = [];
  const known = new Set(request.library.map((g) => g.definition.id));
  known.add(request.current.definition.id);
  for (const graph of proposal.subgraphs) {
    if (known.has(graph.id))
      problems.push("Graph ID already in use: " + graph.id);
    known.add(graph.id);
  }
  const saved = new Set(request.data.map((d) => d.definition.id));
  for (const { id } of proposal.data) {
    if (saved.has(id)) problems.push("Data ID already in use: " + id);
    saved.add(id);
  }
  const library = [
    ...request.library,
    ...proposal.subgraphs.map((definition) => ({ revision: 1, definition })),
  ];
  let preview: GraphDefinition;
  try {
    preview = applyPatch(request.current.definition, proposal.changes);
  } catch (error) {
    problems.push(error instanceof Error ? error.message : "Invalid change");
    return { problems };
  }
  const graphs = draftGraphs(preview, library, proposal.subgraphs);
  for (const [key, graph] of graphs) {
    if (graph === preview) continue;
    for (const problem of [
      ...request.validate(graph, library, proposal.data),
      ...agentHandoffProblems(graph),
    ])
      problems.push(key + ": " + problem);
  }
  problems.push(...request.validate(preview, library, proposal.data));
  const blank =
    !request.current.definition.nodes.length &&
    !Object.keys(request.current.definition.inputs).length &&
    !Object.keys(request.current.definition.outputs).length;
  const team =
    blank &&
    (request.composingAgents ||
      (preview.nodes.length > 1 &&
        preview.nodes.every(
          (n) =>
            n.kind === "operation" &&
            n.operation === "agent" &&
            (n.revision === 3 || n.revision === 4),
        )) ||
      (request.previous &&
        connectedAgents(
          applyPatch(request.current.definition, request.previous.changes),
        )));
  problems.push(
    ...(team ? agentGraphProblems(preview) : agentHandoffProblems(preview)),
  );
  return { problems: [...new Set(problems)], preview, graphs, library };
}
