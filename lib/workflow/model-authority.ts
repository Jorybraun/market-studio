import {
  operationKey,
  type GraphDefinition,
  type Operation,
  type OperationCatalog,
} from "./contract";
import type { Library } from "./graph";

// These implementations all use runJournaledEve with a Gateway adapter.
// A new model operation must opt in here after review. Availability, pins,
// permissions and spend are separate checks. Clients cannot set this policy.
const eve = new Set([
  "agent@3",
  "agent@4",
  "company-specialist@1",
  "company-specialist@2",
  "design-enrichment-test@2",
  "challenge-enrichment-test@2",
]);

type Entry = Pick<Operation, "id" | "revision" | "effect" | "grants">;

export function authorable(operation: Entry) {
  return (
    (operation.effect !== "model" &&
      !operation.grants.includes("model.call")) ||
    eve.has(operationKey(operation.id, operation.revision))
  );
}

export function historyReason(operation: Entry) {
  return (
    operationKey(operation.id, operation.revision) +
    " is for historical review only. Replace it with an Eve card backed by Vercel AI Gateway."
  );
}

export function modelProblems(
  graph: GraphDefinition,
  catalog: OperationCatalog,
) {
  const problems: string[] = [];
  for (const node of graph.nodes) {
    if (node.kind !== "operation") continue;
    const step = catalog.get(operationKey(node.operation, node.revision));
    if (step && !authorable(step))
      problems.push('Node "' + node.id + '": ' + historyReason(step));
  }
  return problems;
}

// Reuse menus need the exact pinned closure, even when a newer child is safe.
// Traverse reverse edges once, including shared bodies and unfinished cycles.
export function historyOnlyGraphs(library: Library, catalog: OperationCatalog) {
  const parents = new Map<string, string[]>();
  const history = new Set<string>();
  for (const { definition, revision } of library) {
    const key = definition.id + "@" + revision;
    if (modelProblems(definition, catalog).length) history.add(key);
    for (const node of definition.nodes) {
      if (node.kind === "operation") continue;
      const child = node.body.graph + "@" + node.body.revision;
      const list = parents.get(child) ?? [];
      list.push(key);
      parents.set(child, list);
    }
  }
  for (const key of history)
    for (const parent of parents.get(key) ?? []) history.add(parent);
  return history;
}
