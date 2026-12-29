import { expect, test } from "vitest";
import { applyPatch } from "../../lib/agents/graph-builder/patch";
import { graphProposal } from "../../lib/agents/graph-builder/proposal";
import { validateProposal } from "../../lib/agents/graph-builder/validation";
import { createOperationCatalog } from "../../lib/workflow-operations";
import { checkGraph } from "../../lib/workflow/graph";
import type { GraphDefinition } from "../../lib/workflow/contract";
const empty: GraphDefinition = {
  schemaVersion: 1,
  id: "plan",
  name: "New plan",
  inputs: {},
  outputs: { market: { type: "market", required: true } },
  nodes: [],
  edges: [],
};
const market = {
  id: "market",
  title: "Dental clinics",
  brief: "",
  kind: "operation" as const,
  operation: "define-market",
  revision: 1,
  config: {
    name: "Dental clinics",
    question: "Which clinics?",
    jurisdiction: "GB",
    industries: ["86230"],
  },
};
const wire = {
  id: "market-out",
  from: { node: "market", port: "market" },
  to: { node: "output", port: "market" },
};
const proposal = {
  summary: "Define the market",
  assumptions: ["SIC 86230 covers dental practices in the GB register."],
  subgraphs: [] as GraphDefinition[],
  changes: [
    { type: "addNode", node: market },
    { type: "connect", edge: wire },
  ],
};
test("removing_a_step_removes_its_connections", () => {
  const full = applyPatch(empty, [
    { type: "addNode", node: market },
    { type: "connect", edge: wire },
  ]);
  expect(applyPatch(full, [{ type: "removeNode", id: "market" }])).toEqual(
    empty,
  );
  expect(() => applyPatch(full, [{ type: "addNode", node: market }])).toThrow(
    "already in use",
  );
});

test("new subgraphs are checked at revision one and cannot replace a saved graph", () => {
  const catalog = createOperationCatalog();
  const current = { definition: empty, revision: 4 };
  const request = {
    goal: "Define the market",
    current,
    library: [],
    data: [],
    catalog,
    signal: new AbortController().signal,
    validate: (definition: GraphDefinition) =>
      checkGraph(definition, [], catalog),
  };
  const child = { ...empty, id: "existing" };
  const changes = graphProposal.parse({ ...proposal, subgraphs: [child] });
  expect(validateProposal(request, changes).problems).toContainEqual(
    expect.stringContaining("existing@1:"),
  );
  expect(
    validateProposal(
      { ...request, library: [{ definition: child, revision: 1 }] },
      changes,
    ).problems,
  ).toContain("Graph ID already in use: existing");
  expect(
    validateProposal(request, graphProposal.parse(proposal)).preview,
  ).toEqual(applyPatch(empty, changes.changes));
});
