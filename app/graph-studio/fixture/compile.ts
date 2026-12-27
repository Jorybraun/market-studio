import {
  operationKey,
  type GraphDefinition,
  type GraphNode,
} from "../../../lib/workflow/contract";
import {
  contains,
  graphKey,
  nodeKey,
  portsOf,
  reaches,
  titleOf,
  type Checked,
  type Issue,
  type Ports,
  type Revisions,
} from "../../components/graph-studio/model";
import { operations } from "./operations";

export type { Revisions };

function bodyPorts(
  node: Exclude<GraphNode, { kind: "operation" }>,
  body: GraphDefinition,
): Ports | string {
  if (node.kind === "subgraph")
    return { inputs: body.inputs, outputs: body.outputs };
  if (node.kind === "loop") {
    const { state } = body.inputs;
    const { complete, continue: next } = body.outputs;
    if (!state) return "the repeated graph needs an input named state.";
    if (next && next.type !== state.type)
      return "state and continue need the same type.";
    return {
      inputs: body.inputs,
      outputs: { ...(complete ? { complete } : {}), exhausted: state },
    };
  }
  const { item, ...constant } = body.inputs;
  const { result } = body.outputs;
  if (!item || !result || Object.keys(body.outputs).length !== 1)
    return "the per-item graph needs an input named item and one output named result.";
  return {
    inputs: {
      items: { type: `Item<${item.type}>[]`, required: true },
      ...constant,
    },
    outputs: {
      results: { type: `ItemResult<${result.type}>[]`, required: true },
    },
  };
}

export function check(
  definition: GraphDefinition,
  revisions: Revisions,
): Checked {
  const ports: Record<string, Ports> = {};
  const issues: Issue[] = [];
  if (!Object.keys(definition.inputs).length)
    issues.push({ message: "Add a graph input so an event can start it." });
  if (contains(definition, definition.id, revisions))
    issues.push({ message: "A graph cannot contain itself." });

  for (const n of definition.nodes) {
    const say = (message: string) =>
      issues.push({ node: n.id, message: `${n.title}: ${message}` });
    if (n.kind === "operation") {
      const operation = operations.get(operationKey(n.operation, n.revision));
      if (!operation) {
        say(`operation r${n.revision} is not in the catalog.`);
        continue;
      }
      const config = operation.config.safeParse(n.config);
      if (config.success) ports[nodeKey(n)] = operation.ports(config.data);
      else {
        const first = config.error.issues[0];
        say(`${first.path.join(" ")} ${first.message}`.trim());
      }
      continue;
    }
    const body = revisions[graphKey(n.body.graph, n.body.revision)];
    const resolved = body
      ? bodyPorts(n, body)
      : "the pinned graph revision is missing.";
    if (typeof resolved === "string") say(resolved);
    else ports[nodeKey(n)] = resolved;
  }

  for (const nodeId of [...definition.nodes.map((n) => n.id), "output"])
    for (const [name, p] of Object.entries(
      portsOf(nodeId, definition, ports).inputs,
    ))
      if (
        p.required &&
        !definition.edges.some(
          (e) => e.to.node === nodeId && e.to.port === name,
        )
      )
        issues.push({
          node: nodeId,
          message: `${titleOf(nodeId, definition)}: connect ${name}.`,
        });
  for (const e of definition.edges) {
    const from = portsOf(e.from.node, definition, ports).outputs[e.from.port];
    const to = portsOf(e.to.node, definition, ports).inputs[e.to.port];
    const between = `${titleOf(e.from.node, definition)} to ${titleOf(e.to.node, definition)}`;
    const say = (message: string) =>
      issues.push({ edge: e.id, message: `${between}: ${message}` });
    if (!from || !to)
      say(`${!from ? e.from.port : e.to.port} is no longer a port.`);
    else if (from.type !== to.type) say(`${from.type} is not ${to.type}.`);
    if (reaches(definition.edges, e.to.node, e.from.node))
      say("points backwards.");
  }
  return { ports, issues };
}
