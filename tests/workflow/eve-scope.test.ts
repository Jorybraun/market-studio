import { pagesGraph, send } from "../workflow-operations/source-documents";
import { sourceReview } from "../../lib/agents/graph-builder/source-review";
import { expect, it } from "vitest";
import {
  draftGraphs,
  validateProposal,
  type SavedGraph,
} from "../../lib/agents/graph-builder/validation";
import { graphProposal } from "../../lib/agents/graph-builder/proposal";
import { classificationProblems } from "../../lib/agents/graph-builder/market-catalogue";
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
  const proposal = graphProposal.parse({
    summary: "Review registry coverage",
    subgraphs: [],
    assumptions: codes.map(
      (code) => "Check SIC " + code + " against the requested comparison.",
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
  const result = validateProposal(
    {
      goal: "Compare registry coverage",
      current: { definition: current, revision: 1 },
      library,
      data: [],
      catalog,
      validate: (graph, all) => checkGraph(graph, all, catalog),
      signal: new AbortController().signal,
    },
    proposal,
  );
  if (!result.preview) throw Error("Missing graph preview");
  return {
    problems: [
      ...result.problems,
      ...classificationProblems(
        draftGraphs(current, library),
        result.graphs,
        proposal.assumptions,
        new Set(codes),
      ),
    ],
    marketReview: reviewMarketDraft(result.preview, library, catalog),
  };
}
const missing = {
  problems: expect.arrayContaining([
    expect.stringContaining("lookup_industries match for SIC 70229"),
  ]),
};

it("registry sources cannot hide an uninspected sector behind a different market", async () => {
  expect(propose(sources, ["91020"])).toMatchObject(missing);
  expect(propose(sources, ["91020", "70229"])).toMatchObject({
    problems: [],
    marketReview: {
      sectors: [
        { code: "91020", uses: ["root / museums · Market"] },
        { code: "70229", uses: ["root / find · Registry comparison"] },
      ],
    },
  });
});

it("a historical source planner discloses its scopes but cannot enter a new proposal", async () => {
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
  expect(propose(planning, ["91020"])).toMatchObject(missing);
  expect(propose(planning, ["91020", "70229"])).toMatchObject({
    problems: [
      expect.stringContaining("plan-sources@1 is for historical review only"),
    ],
    marketReview: {
      sectors: [
        { code: "91020" },
        { code: "70229", uses: ["root / plan · Catalogue comparison"] },
      ],
    },
  });
});

it("a literal Companies House tool must ground its sector and show it in the preview", async () => {
  expect(propose(tool, ["91020"])).toMatchObject(missing);
  expect(propose(tool, ["70229"])).toMatchObject({
    problems: [],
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
  expect(propose(outer, ["91020"], saved)).toMatchObject(missing);
  const changed = {
    ...outer,
    nodes: [{ ...outer.nodes[0], title: "Reviewed study" }],
  };
  expect(propose(changed, [], saved, outer)).toMatchObject({
    problems: [],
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
    propose(parent, ["70229"], [{ revision: 1, definition: unfinished }]),
  ).toMatchObject({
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

const access = {
  collection: true,
  registryCollection: false,
  companiesHouse: false,
  pageReader: true,
};
const searches = {
  kind: "search",
  id: "archive",
  queries: ["accession reversals"],
  results: 4,
  read: 3,
  exclude: ["omitted.example"],
  account: false,
};
const pages = {
  kind: "website",
  id: "exhibits",
  seeds: ["https://archive.example/catalogue/a"],
  path: "/catalogue",
  depth: 2,
  pages: 5,
};
function inspectSources(
  items: Record<string, import("../../lib/workflow/contract").Json>[],
  brief = "Check catalogue entries against independent withdrawals.",
) {
  return {
    ...sources,
    nodes: [
      market,
      {
        ...op("find", "define-sources", {
          clues: ["accession"],
          against: ["withdrawn"],
          sources: items,
        }),
        brief,
      },
    ],
  };
}
it("a pinned source preview identifies each independent scope, its rationale, limits and contrary terms", () => {
  const nested = inspectSources([
    searches,
    pages,
    { ...searches, id: "undo", queries: ["returned loans"] },
  ]);
  const parent = graph(
    "parent",
    {},
    sources.outputs,
    [body("nested", "subgraph", "scope")],
    ["nested.result > output.result"],
  );
  const checked = sourceReview(
    draftGraphs(parent, [
      { revision: 1, definition: nested },
      { revision: 2, definition: sources },
    ]),
    access,
    new Map(),
  );
  expect(checked.problems).toEqual([]);
  const result = reviewMarketDraft(
    parent,
    [{ revision: 1, definition: nested }],
    catalog,
    checked.sources,
  );
  expect(result?.sources).toEqual([
    {
      graph: "scope@1",
      step: "find",
      title: "find",
      why: "Check catalogue entries against independent withdrawals.",
      against: ["withdrawn"],
      selections: [
        {
          name: "Web search · archive",
          scope: [
            "accession reversals",
            "4 results per query · read up to 3 pages",
            "Exclude omitted.example",
          ],
        },
        {
          name: "Website · exhibits",
          scope: [
            "https://archive.example/catalogue/a",
            "Path /catalogue · up to 5 pages · depth 2",
          ],
        },
        {
          name: "Web search · undo",
          scope: [
            "returned loans",
            "4 results per query · read up to 3 pages",
            "Exclude omitted.example",
          ],
        },
      ],
    },
  ]);
});
it("new choices need concrete scope, available adapters and reasons while inherited scopes survive unrelated revisions", () => {
  const check = (target: GraphDefinition, prior = root) =>
    sourceReview(draftGraphs(target, []), access, draftGraphs(prior, []));
  expect(check(inspectSources([searches], "")).problems.join()).toContain(
    "card brief",
  );
  expect(
    check(inspectSources([{ ...searches, queries: [] }])).problems.join(),
  ).toContain("exact searches");
  expect(
    check(inspectSources([{ ...searches, account: true }])).problems.join(),
  ).toContain("Paid search");
  expect(
    check(inspectSources([{ ...pages, path: "/other" }])).problems.join(),
  ).toContain("within");
  expect(check(inspectSources([registry])).problems.join()).toContain(
    "unavailable",
  );
  const existing = inspectSources([registry]);
  expect(check({ ...existing, name: "Renamed" }, existing).problems).toEqual(
    [],
  );
  expect(
    check(
      inspectSources([{ ...registry, records: 30 }]),
      existing,
    ).problems.join(),
  ).toContain("unavailable");
  const unsupported = check(
    inspectSources([
      {
        id: "linked",
        kind: "monid",
        provider: "hidden",
        endpoint: "/private",
        input: '{"x":"never display"}',
        records: 2,
        maxUsd: 1,
      },
    ]),
  );
  expect(unsupported.problems.join()).toContain("unsupported");
  expect(JSON.stringify(unsupported)).not.toMatch(/private|never display/);
  expect(check(root)).toEqual({ sources: [], problems: [] });
});

it("new page-reader pins expose exact scope, reject broad reads and flag run-time targets for review", () => {
  const parent = graph(
    "parent",
    {},
    { result: port("documents") },
    [body("nested", "subgraph", "pages")],
    ["nested.result > output.result"],
  );
  function check(card: GraphDefinition["nodes"][number]) {
    const child = graph(
      "pages",
      {},
      parent.outputs,
      [{ ...card, brief: "Look for dated contrary evidence." }],
      ["read.found > output.result"],
    );
    return sourceReview(
      draftGraphs(parent, [{ revision: 1, definition: child }]),
      access,
      new Map(),
    );
  }
  const page = (value: string) =>
    op("read", "tool", {
      tool: "read-page",
      inputs: [],
      settings: [{ name: "url", value }],
    });
  expect(check(page("https://public.example/access")).sources[0]).toMatchObject(
    {
      graph: "pages@1",
      selections: [{ scope: ["url · https://public.example/access"] }],
    },
  );
  expect(
    check(page("{item.url}")).sources[0].selections[0].scope.join(),
  ).toMatch(/review/i);
  expect(check(page("")).problems.join()).toContain("HTTPS");
  const repeated = check(
    op("read", "tool", {
      tool: "read-page",
      inputs: [],
      settings: [
        { name: "url", value: "https://wrong.example/" },
        { name: "url", value: "https://actual.example/" },
      ],
    }),
  );
  expect(repeated.problems.join()).toContain("only once");
  expect(repeated.sources[0].selections[0].scope).toEqual([
    "url · https://actual.example/",
  ]);
  const reader = {
    ...op("read", "agent", { tools: ["read-page"], sites: [] }),
    revision: 4,
  };
  expect(check(reader).problems.join()).toContain("specific sites");
  const scoped = {
    ...op("read", "agent", { tools: ["read-page"], sites: ["public.example"] }),
    revision: 4,
  };
  expect(check(scoped).problems).toEqual([]);
  expect(check(scoped).sources[0].selections[0].scope).toEqual([
    "Site · public.example",
  ]);
});

it("Eve rejects injected and relayed collection inputs on revisions and nested pins", () => {
  const draft = pagesGraph("leaf");
  const bad = graph(
    "leaf",
    { run: port("source-run") },
    draft.outputs,
    [draft.nodes[3]],
    ["input.run > pages.run", ...send],
  );
  const parent = graph(
    "review",
    { run: port("source-run") },
    draft.outputs,
    [body("sub", "subgraph", "leaf")],
    [
      "input.run > sub.run",
      ...Object.keys(draft.outputs).map(
        (key) => "sub." + key + " > output." + key,
      ),
    ],
  );
  const problems = (def: GraphDefinition) =>
    propose(def, ["91020"]).problems.join("\n");
  expect(problems(bad)).toContain("Connect run directly");
  expect(
    propose(
      parent,
      [],
      [
        { revision: 1, definition: bad },
        { revision: 2, definition: draft },
      ],
    ).problems.join(),
  ).toContain('leaf@1: Node "pages": Connect run directly');
  const wrong = structuredClone(draft);
  const collector = wrong.nodes.find((n) => n.id === "collect")!;
  if (collector.kind === "operation") collector.revision = 2;
  expect(problems(wrong)).toContain("Connect run directly");
  expect(problems(draft)).not.toContain("Connect run directly");
  const supplied = { ...bad, nodes: [op("pages", "companies-from-sources")] };
  expect(propose(bad, [], [], supplied).problems.join()).toContain(
    "Connect run directly",
  );
});

it("Eve previews the pinned excerpt limits and exclusions without another source selection or request", () => {
  const child = pagesGraph("notices", true);
  const parent = graph(
    "reader",
    {},
    child.outputs,
    [body("inside", "subgraph", "notices")],
    Object.keys(child.outputs).map(
      (port) => "inside." + port + " > output." + port,
    ),
  );
  const library = [{ revision: 1, definition: child }];
  const current = draftGraphs(parent, library);
  const prior = structuredClone(current);
  prior.get("notices@1")!.nodes.pop();
  const selected = sourceReview(current, access, prior);
  expect(selected.problems).toEqual([]);
  const preview = reviewMarketDraft(
    parent,
    library,
    catalog,
    selected.sources,
  )!;
  const entry = preview.sources.find((s) => s.step === "pages")!;
  expect(entry.graph).toBe("notices@1");
  expect(entry.selections).toHaveLength(1);
  const scope = entry.selections[0].scope.join(" ");
  expect(scope).toContain("3 saved pages, 120 characters per page");
  expect(scope).toContain("No new requests or permissions");
  expect(scope).toContain("Unavailable means no usable excerpt");
  expect(preview.omissions.join()).toContain(
    "notices@1 / pages excludes 1 of 3 sources",
  );
  const only = pagesGraph("index-only", true);
  const plan = only.nodes[1];
  if (plan.kind === "operation") plan.config.sources = [searches];
  expect(reviewMarketDraft(only, [], catalog)?.omissions.join()).toContain(
    "no website pages to share",
  );
  const edited = structuredClone(child);
  const card = edited.nodes[3];
  if (card.kind === "operation")
    card.config = { maxPages: 1, charactersPerPage: 550 };
  const choices = sourceReview(
    draftGraphs(edited, []),
    access,
    draftGraphs(child, []),
  );
  expect(choices.problems).toEqual([]);
  expect(
    choices.sources.find((s) => s.step === "pages")!.selections[0].scope[0],
  ).toContain("550 characters");
});
