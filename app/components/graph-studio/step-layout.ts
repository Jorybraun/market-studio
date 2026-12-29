import type { GraphDefinition } from "../../../lib/workflow/contract";

// The overview groups ports by step and shows the actual dependency levels.
// Keep edits, removals, cycles and wide graphs on the full wiring canvas.
export function stepLayout(graph: GraphDefinition) {
  if (
    graph.nodes.length < 4 ||
    graph.nodes.length > 10 ||
    Object.keys(graph.inputs).length
  )
    return;
  const pending = new Set(graph.nodes.map((n) => n.id));
  const links = new Map<string, Set<string>>();
  for (const { from, to } of graph.edges) {
    if (to.node === "output") continue;
    if (!pending.has(to.node) || !pending.has(from.node)) return;
    if (!links.has(to.node)) links.set(to.node, new Set());
    links.get(to.node)!.add(from.node);
  }
  const positions = new Map<string, { row: number; column: number }>();
  let row = 0;
  while (pending.size) {
    const ready = [...pending].filter((id) =>
      [...(links.get(id) ?? [])].every((source) => positions.has(source)),
    );
    if (!ready.length || ready.length > 2 || (!row && ready.length !== 1))
      return;
    ready.forEach((id, index) => {
      positions.set(id, { row, column: index - (ready.length - 1) / 2 });
      pending.delete(id);
    });
    row++;
  }
  return { positions, links };
}
