import type {
  GraphDefinition,
  OperationCatalog,
} from "../../workflow/contract";
import type { DataDefinition, SavedData } from "../../workflow/data";
import { applyPatch } from "./patch";
import type { GraphProposal } from "./proposal";

export type SavedGraph = { revision: number; definition: GraphDefinition };

export type BuildRequest = {
  goal: string;
  current: SavedGraph;
  // The step the operator has selected on the canvas.
  selected?: string;
  // Saved graphs that may be pinned as a subgraph or loop body.
  library: readonly SavedGraph[];
  catalog: OperationCatalog;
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
    }
  | { status: "rejected"; problems: readonly string[] };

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
  for (const graph of proposal.subgraphs)
    for (const problem of request.validate(graph, library, proposal.data))
      problems.push(graph.id + ": " + problem);
  let preview: GraphDefinition;
  try {
    preview = applyPatch(request.current.definition, proposal.changes);
  } catch (error) {
    problems.push(error instanceof Error ? error.message : "Invalid change");
    return { problems };
  }
  problems.push(...request.validate(preview, library, proposal.data));
  return { problems, preview };
}
