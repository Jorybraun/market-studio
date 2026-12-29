import { z } from "zod";
import { authorable, modelProblems } from "./model-authority";
import { agentHandoffProblems, agentInputProblems } from "./agent-handoffs";
import {
  listeners,
  operationKey,
  type GraphDefinition,
  type GraphNode,
  type OperationCatalog,
  type Port,
} from "./contract";

export type GraphRef = { graph: string; revision: number };
export type Library = readonly {
  revision: number;
  definition: GraphDefinition;
}[];
export type NodePorts = {
  inputs: Record<string, Port>;
  outputs: Record<string, Port>;
};

export const graphKey = ({ graph, revision }: GraphRef) =>
  graph + "@" + revision;

export const findGraph = (library: Library, ref: GraphRef) =>
  library.find(
    ({ revision, definition }) =>
      definition.id === ref.graph && revision === ref.revision,
  )?.definition;

const reason = (error: unknown) =>
  error instanceof z.ZodError
    ? z.prettifyError(error)
    : error instanceof Error
      ? error.message
      : "Unknown error";

/** Resolves a node's ports. Throws when its pinned operation or body is unusable. */
export function nodePorts(
  node: GraphNode,
  library: Library,
  catalog: OperationCatalog,
): NodePorts {
  if (node.kind === "operation") {
    const key = operationKey(node.operation, node.revision);
    const operation = catalog.get(key);
    if (!operation) throw Error("unknown operation " + key);
    return operation.ports(operation.config.parse(node.config));
  }
  const body = findGraph(library, node.body);
  if (!body) throw Error("unknown graph " + graphKey(node.body));
  const { inputs, outputs } = body;
  if (node.kind === "subgraph") return { inputs, outputs };
  if (node.kind === "loop") {
    const { state } = inputs;
    const { continue: next, complete } = outputs;
    if (
      !state ||
      !next ||
      !complete ||
      next.required ||
      complete.required ||
      Object.keys(outputs).length !== 2
    )
      throw Error(
        'loop body needs a "state" input and only optional "continue" and "complete" outputs',
      );
    if (state.type !== next.type)
      throw Error('loop body "state" and "continue" must have the same type');
    return { inputs, outputs: { complete, exhausted: next } };
  }
  const { item, ...constants } = inputs;
  const { result } = outputs;
  if (!item || constants.items || !result || Object.keys(outputs).length !== 1)
    throw Error(
      'foreach body needs an "item" input, no "items" input, and "result" as its only output',
    );
  return {
    inputs: {
      ...constants,
      items: { type: `Item<${item.type}>[]`, required: true },
    },
    outputs: {
      results: { type: `ItemResult<${result.type}>[]`, required: true },
    },
  };
}

/** Follows body references from one node and returns the first cycle back to it. */
function recursion(
  definition: GraphDefinition,
  library: Library,
  path: string[],
  seen: Set<string>,
): string | undefined {
  for (const node of definition.nodes) {
    if (node.kind === "operation") continue;
    const next = [...path, node.body.graph];
    if (path.includes(node.body.graph)) return next.join(" → ");
    const key = graphKey(node.body);
    const body = findGraph(library, node.body);
    if (!body || seen.has(key)) continue;
    const found = recursion(body, library, next, seen);
    if (found) return found;
    seen.add(key);
  }
}

// A source-run value by itself conveys no access to stored pages. Match
// the direct producer that the host will check again against the journal.
function documentInputProblems(graph: GraphDefinition) {
  const problems = new Map<string, string>();
  const collectors = new Set(
    graph.nodes.flatMap((node) =>
      node.kind === "operation" &&
      node.operation === "collect-sources" &&
      node.revision === 1
        ? [node.id]
        : [],
    ),
  );
  for (const node of graph.nodes) {
    if (
      node.kind !== "operation" ||
      node.operation !== "documents-from-sources" ||
      node.revision !== 1
    )
      continue;
    const wires = graph.edges.filter(
      ({ to }) => to.node === node.id && to.port === "run",
    );
    if (
      !wires.length ||
      wires.some(
        ({ from }) =>
          !collectors.has(from.node) ||
          !["collected", "partial", "unknown"].includes(from.port),
      )
    )
      problems.set(
        node.id,
        `Node "${node.id}": Connect run directly to collected, partial or unknown on Collect from sources (collect-sources@1) in this graph. Graph inputs and subgraph outputs cannot pass collection permissions.`,
      );
  }
  return problems;
}

/** Every reason this graph cannot be saved or run. Empty means it is valid. */
export function checkGraph(
  graph: GraphDefinition,
  library: Library,
  catalog: OperationCatalog,
): string[] {
  const documentIssues = documentInputProblems(graph);
  const issues = [
    ...modelProblems(graph, catalog),
    ...agentHandoffProblems(graph),
    ...documentIssues.values(),
  ];
  const sources = new Map<string, Record<string, Port> | null>([
    ["input", graph.inputs],
  ]);
  const targets = new Map<string, Record<string, Port> | null>([
    ["output", graph.outputs],
  ]);
  if (!graph.nodes.length) issues.push("Graph: add at least one node");
  for (const node of graph.nodes) {
    let ports: NodePorts | null = null;
    try {
      ports = nodePorts(node, library, catalog);
      if (node.kind === "operation") {
        const step = catalog.get(operationKey(node.operation, node.revision));
        const problem = step && authorable(step) && step.unready?.(node.config);
        if (problem) issues.push(`Node "${node.id}": ${problem}`);
      }
    } catch (error) {
      issues.push(`Node "${node.id}": ${reason(error)}`);
    }
    sources.set(node.id, ports && ports.outputs);
    targets.set(node.id, ports && ports.inputs);
    if (node.kind !== "operation") {
      const cycle = recursion(
        { ...graph, nodes: [node] },
        library,
        [graph.id],
        new Set(),
      );
      if (cycle) issues.push(`Node "${node.id}": recursive graph ${cycle}`);
    }
  }

  const [starts, ...others] = listeners(graph, catalog);
  if (starts)
    for (const [name, { required }] of Object.entries(graph.inputs))
      if (required)
        issues.push(
          `Graph: an event starts this graph, so input "${name}" must be optional`,
        );
  for (const { node } of others)
    issues.push(`Node "${node}": a graph can start from one event only`);
  for (const node of graph.nodes) {
    const body = node.kind !== "operation" && findGraph(library, node.body);
    if (body && listeners(body, catalog).length)
      issues.push(
        `Node "${node.id}": ${body.name} starts from an event, so it cannot run inside another graph`,
      );
  }

  const pairs = new Set<string>();
  const used = new Set<string>();
  const next = new Map<string, string[]>();
  for (const { id, from, to } of graph.edges) {
    const pair = JSON.stringify([from.node, from.port, to.node, to.port]);
    if (pairs.has(pair)) issues.push(`Edge "${id}": duplicate connection`);
    pairs.add(pair);
    // A node with its own issue has unknown ports, so do not also blame its edges.
    const source = sources.get(from.node);
    const target = targets.get(to.node);
    const sourcePort = source?.[from.port];
    const targetPort = target?.[to.port];
    if (source === undefined || (source && !sourcePort))
      issues.push(`Edge "${id}": unknown output "${from.node}.${from.port}"`);
    if (target === undefined || (target && !targetPort))
      issues.push(`Edge "${id}": unknown input "${to.node}.${to.port}"`);
    if (sourcePort && targetPort && sourcePort.type !== targetPort.type)
      issues.push(
        `Edge "${id}": cannot connect ${sourcePort.type} to ${targetPort.type}`,
      );
    used.add("out " + from.node + "." + from.port);
    used.add("in " + to.node + "." + to.port);
    next.set(from.node, [...(next.get(from.node) ?? []), to.node]);
  }

  for (const [node, ports] of targets)
    for (const [name, { required }] of Object.entries(ports ?? {}))
      if (
        required &&
        !used.has(`in ${node}.${name}`) &&
        !(name === "run" && documentIssues.has(node))
      )
        issues.push(`Node "${node}": connect required input "${name}"`);
  for (const node of graph.nodes) {
    const ports = sources.get(node.id);
    if (node.kind === "operation" && ports && !Object.keys(ports).length)
      issues.push(`Node "${node.id}": add an output`);
  }
  for (const node of graph.nodes)
    if (node.kind === "operation" || node.kind === "loop")
      for (const name of Object.keys(sources.get(node.id) ?? {}))
        if (!used.has(`out ${node.id}.${name}`))
          issues.push(`Node "${node.id}": connect route "${name}"`);

  const incoming = new Map(graph.nodes.map(({ id }) => [id, 0]));
  const release = (id: string, step: 1 | -1) => {
    for (const to of next.get(id) ?? [])
      if (incoming.has(to)) incoming.set(to, incoming.get(to)! + step);
  };
  for (const id of incoming.keys()) release(id, 1);
  for (;;) {
    const id = [...incoming].find(([, count]) => !count)?.[0];
    if (!id) break;
    incoming.delete(id);
    release(id, -1);
  }
  // What remains is on a cycle or only reachable through one. Trim the latter.
  for (;;) {
    const id = [...incoming.keys()].find(
      (key) => !(next.get(key) ?? []).some((to) => incoming.has(to)),
    );
    if (!id) break;
    incoming.delete(id);
  }
  for (const id of incoming.keys())
    issues.push(`Node "${id}": cycle; use a loop node for feedback`);
  return issues;
}

/** Only pass the exact pinned descendants, never the workspace catalogue. */
export function pinnedAuthorityProblems(
  children: Library,
  catalog: OperationCatalog,
): string[] {
  return children.flatMap(({ definition, revision }) =>
    [
      ...agentInputProblems(definition),
      ...documentInputProblems(definition).values(),
      ...modelProblems(definition, catalog),
    ].map((issue) => definition.id + "@" + revision + ": " + issue),
  );
}

/** Loads every graph a definition pins, at any depth. */
export async function loadLibrary(
  definition: GraphDefinition,
  load: (ref: GraphRef) => Promise<GraphDefinition | undefined>,
): Promise<Library> {
  const library = new Map<
    string,
    { revision: number; definition: GraphDefinition }
  >();
  const queue = [definition];
  while (queue.length)
    for (const node of queue.pop()!.nodes) {
      if (node.kind === "operation" || library.has(graphKey(node.body)))
        continue;
      const body = await load(node.body);
      if (!body) continue;
      library.set(graphKey(node.body), {
        revision: node.body.revision,
        definition: body,
      });
      queue.push(body);
    }
  return [...library.values()];
}
