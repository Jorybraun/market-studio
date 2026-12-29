import type { GraphNode } from "../../../lib/workflow/contract";
import { bodyOf, graphKey, operationOf, type Context } from "./model";

// Count configured cards once per body revision, independent of how many
// companies or passes a run produced. Never substitute the current draft.
export function nestedAgents(root: GraphNode, context: Context) {
  const seen = new Set<string>();
  const roles: string[] = [];
  const other: string[] = [];
  const visit = (node: GraphNode) => {
    if (node.kind === "operation") {
      const operation = operationOf(node, context);
      if (operation?.effect !== "model") return;
      const target = ["company-specialist", "agent"].includes(node.operation)
        ? roles
        : other;
      target.push(node.title);
      return;
    }
    const key = graphKey(node.body.graph, node.body.revision);
    if (seen.has(key)) return;
    seen.add(key);
    bodyOf(node, context)?.nodes.forEach(visit);
  };
  if (root.kind === "operation") return;
  visit(root);
  const titles = [...roles, ...other];
  if (!titles.length) return;
  return { revision: root.body.revision, titles };
}
