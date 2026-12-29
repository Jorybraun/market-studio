import type {
  GraphDefinition,
  GraphEdge,
  GraphNode,
  Json,
} from "../../../lib/workflow/contract";
import { baseType, dataRef, listOf } from "../../../lib/workflow/data";

export const recordPort = (type: string) => {
  const base = baseType(type);
  return !!dataRef(base) && (type === base || type === listOf(base));
};

type Operation = GraphNode & { kind: "operation" };

// Draft checks are asynchronous. An old handle can still be on screen
// just after a port is renamed, removed or assigned a different type.
export function currentRecord(
  graph: GraphDefinition,
  end: GraphEdge["from"],
  side: "inputs" | "outputs",
  type: string,
) {
  if (!recordPort(type)) return false;
  const node = graph.nodes.find((n) => n.id === end.node);
  if (node?.kind !== "operation") return true;
  if (node.operation === "event") return node.config.data === type;
  const ports = node.config[side];
  return (
    !Array.isArray(ports) ||
    ports.some(
      (p) =>
        !!p &&
        typeof p === "object" &&
        !Array.isArray(p) &&
        p.name === end.port &&
        p.type === type,
    )
  );
}

function endpoint(
  graph: GraphDefinition,
  end: GraphEdge["from"],
  side: "inputs" | "outputs",
) {
  const node = graph.nodes.find(
    (n): n is Operation =>
      n.id === end.node &&
      n.kind === "operation" &&
      n.operation === "agent" &&
      n.revision >= 3,
  );
  const ports = node?.config[side];
  if (!node || !Array.isArray(ports)) return;
  const matches = ports.filter(
    (p): p is Record<string, Json> =>
      !!p && typeof p === "object" && !Array.isArray(p) && p.name === end.port,
  );
  const [port] = matches;
  if (
    matches.length !== 1 ||
    typeof port.type !== "string" ||
    !recordPort(port.type)
  )
    return;
  return {
    node,
    type: port.type,
    required: port.required !== false,
    change: (type: string) => ({
      ...node,
      config: {
        ...node.config,
        [side]: ports.map((p) => (p === port ? { ...p, type } : p)),
      },
    }),
  };
}

// Handles can still describe the previous edit while the server checks
// this card. Take both the type and the default-required flag from the draft.
export function suppliedInput(
  graph: GraphDefinition,
  to: GraphEdge["to"],
  handleType: string,
) {
  const input = endpoint(graph, to, "inputs");
  if (!input || input.type !== handleType) return;
  return { type: input.type, required: input.required };
}

// Changing a shared output or a joined input would also change other wires.
// Those routes stay under the operator's individual port controls.
export function handoff(graph: GraphDefinition, edge: GraphEdge) {
  const sender = endpoint(graph, edge.from, "outputs");
  const recipient = endpoint(graph, edge.to, "inputs");
  if (!sender || !recipient || sender.node === recipient.node) return;
  const shared = graph.edges.some(
    ({ id, from, to }) =>
      id !== edge.id &&
      ((from.node === edge.from.node && from.port === edge.from.port) ||
        (to.node === edge.to.node && to.port === edge.to.port)),
  );
  return {
    from: sender.type,
    to: recipient.type,
    shared,
    change: (type: string): GraphDefinition => {
      if (shared || !recordPort(type)) return graph;
      return {
        ...graph,
        nodes: graph.nodes.map((node) =>
          node === sender.node
            ? sender.change(type)
            : node === recipient.node
              ? recipient.change(type)
              : node,
        ),
      };
    },
  };
}
