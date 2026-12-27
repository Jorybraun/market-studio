import { expect, test, vi } from "vitest";
import { z } from "zod";
import {
  buildGraph,
  type BuildRequest,
  type GraphBuilderModel,
} from "../../lib/agents/graph-builder";
import { applyPatch } from "../../lib/agents/graph-builder/patch";
import {
  operationKey,
  type GraphDefinition,
  type Operation,
} from "../../lib/workflow/contract";

const run = vi.fn<Operation["run"]>();
const define: Operation = {
  id: "define-market",
  revision: 1,
  title: "Define market",
  description: "Industries, geography and exclusions",
  config: z.strictObject({ industries: z.array(z.string()) }),
  defaultConfig: { industries: [] },
  ports: () => ({
    inputs: {},
    outputs: { market: { type: "Market", required: true } },
  }),
  effect: "pure",
  grants: [],
  run,
};
const empty: GraphDefinition = {
  schemaVersion: 1,
  id: "plan",
  name: "New plan",
  inputs: {},
  outputs: { market: { type: "Market", required: true } },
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
  config: { industries: ["Dental practice activities"] },
};
const wire = {
  id: "market-out",
  from: { node: "market", port: "market" },
  to: { node: "output", port: "market" },
};
const proposal = {
  summary: "Define the market",
  assumptions: ["UK only"],
  subgraphs: [] as GraphDefinition[],
  changes: [
    { type: "addNode", node: market },
    { type: "connect", edge: wire },
  ],
};
const request = (more: Partial<BuildRequest> = {}): BuildRequest => ({
  goal: "Find dental clinics",
  current: { revision: 4, definition: empty },
  library: [],
  data: [],
  catalog: new Map([[operationKey(define.id, 1), define]]),
  validate: (g) => (g.edges.length ? [] : ["Output market is not connected"]),
  signal: new AbortController().signal,
  ...more,
});
const replies = (...values: unknown[]) => {
  const complete = vi.fn<GraphBuilderModel["complete"]>();
  for (const value of values) complete.mockResolvedValueOnce(value);
  return { complete };
};

test("eve_proposes_a_previewed_patch_without_running_or_changing_the_graph", async () => {
  const before = structuredClone(empty);
  const result = await buildGraph(request(), replies(proposal));
  expect(result).toMatchObject({
    status: "proposed",
    baseRevision: 4,
    preview: { nodes: [{ id: "market" }], edges: [{ id: "market-out" }] },
  });
  expect(empty).toEqual(before);
  expect(run).not.toHaveBeenCalled();
});

test("eve_repairs_a_proposal_the_compiler_rejects", async () => {
  const model = replies(
    { ...proposal, changes: proposal.changes.slice(0, 1) },
    proposal,
  );
  expect((await buildGraph(request(), model)).status).toBe("proposed");
  expect(model.complete.mock.calls[1][0].input).toContain(
    "Output market is not connected",
  );
});

test("eve_stops_after_three_invalid_proposals", async () => {
  const model = replies({}, {}, {}, proposal);
  expect((await buildGraph(request(), model)).status).toBe("rejected");
  expect(model.complete).toHaveBeenCalledTimes(3);
});

test("new_subgraphs_are_checked_and_offered_at_revision_one", async () => {
  const child = { ...empty, id: "find-companies" };
  const validate = vi.fn<BuildRequest["validate"]>(() => []);
  const result = await buildGraph(
    request({ validate }),
    replies({ ...proposal, subgraphs: [child] }),
  );
  expect(result.status).toBe("proposed");
  expect(validate.mock.calls.map(([g]) => g.id)).toEqual([
    "find-companies",
    "plan",
  ]);
  expect(validate.mock.calls[1][1]).toEqual([
    { revision: 1, definition: child },
  ]);
});

test("a_new_subgraph_cannot_replace_a_saved_graph", async () => {
  const bad = { ...proposal, subgraphs: [empty] };
  const result = await buildGraph(request(), replies(bad, bad, bad));
  expect(result).toEqual({
    status: "rejected",
    problems: expect.arrayContaining(["Graph ID already in use: plan"]),
  });
});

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

test("eve knows which step the operator selected", async () => {
  const current = applyPatch(empty, [{ type: "addNode", node: market }]);
  const model = replies(proposal);
  await buildGraph(
    request({
      current: { revision: 4, definition: current },
      selected: "market",
    }),
    model,
  );
  const sent = JSON.parse(model.complete.mock.calls[0][0].input);
  expect(sent.selected).toEqual(market);
  expect(model.complete.mock.calls[0][0].system).toContain(
    'Words like "this" or "it" mean that step',
  );
});
