import { mockModel } from "eve/evals";
import { expect, it } from "vitest";
import { buildGraph, type SavedGraph } from "../../lib/agents/graph-builder";
import { reviewMarketDraft } from "../../lib/agents/graph-builder/market-review";
import { checkGraph } from "../../lib/workflow/graph";
import { createOperationCatalog } from "../../lib/workflow-operations";
import type { GraphDefinition } from "../../lib/workflow/contract";
import { body, graph, op, port } from "./fixture";

const catalog = createOperationCatalog({});
const root = graph("root", {}, {}, [], []);
const market = op("museums", "define-market", {
  name: "Museums",
  question: "Which museums lend objects?",
  jurisdiction: "GB",
  industries: ["91020"],
});
const registry = {
  id: "comparison",
  kind: "registry",
  status: "active",
  records: 5,
  sic: ["70229"],
};
const sources = graph(
  "scope",
  {},
  { result: port("approved-sources") },
  [
    market,
    op("find", "define-sources", {
      clues: ["loans"],
      against: ["no loans"],
      sources: [registry],
    }),
  ],
  ["museums.market > find.market", "find.sources > output.result"],
);
const tool = graph(
  "search",
  {},
  { result: port("documents") },
  [
    op("lookup", "tool", {
      tool: "search-companies-house",
      inputs: [],
      settings: [{ name: "industry", value: "70229" }],
    }),
  ],
  ["lookup.found > output.result", "lookup.nothing > output.result"],
);

function propose(
  target: GraphDefinition,
  codes: string[],
  library: SavedGraph[] = [],
  current = root,
) {
  const call = (name: string, input: Record<string, unknown>) => ({
    toolCalls: [{ name, input }],
  });
  return buildGraph(
    {
      goal: "Compare museum loans with an explicitly chosen control group",
      current: { revision: 1, definition: current },
      library,
      data: [],
      catalog,
      validate: (graph, all) => checkGraph(graph, all, catalog),
      signal: new AbortController().signal,
    },
    () =>
      mockModel(({ toolResults }) => {
        if (codes.length && !toolResults.length)
          return call("lookup_industries", { terms: codes });
        const last = toolResults.at(-1);
        if (last?.name === "validate_workflow") {
          const { draft } = last.output as { draft?: string };
          return draft ? call("propose_workflow", { draft }) : "Stop";
        }
        return call("validate_workflow", {
          summary: "Review registry coverage",
          subgraphs: [],
          assumptions: codes.map(
            (code) =>
              "Check SIC " + code + " against the requested comparison.",
          ),
          changes:
            current === root
              ? [
                  {
                    type: "setPorts",
                    inputs: target.inputs,
                    outputs: target.outputs,
                  },
                  ...target.nodes.map((node) => ({ type: "addNode", node })),
                  ...target.edges.map((edge) => ({ type: "connect", edge })),
                ]
              : [{ type: "replaceNode", node: target.nodes[0] }],
        });
      }),
  );
}

const missing = {
  status: "rejected",
  problems: expect.arrayContaining([
    expect.stringContaining("lookup_industries match for SIC 70229"),
  ]),
};

it("registry sources cannot hide an uninspected sector behind a different market", async () => {
  expect(await propose(sources, ["91020"])).toMatchObject(missing);
  expect(await propose(sources, ["91020", "70229"])).toMatchObject({
    status: "proposed",
    marketReview: {
      sectors: [
        { code: "91020", uses: ["root / museums · Market"] },
        { code: "70229", uses: ["root / find · Registry comparison"] },
      ],
    },
  });
});

it("a proposed source catalogue also discloses the scopes available to its planner", async () => {
  const planning = graph(
    "planner",
    {},
    { result: port("source-plan") },
    [
      market,
      op("plan", "plan-sources", {
        clues: ["loans"],
        against: ["no loans"],
        agentVersion: null,
        budget: { maxRequests: 8, maxUsdCents: 0 },
        catalog: [
          {
            source: registry,
            sourceRevision: 1,
            connectorRevision: 1,
            purpose: "company_research",
            fields: ["company_name"],
            termsRef: null,
            rights: "unknown",
            priceRange: null,
          },
        ],
      }),
    ],
    [
      "museums.market > plan.market",
      "plan.proposed > output.result",
      "plan.unknown > output.result",
    ],
  );
  expect(await propose(planning, ["91020"])).toMatchObject(missing);
  expect(await propose(planning, ["91020", "70229"])).toMatchObject({
    status: "proposed",
    marketReview: {
      sectors: [
        { code: "91020" },
        { code: "70229", uses: ["root / plan · Catalogue comparison"] },
      ],
    },
  });
});

it("a literal Companies House tool must ground its sector and show it in the preview", async () => {
  expect(await propose(tool, ["91020"])).toMatchObject(missing);
  expect(await propose(tool, ["70229"])).toMatchObject({
    status: "proposed",
    marketReview: {
      sectors: [{ code: "70229", uses: ["root / lookup · Companies House"] }],
    },
  });
});

it("new pins must ground the exact saved grandchild and ordinary edits inherit its existing scope", async () => {
  const old = graph(
    "scope",
    {},
    { result: port("market") },
    [market],
    ["museums.market > output.result"],
  );
  const parent = graph(
    "parent",
    {},
    sources.outputs,
    [
      body("inner", "subgraph", "scope", {
        body: { graph: "scope", revision: 2 },
      }),
    ],
    ["inner.result > output.result"],
  );
  const outer = graph(
    "root",
    {},
    sources.outputs,
    [body("study", "subgraph", "parent")],
    ["study.result > output.result"],
  );
  const saved = [
    { revision: 1, definition: old },
    { revision: 2, definition: sources },
    { revision: 1, definition: parent },
  ];
  expect(await propose(outer, ["91020"], saved)).toMatchObject(missing);
  const changed = {
    ...outer,
    nodes: [{ ...outer.nodes[0], title: "Reviewed study" }],
  };
  expect(await propose(changed, [], saved, outer)).toMatchObject({
    status: "proposed",
    marketReview: {
      sectors: [
        { code: "91020", uses: ["scope@2 / museums · Market"] },
        { code: "70229", uses: ["scope@2 / find · Registry comparison"] },
      ],
    },
  });
});

it("an already-saved body with a disconnected specialist is refused before a draft can be presented", async () => {
  const specialist = op(
    "review",
    "company-specialist",
    catalog.get("company-specialist@2")!.defaultConfig,
  );
  if (specialist.kind !== "operation") throw Error("Missing specialist");
  const unfinished = {
    ...tool,
    nodes: [...tool.nodes, { ...specialist, revision: 2 }],
  };
  const parent = graph(
    "root",
    {},
    tool.outputs,
    [body("scope", "subgraph", tool.id)],
    ["scope.result > output.result"],
  );
  expect(
    await propose(parent, ["70229"], [{ revision: 1, definition: unfinished }]),
  ).toMatchObject({
    status: "rejected",
    problems: expect.arrayContaining([
      expect.stringContaining(
        'search@1: Node "review": connect required input "company"',
      ),
      expect.stringContaining(
        'search@1: Node "review": connect route "unknown"',
      ),
    ]),
  });
});

it("the v3 agent preview reports the effective schema defaults, read limits and typed exit routes", () => {
  const page = "https://museum.example/loans";
  const agent = op("check", "agent", {
    prompt: "Read the public loan policy.",
    goal: "Check loan conditions",
    model: "synthetic",
    tools: ["read-page"],
    sites: ["museum.example"],
    allowedPages: [page],
    stopConditions: ["Stop if dates are missing."],
    inputs: [],
    outputs: [{ name: "fact", type: "data:loan@1" }],
  });
  if (agent.kind !== "operation") throw Error("Missing agent");
  const preview = graph(
    "root",
    {},
    {},
    [{ ...agent, revision: 3 }],
    ["check.fact > output.result"],
  );
  expect(reviewMarketDraft(preview, [], catalog)?.roles).toMatchObject([
    {
      maxSteps: 6,
      spendingLimitCents: 10,
      sites: ["museum.example"],
      pages: [page],
      routes: ["fact (data:loan@1)", "unanswered"],
    },
  ]);
});
