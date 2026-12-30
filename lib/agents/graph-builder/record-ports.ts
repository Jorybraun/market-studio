import type { GraphDefinition, GraphNode, Json } from "../../workflow/contract";
import {
  baseType,
  dataRef,
  dataType,
  listOf,
  type SavedData,
} from "../../workflow/data";
import { applyPatch } from "./patch";
import type { GraphProposal } from "./proposal";

export const resultContract =
  "config.outputs[].type must be data:<id>@<revision> or Item<data:<id>@<revision>>[]. Use @1 for new IDs in data, exact saved pins otherwise. Only for these direct outputs, copy the type or use $wire on receiving agent/function inputs or graph outputs.";

// Only inspect declared port names. Never echo arbitrary config or a supplied
// type string into a diagnostic.
function ports(value: Json | undefined) {
  if (!Array.isArray(value)) return [];
  return value.flatMap((port) =>
    port &&
    typeof port === "object" &&
    !Array.isArray(port) &&
    typeof port.name === "string" &&
    /^[a-z][a-zA-Z0-9]{0,39}$/.test(port.name)
      ? [{ name: port.name, port }]
      : [],
  );
}

function generic(
  node: GraphNode,
): node is Extract<GraphNode, { kind: "operation" }> {
  return (
    node.kind === "operation" &&
    (node.operation === "agent" || node.operation === "function")
  );
}

// Resolve only explicit $wire requests in the candidate patch. The actual
// proposal, its digest and the preview must all use the same concrete pins.
export function bindRecordPorts(
  base: GraphDefinition,
  candidate: GraphProposal,
  saved: readonly SavedData[],
) {
  const proposal = structuredClone(candidate);
  const pins = new Set([
    ...proposal.data.map((d) => dataType(d.id, 1)),
    ...saved.map((d) => dataType(d.definition.id, d.revision)),
  ]);
  const problems: string[] = [];
  let resolved = false;
  function bind(
    graph: GraphDefinition,
    nodes: GraphNode[],
    outputs: GraphDefinition["outputs"][],
  ) {
    const senders = new Map<string, string>();
    const targets = new Map<string, string[]>();
    for (const { from, to } of graph.edges) {
      const target = to.node + "." + to.port;
      const group = targets.get(target) ?? [];
      group.push(from.node + "." + from.port);
      targets.set(target, group);
    }
    for (const node of graph.nodes) {
      if (!generic(node)) continue;
      for (const { name, port } of ports(node.config.outputs)) {
        const key = node.id + "." + name;
        if (problems.length >= 5) return;
        if (node.operation === "agent" && name === "unanswered") {
          problems.push(
            graph.id +
              " / " +
              key +
              " is automatic. Remove it from config.outputs and wire it separately as unanswered.",
          );
          continue;
        }
        const type = typeof port.type === "string" ? port.type : "";
        const item = baseType(type);
        if (pins.has(item) && (type === item || type === listOf(item))) {
          senders.set(key, type);
          continue;
        }
        const preferred = dataRef(item)?.data;
        const options = preferred
          ? [...pins].filter((pin) => dataRef(pin)?.data === preferred)
          : [];
        const sample = (options.length ? options : [...pins]).slice(0, 2);
        problems.push(
          graph.id +
            " / " +
            key +
            " needs a record output. " +
            (sample.length
              ? "Legal types include " +
                sample.flatMap((pin) => [pin, listOf(pin)]).join(", ") +
                "."
              : "Define a record in data and use data:<id>@1 or Item<data:<id>@1>[].") +
            " Match receiving inputs and graph outputs or use $wire.",
        );
      }
    }
    function receive(target: string, port: { type?: Json }) {
      if (port.type !== "$wire" || problems.length >= 5) return;
      const incoming = targets.get(target) ?? [];
      const types = new Set(incoming.map((from) => senders.get(from)));
      const [type] = types;
      if (!type || types.size !== 1) {
        problems.push(
          graph.id +
            " / " +
            target +
            " needs one exact record type from every incoming agent or function output. Check " +
            (incoming.slice(0, 3).join(", ") || "the missing wire") +
            ".",
        );
        return;
      }
      port.type = type;
      resolved = true;
    }
    for (const node of nodes) {
      if (!generic(node)) continue;
      for (const { name, port } of ports(node.config.inputs))
        receive(node.id + "." + name, port);
    }
    for (const group of outputs)
      for (const [name, port] of Object.entries(group))
        receive("output." + name, port);
  }
  const root = applyPatch(base, proposal.changes);
  const nodes: GraphNode[] = [];
  const outputs: GraphDefinition["outputs"][] = [];
  for (const change of proposal.changes) {
    if (change.type === "addNode" || change.type === "replaceNode")
      nodes.push(change.node);
    if (change.type === "setPorts") outputs.push(change.outputs);
  }
  bind(root, nodes, outputs);
  const preview = resolved ? applyPatch(base, proposal.changes) : root;
  for (const body of proposal.subgraphs) bind(body, body.nodes, [body.outputs]);
  return { proposal, preview, problems };
}
