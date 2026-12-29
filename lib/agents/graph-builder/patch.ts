import { dashboardProposal } from "../../workflow/dashboard";
import { z } from "zod";
import {
  edge,
  graphDefinition,
  id,
  node,
  type GraphDefinition,
} from "../../workflow/contract";

export const graphChange = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("setDashboard"), view: dashboardProposal }),
  z.strictObject({
    type: z.literal("rename"),
    name: graphDefinition.shape.name,
  }),
  z.strictObject({
    type: z.literal("setPorts"),
    inputs: graphDefinition.shape.inputs,
    outputs: graphDefinition.shape.outputs,
  }),
  z.strictObject({ type: z.literal("addNode"), node }),
  z.strictObject({ type: z.literal("replaceNode"), node }),
  z.strictObject({ type: z.literal("removeNode"), id }),
  z.strictObject({ type: z.literal("connect"), edge }),
  z.strictObject({ type: z.literal("disconnect"), id }),
]);
export const graphPatch = z.array(graphChange).min(1).max(300);
export type GraphChange = z.infer<typeof graphChange>;

const reserved = new Set(["input", "output"]);

export function applyPatch(
  graph: GraphDefinition,
  changes: readonly GraphChange[],
): GraphDefinition {
  const next = structuredClone(graph);
  const nodeAt = (key: string) => {
    const index = next.nodes.findIndex((n) => n.id === key);
    if (index < 0) throw Error("No step with ID " + key);
    return index;
  };
  for (const change of changes) {
    switch (change.type) {
      case "setDashboard":
        next.dashboard = {
          ...change.view,
          ...(next.dashboard?.population === change.view.population &&
            next.dashboard.snapshot && { snapshot: next.dashboard.snapshot }),
        };
        break;
      case "rename":
        next.name = change.name;
        break;
      case "setPorts":
        next.inputs = change.inputs;
        next.outputs = change.outputs;
        break;
      case "addNode":
        if (
          reserved.has(change.node.id) ||
          next.nodes.some((n) => n.id === change.node.id)
        )
          throw Error("Step ID already in use: " + change.node.id);
        next.nodes.push(change.node);
        break;
      case "replaceNode":
        next.nodes[nodeAt(change.node.id)] = change.node;
        break;
      case "removeNode":
        next.nodes.splice(nodeAt(change.id), 1);
        next.edges = next.edges.filter(
          (e) => e.from.node !== change.id && e.to.node !== change.id,
        );
        break;
      case "connect":
        if (next.edges.some((e) => e.id === change.edge.id))
          throw Error("Connection ID already in use: " + change.edge.id);
        next.edges.push(change.edge);
        break;
      case "disconnect": {
        const index = next.edges.findIndex((e) => e.id === change.id);
        if (index < 0) throw Error("No connection with ID " + change.id);
        next.edges.splice(index, 1);
        break;
      }
    }
  }
  return graphDefinition.parse(structuredClone(next));
}
