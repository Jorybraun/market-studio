import { expect, test } from "vitest";
import { createOperationCatalog } from "../../lib/workflow-operations";
import { starterGraphs } from "../../lib/workflow-templates";
import { checkGraph } from "../../lib/workflow/graph";

const catalog = createOperationCatalog();
const library = starterGraphs.map((definition) => ({
  revision: 1,
  definition,
}));

test.each(starterGraphs.map((g) => [g.id, g] as const))(
  "%s_uses_only_real_operations_and_valid_connections",
  (_, graph) => {
    expect(checkGraph(graph, library, catalog)).toEqual([]);
  },
);

test("starter_graphs_are_listed_after_the_graphs_they_use", () => {
  const seen = new Set<string>();
  for (const graph of starterGraphs) {
    for (const node of graph.nodes)
      if (node.kind !== "operation") expect(seen).toContain(node.body.graph);
    seen.add(graph.id);
  }
});

test("removing_a_connection_breaks_the_starter_plan", () => {
  const plan = starterGraphs.at(-1)!;
  expect(
    checkGraph({ ...plan, edges: plan.edges.slice(1) }, library, catalog),
  ).not.toEqual([]);
});
