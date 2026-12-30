import {
  agentGraphProblems,
  agentHandoffProblems,
  connectedAgents,
  teamAgent,
} from "./agent-routes";
import type {
  GraphDefinition,
  OperationCatalog,
} from "../../workflow/contract";
import type { DataDefinition, SavedData } from "../../workflow/data";
import { findGraph, graphKey, type Library } from "../../workflow/graph";
import { applyPatch } from "./patch";
import { bindRecordPorts } from "./record-ports";
import type { GraphProposal } from "./proposal";
import { digest } from "../../workflow/json";
import { modelProblems } from "../../workflow/model-authority";

// Review is a narrow edit of a recorded card. New tools, authority,
// executable code or structural changes require a separate authoring turn.
function reviewEdit(request: BuildRequest, proposal: GraphProposal) {
  const [edit] = proposal.changes;
  if (
    proposal.changes.length !== 1 ||
    proposal.subgraphs.length ||
    proposal.data.length ||
    edit.type !== "replaceNode"
  )
    return false;
  const next = edit.node;
  const before = request.current.definition.nodes.find((n) => n.id === next.id);
  if (
    !before ||
    (request.selected && request.selected !== next.id) ||
    !request.runInspection?.routes.some((r) => r.path[0] === next.id)
  )
    return false;
  const protectedSettings = (node: typeof next) => {
    const copy = structuredClone(node);
    copy.title = copy.brief = "";
    if (copy.kind === "operation" && copy.operation === "agent")
      for (const field of ["goal", "prompt", "assumptions", "stopConditions"])
        delete copy.config[field];
    return digest(copy);
  };
  return (
    protectedSettings(before) === protectedSettings(next) &&
    digest(before) !== digest(next)
  );
}

export type SavedGraph = {
  revision: number;
  definition: GraphDefinition;
  retired?: boolean;
};

export type BuildRequest = {
  runInspection?: import("../../workflow/run-inspection").RunInspection;
  goal: string;
  sourceAccess?: import("./source-review").SourceAccess;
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
  candidate: GraphProposal,
) {
  let proposal = candidate;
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
  let preview: GraphDefinition;
  try {
    if (request.runInspection) {
      preview = applyPatch(request.current.definition, proposal.changes);
    } else {
      const bound = bindRecordPorts(
        request.current.definition,
        candidate,
        request.data,
      );
      if (bound.problems.length)
        return { problems: [...problems, ...bound.problems] };
      proposal = bound.proposal;
      preview = bound.preview;
    }
  } catch (error) {
    problems.push(error instanceof Error ? error.message : "Invalid change");
    return { problems };
  }
  if (request.runInspection && !reviewEdit(request, proposal)) {
    problems.push(
      "Review one observed card. If selected, only that card is editable. Change its description or agent instructions only.",
    );
    return { problems };
  }
  const library = [
    ...request.library,
    ...proposal.subgraphs.map((definition) => ({ revision: 1, definition })),
  ];
  const graphs = draftGraphs(preview, library, proposal.subgraphs);
  for (const [key, graph] of graphs) {
    if (graph === preview) continue;
    for (const problem of [
      ...modelProblems(graph, request.catalog),
      ...request.validate(graph, library, proposal.data),
      ...agentHandoffProblems(graph),
    ])
      problems.push(key + ": " + problem);
  }
  problems.push(
    ...modelProblems(preview, request.catalog),
    ...request.validate(preview, library, proposal.data),
  );
  const blank =
    !request.current.definition.nodes.length &&
    !Object.keys(request.current.definition.inputs).length &&
    !Object.keys(request.current.definition.outputs).length;
  const team =
    blank &&
    (request.composingAgents ||
      (preview.nodes.length > 1 && preview.nodes.every(teamAgent)) ||
      (request.previous &&
        connectedAgents(
          applyPatch(request.current.definition, request.previous.changes),
        )));
  problems.push(
    ...(team ? agentGraphProblems(preview) : agentHandoffProblems(preview)),
  );
  return {
    problems: [...new Set(problems)],
    preview,
    graphs,
    library,
    proposal,
  };
}
