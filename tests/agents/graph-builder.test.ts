import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mockModel } from "eve/evals";
import { z } from "zod";
import {
  buildGraph,
  type BuildRequest,
  type GraphBuilderModel,
} from "../../lib/agents/graph-builder";
import { applyPatch } from "../../lib/agents/graph-builder/patch";

import { checkGraph } from "../../lib/workflow";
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
  config: { industries: ["86230"] },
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
// Synthetic model only. Real Eve selects and dispatches the registered Studio
// tools, hands the outputs back to the model and decides when to end the turn.
const network = vi.fn(async () => {
  throw Error("External request in fixture");
});
beforeEach(() => vi.stubGlobal("fetch", network));
afterEach(() => {
  vi.unstubAllGlobals();
  expect(network).not.toHaveBeenCalled();
});
const call = (name: string, input: Record<string, unknown>) => ({
  toolCalls: [{ name, input }],
});
function scripted(...values: Record<string, unknown>[]) {
  const seen: { goal: string; tools: string[]; results: unknown[] }[] = [];
  const model: GraphBuilderModel = () =>
    mockModel(({ tools, lastUserMessage, toolResults }) => {
      seen.push({
        goal: lastUserMessage ?? "",
        tools: tools.map((t) => t.name),
        results: toolResults.map((t) => t.output),
      });
      if (!toolResults.length)
        return call("lookup_industries", { terms: ["dental practice"] });
      const checked = z
        .object({ valid: z.literal(true), draft: z.string() })
        .safeParse(toolResults.at(-1)?.output);
      if (checked.success)
        return call("propose_workflow", { draft: checked.data.draft });
      const next = values.shift();
      return next ? call("validate_workflow", next) : "No proposal";
    });
  return { model, seen };
}

test("official Eve inspects a saved workflow and composes a validated, nested market graph", async () => {
  const seen: string[][] = [];
  const child = {
    ...empty,
    id: "discover",
    name: "Choose companies",
    nodes: [market],
    edges: [wire],
  };
  const root = {
    ...proposal,
    subgraphs: [child],
    changes: [
      {
        type: "addNode",
        node: {
          id: "source",
          kind: "subgraph",
          title: "Research companies",
          body: { graph: "discover", revision: 1 },
        },
      },
      {
        type: "connect",
        edge: { ...wire, from: { ...wire.from, node: "source" } },
      },
    ],
  };
  const input = request();
  const model: GraphBuilderModel = () =>
    mockModel(({ tools, toolResults }) => {
      seen.push(tools.map((t) => t.name).sort());
      switch (toolResults.length) {
        case 0:
          return call("inspect_workflow", {});
        case 1:
          return call("list_capabilities", {});
        case 2:
          return call("inspect_operations", {
            steps: [{ operation: "define-market", revision: 1 }],
          });
        case 3:
          return call("lookup_industries", { terms: ["86230"] });
        case 4:
          return call("validate_workflow", root);
        case 5:
          return call("propose_workflow", {
            draft: z.object({ draft: z.string() }).parse(toolResults[4].output)
              .draft,
          });
        default:
          return "Did not end";
      }
    });
  const result = await buildGraph(
    {
      ...input,
      validate: (g, library) => checkGraph(g, library, input.catalog),
    },
    model,
  );
  expect(result).toMatchObject({
    status: "proposed",
    proposal: { subgraphs: [child] },
    preview: {
      nodes: [{ kind: "subgraph", body: { graph: "discover", revision: 1 } }],
    },
  });
  expect(seen).toHaveLength(6);
  expect(seen[0]).toEqual([
    "abstain",
    "inspect_operations",
    "inspect_workflow",
    "list_capabilities",
    "lookup_industries",
    "propose_workflow",
    "validate_workflow",
  ]);
  expect(run).not.toHaveBeenCalled();
});

test("Eve keeps ordinary edits available on blank graphs", async () => {
  const result = await buildGraph(
    request({
      current: { definition: { ...empty, outputs: {} }, revision: 1 },
    }),
    scripted({
      ...proposal,
      changes: [
        { type: "setPorts", inputs: {}, outputs: empty.outputs },
        ...proposal.changes,
      ],
    }).model,
  );
  expect(result.status).toBe("proposed");
});

test("eve_proposes_a_previewed_patch_without_running_or_changing_the_graph", async () => {
  const before = structuredClone(empty);
  const result = await buildGraph(request(), scripted(proposal).model);
  expect(result).toMatchObject({
    status: "proposed",
    baseRevision: 4,
    preview: { nodes: [{ id: "market" }], edges: [{ id: "market-out" }] },
  });
  expect(result).toMatchObject({
    marketReview: {
      roles: [],
      omissions: expect.arrayContaining([
        "Find companies from the market.",
        "Return the findings for human review.",
      ]),
    },
  });
  expect(empty).toEqual(before);
  expect(run).not.toHaveBeenCalled();
});

test("eve_repairs_a_proposal_the_compiler_rejects", async () => {
  const { model, seen } = scripted(
    { ...proposal, changes: proposal.changes.slice(0, 1) },
    proposal,
  );
  expect((await buildGraph(request(), model)).status).toBe("proposed");
  expect(seen[2].results.slice(-1)).toEqual([
    { valid: false, problems: ["Output market is not connected"] },
  ]);
});

test("Eve stops repeated invalid proposals at the framework step limit", async () => {
  let calls = 0;
  const model: GraphBuilderModel = () =>
    mockModel(() => {
      calls++;
      return call("validate_workflow", {
        ...proposal,
        changes: [{ type: "grant" }],
      });
    });
  expect((await buildGraph(request(), model)).status).toBe("rejected");
  expect(calls).toBeLessThanOrEqual(8);
  expect(calls).toBeGreaterThan(1);
  expect(run).not.toHaveBeenCalled();
});

test("a tool cannot present an unchecked draft or authorize work with plain text", async () => {
  const model: GraphBuilderModel = () =>
    mockModel(({ toolResults }) =>
      toolResults.length
        ? JSON.stringify(proposal)
        : call("propose_workflow", { draft: "invented" }),
    );
  expect((await buildGraph(request(), model)).status).toBe("rejected");
  expect(run).not.toHaveBeenCalled();
});

test("Eve can abstain without pretending the operator approved a company", async () => {
  const reason = "No dated site evidence. Check the registry identity first.";
  const model: GraphBuilderModel = () =>
    mockModel(() => call("abstain", { reason }));
  expect(await buildGraph(request(), model)).toEqual({
    status: "rejected",
    problems: [reason],
  });
});

test("new_subgraphs_are_checked_and_offered_at_revision_one", async () => {
  const child = { ...empty, id: "find-companies" };
  const validate = vi.fn<BuildRequest["validate"]>(() => []);
  const result = await buildGraph(
    request({ validate }),
    scripted({ ...proposal, subgraphs: [child] }).model,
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
  const result = await buildGraph(request(), scripted(bad).model);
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
  const { model, seen } = scripted({
    ...proposal,
    changes: [
      { type: "replaceNode", node: { ...market, title: "Revised" } },
      { type: "connect", edge: wire },
    ],
  });
  const result = await buildGraph(
    request({
      current: { revision: 4, definition: current },
      selected: "market",
    }),
    model,
  );
  expect(JSON.parse(seen[0].goal)).toMatchObject({
    selected: "market",
    goal: "Find dental clinics",
  });
  expect(result).toMatchObject({
    status: "proposed",
    preview: { nodes: [{ title: "Revised" }] },
  });
  expect(current.nodes[0].title).toBe("Dental clinics");
});

test("unknown industry labels give Eve an empty result and an opportunity to abstain, never a default market", async () => {
  const model: GraphBuilderModel = () =>
    mockModel(({ toolResults }) => {
      if (!toolResults.length)
        return call("lookup_industries", {
          terms: ["fictional spacetime freight"],
        });
      expect(toolResults[0].output).toEqual({
        jurisdiction: "GB",
        matches: [],
        total: 0,
        next: null,
      });
      return call("abstain", {
        reason: "Confirm the registry and supported industry before searching.",
      });
    });
  expect(await buildGraph(request(), model)).toEqual({
    status: "rejected",
    problems: ["Confirm the registry and supported industry before searching."],
  });
  expect(run).not.toHaveBeenCalled();
});

test("a missing catalogue match cannot license an unrelated valid SIC, and a bounded repair must state the classification assumption", async () => {
  const seen: unknown[] = [];
  const model: GraphBuilderModel = () =>
    mockModel(({ toolResults }) => {
      const last = toolResults.at(-1)?.output;
      if (last) seen.push(last);
      switch (toolResults.length) {
        case 0:
          return call("lookup_industries", { terms: ["orbital freight"] });
        case 1:
          return call("validate_workflow", proposal);
        case 2:
          return call("lookup_industries", { terms: ["86230"] });
        case 3:
          return call("validate_workflow", { ...proposal, assumptions: [] });
        case 4:
          return call("validate_workflow", proposal);
        default:
          return call("propose_workflow", {
            draft: z.object({ draft: z.string() }).parse(last).draft,
          });
      }
    });
  const response = await buildGraph(
    request({ goal: "Find dental practices with SIC 86230" }),
    model,
  );
  expect(seen[1]).toMatchObject({
    valid: false,
    problems: [expect.stringContaining("lookup_industries match")],
  });
  expect(seen[3]).toMatchObject({
    valid: false,
    problems: [expect.stringContaining("classification assumption")],
  });
  expect(response).toMatchObject({
    status: "proposed",
    marketReview: {
      sectors: [{ code: "86230", label: "Dental practice activities" }],
    },
  });
});
test("a native draft cannot smuggle an uninspected sector through a reusable body", async () => {
  const child = {
    ...empty,
    id: "body",
    nodes: [{ ...market, config: { industries: ["70229"] } }],
    edges: [wire],
  };
  const result = await buildGraph(
    request(),
    scripted({ ...proposal, subgraphs: [child] }).model,
  );
  expect(result).toMatchObject({
    status: "rejected",
    problems: expect.arrayContaining([
      expect.stringContaining("lookup_industries match for SIC 70229"),
    ]),
  });
});
test("ordinary edits preserve a historical classification but changing its code requires a new lookup", async () => {
  const current = applyPatch(empty, [
    { type: "addNode", node: market },
    { type: "connect", edge: wire },
  ]);
  const args = request({ current: { revision: 7, definition: current } });
  const edit =
    (node: typeof market): GraphBuilderModel =>
    () =>
      mockModel(({ toolResults }) => {
        if (!toolResults.length)
          return call("validate_workflow", {
            ...proposal,
            assumptions: [],
            changes: [{ type: "replaceNode", node }],
          });
        const last = toolResults[0].output as { draft?: string };
        return last.draft
          ? call("propose_workflow", { draft: last.draft })
          : "Stop";
      });
  expect(
    (await buildGraph(args, edit({ ...market, title: "Existing sector" })))
      .status,
  ).toBe("proposed");
  expect(
    (
      await buildGraph(
        args,
        edit({ ...market, config: { industries: ["38320"] } }),
      )
    ).status,
  ).toBe("rejected");
});
