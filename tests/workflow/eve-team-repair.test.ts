import { applyPatch } from "../../lib/agents/graph-builder/patch";
import { expect, it } from "vitest";
import { authoringTools } from "../../lib/agents/graph-builder/agent";
import {
  agentGraph,
  agentProposal,
} from "../../lib/agents/graph-builder/agent-graph";
import { graphProposal } from "../../lib/agents/graph-builder/proposal";
import type { StudioDraft } from "../../lib/agents/graph-builder/tools";
import type { BuildRequest } from "../../lib/agents/graph-builder/validation";
import { createAgentModels } from "../../lib/agents/workflow-models/agents";
import { checkGraph } from "../../lib/workflow/graph";
import { createOperationCatalog } from "../../lib/workflow-operations";
import { researchModelRefs } from "../../lib/workflow-operations/models";
import { body, graph, op, port } from "./fixture";

// Use installed model contracts for graph checking only. No agent is started.
const agentModels = createAgentModels({});
const goal = "Find changes in published grant criteria and check exceptions.";
const url = "https://archive.example/criteria";
const report = {
  name: "finding",
  record: "change",
  when: "A dated change is documented",
  targets: [{ agent: "output", input: "result" }],
};
const reader = {
  id: "reader",
  title: "Read changes",
  goal,
  prompt: "Identify changes with dated evidence.",
  assumptions: [],
  stopConditions: ["Stop without a date."],
  tools: ["read-page"],
  sites: [],
  allowedPages: [url],
  model: researchModelRefs.reader,
  maxSteps: 3,
  spendingLimitCents: 10,
};
const team = agentGraph.parse({
  name: "Review changes",
  summary: goal,
  assumptions: [],
  data: [
    {
      id: "change",
      name: "Change",
      description: "A dated change",
      fields: [{ name: "rule", kind: "text", description: "Changed rule" }],
    },
  ],
  agents: [
    {
      ...reader,
      routes: [{ ...report, targets: [{ agent: "review", input: "claim" }] }],
    },
    {
      ...reader,
      id: "review",
      title: "Check exceptions",
      prompt: "Check for an exception to the changed rule.",
      model: researchModelRefs.verifier,
      routes: [report],
    },
  ],
});
const separate = structuredClone(team);
separate.agents[0].routes[0].targets = [{ agent: "output", input: "draft" }];

function sourced(linked: boolean) {
  const proposal = agentProposal(team);
  const inputs = [{ name: "page", type: "documents", required: true }];
  const source = op("page", "tool", {
    tool: "read-page",
    inputs: [],
    settings: [{ name: "url", value: url }],
  });
  source.brief = "Read the public criteria for the review.";
  const changes = proposal.changes.filter(
    (change) =>
      linked || change.type !== "connect" || change.edge.to.node !== "review",
  );
  for (const change of changes) {
    if (change.type === "setPorts") {
      change.outputs.missing = port("documents", false);
      if (!linked) change.outputs.draft = port("data:change@1", false);
    }
    if (change.type !== "addNode" || change.node.kind !== "operation") continue;
    if (change.node.id === "reader" || !linked) {
      change.node.config.inputs = inputs;
      change.node.config.tools = [];
      delete change.node.config.allowedPages;
    }
  }
  const links = graph(
    "links",
    {},
    {},
    [],
    [
      "page.found > reader.page",
      "page.nothing > output.missing",
      ...(!linked
        ? ["page.found > review.page", "reader.finding > output.draft"]
        : []),
    ],
  );
  return graphProposal.parse({
    ...proposal,
    changes: [
      ...changes,
      { type: "addNode", node: source },
      ...links.edges.map((edge) => ({ type: "connect", edge })),
    ],
  });
}

function session(
  pageReader = true,
  previous?: BuildRequest["previous"],
  data: BuildRequest["data"] = [],
) {
  const draft: StudioDraft = {
    inspectedCapabilities: true,
    inspectedPrior: !!previous,
  };
  const tools = authoringTools(
    {
      current: { definition: graph("blank", {}, {}, [], []), revision: 0 },
      catalog: createOperationCatalog({ agentModels }),
      goal,
      data,
      library: [],
      previous,
      sourceAccess: {
        pageReader,
        companiesHouse: false,
        collection: false,
        registryCollection: false,
      },
      signal: new AbortController().signal,
      validate: (g, all, types) =>
        checkGraph(
          g,
          all,
          createOperationCatalog({
            agentModels,
            findData: (id, revision) =>
              data.find(
                (d) => d.definition.id === id && d.revision === revision,
              )?.definition ??
              (revision === 1 ? types.find((t) => t.id === id) : undefined),
          }),
        ),
    },
    draft,
  );
  if (!("compose_agent_graph" in tools) || !tools.compose_agent_graph)
    throw Error("Missing composer");
  // These synchronous graph tools take only their validated input. They
  // receive no framework session, storage, provider or model in this check.
  const invoke =
    <Input>(execute: (input: Input, context: never) => unknown) =>
    (input: Input): unknown =>
      Reflect.apply(execute, undefined, [input]);
  return {
    draft,
    inspect: invoke(tools.inspect_operations.execute),
    compose: invoke(tools.compose_agent_graph.execute),
    validate: invoke(tools.validate_workflow.execute),
    present: invoke(tools.propose_workflow.execute),
  };
}

it("a failed composition names the separated agents and leaves a sourced parallel workflow available", () => {
  const { draft, compose, validate, present } = session();
  expect(compose(separate)).toMatchObject({
    problem: expect.stringMatching(/review.*reader.*input/),
  });
  const proposal = sourced(false);
  expect(validate(proposal)).toMatchObject({ valid: true });
  expect(present({ draft: draft.valid!.token })).toEqual({ presented: true });
  expect(draft.result).toMatchObject({ status: "proposed", proposal });
});

it("a composed team can add a scoped page reader but cannot substitute shared input for a handoff", () => {
  const { draft, compose, validate, present } = session();
  expect(compose(team)).toHaveProperty("proposal");
  expect(validate(sourced(true))).toMatchObject({ valid: true });
  const token = draft.valid!.token;
  expect(compose(separate)).toHaveProperty("problem");
  expect(present({ draft: token })).toMatchObject({ presented: false });
  expect(validate(sourced(false))).toMatchObject({
    valid: false,
    problems: expect.arrayContaining([expect.stringMatching(/review.*reader/)]),
  });
  expect(validate(sourced(true))).toMatchObject({ valid: true });
});

it("revising a sourced team retains its handoff requirement and rejects disconnected source cards", () => {
  const { validate } = session(true, sourced(true));
  expect(validate(sourced(false))).toMatchObject({
    valid: false,
    problems: [expect.stringMatching(/review.*reader/)],
  });
  const orphan = sourced(true);
  const page = orphan.changes.find(
    (c) => c.type === "addNode" && c.node.id === "page",
  );
  if (page?.type !== "addNode") throw Error("Missing source");
  orphan.changes.push({
    type: "addNode",
    node: { ...page.node, id: "unrelated" },
  });
  // Both exits are correctly typed and used. Graph outputs alone cannot
  // connect this additional page reader to the composed team.
  const ports = orphan.changes.find((c) => c.type === "setPorts")!;
  for (const name of ["found", "nothing"]) {
    ports.outputs[name] = port("documents", false);
    orphan.changes.push({
      type: "connect",
      edge: {
        id: "side-" + name,
        from: { node: "unrelated", port: name },
        to: { node: "output", port: name },
      },
    });
  }
  expect(validate(orphan)).toEqual({
    valid: false,
    problems: [expect.stringContaining("Unrelated card unrelated")],
  });
});

it("a repaired team still needs an available page reader", () => {
  const { compose, validate, draft } = session(false);
  expect(compose(team)).toHaveProperty("proposal");
  expect(validate(sourced(true))).toMatchObject({
    valid: false,
    problems: expect.arrayContaining([
      expect.stringContaining(
        "page / Public page: The public page reader is unavailable",
      ),
    ]),
  });
  expect(draft.valid).toBeUndefined();
});

it("a composed team cannot be replaced with a source-only preview", () => {
  const { compose, validate } = session();
  const source = sourced(true).changes.find(
    (c) => c.type === "addNode" && c.node.id === "page",
  );
  const changes = [
    {
      type: "setPorts",
      inputs: {},
      outputs: { result: port("documents", false) },
    },
    source,
    ...graph(
      "links",
      {},
      {},
      [],
      ["page.found > output.result", "page.nothing > output.result"],
    ).edges.map((edge) => ({ type: "connect", edge })),
  ];
  const replacement = graphProposal.parse({
    summary: goal,
    assumptions: [],
    subgraphs: [],
    changes,
  });
  expect(validate(replacement)).toMatchObject({ valid: true });
  expect(compose(team)).toHaveProperty("proposal");
  expect(validate(replacement)).toEqual({
    valid: false,
    problems: [expect.stringMatching(/at least two connected agent cards/)],
  });
});

function resultDraft(type: string) {
  const proposal = sourced(true);
  for (const edit of proposal.changes) {
    if (edit.type === "setPorts") edit.outputs.result.type = "$wire";
    if (edit.type !== "addNode" || edit.node.kind !== "operation") continue;
    if (edit.node.id === "reader")
      edit.node.config.outputs = [{ name: "finding", type }];
    if (edit.node.id === "review")
      edit.node.config.inputs = [
        { name: "claim", type: "$wire", required: true },
      ];
  }
  return proposal;
}

it("inspection exposes legal agent and function result pins and leaves built-in source ports intact", () => {
  const { inspect } = session();
  const contract = {
    resultContract: expect.stringMatching(
      /data:<id>@<revision>.*Item<.*\$wire/,
    ),
  };
  expect(
    inspect({
      steps: [
        { operation: "agent", revision: 4 },
        { operation: "function", revision: 1 },
        { operation: "tool", revision: 1 },
      ],
    }),
  ).toMatchObject([
    contract,
    contract,
    { ports: { outputs: { found: { type: "documents" } } } },
  ]);
});

it.each([
  "documents",
  "company",
  "change",
  "ItemResult<data:change@1>[]",
  "data:change@7",
])(
  "names the invalid result port for %s and accepts the repaired record through a mixed draft",
  (type) => {
    const { validate, draft, present } = session();
    expect(validate(resultDraft(type))).toMatchObject({
      valid: false,
      problems: expect.arrayContaining([
        expect.stringMatching(
          /reader\.finding.*data:change@1.*Item<data:change@1>\[\]/,
        ),
      ]),
    });
    expect(draft.valid).toBeUndefined();
    const corrected = resultDraft("Item<data:change@1>[]");
    const before = structuredClone(corrected);
    expect(validate(corrected)).toMatchObject({ valid: true });
    expect(corrected).toEqual(before);
    expect(present({ draft: draft.valid!.token })).toEqual({ presented: true });
    const { preview, proposal } = draft.valid!.result;
    expect(preview.nodes.find((n) => n.id === "review")).toMatchObject({
      config: {
        inputs: [
          { name: "claim", type: "Item<data:change@1>[]", required: true },
        ],
      },
    });
    expect(preview.outputs.result).toEqual(port("data:change@1", false));
    expect(preview.edges).toEqual(
      corrected.changes.flatMap((c) => (c.type === "connect" ? [c.edge] : [])),
    );
    expect(JSON.stringify(proposal)).not.toContain("$wire");
    expect(proposal.data).toEqual(team.data);
  },
);

it("exact saved revisions feed functions without choosing the latest or inventing a record", () => {
  const saved = { ...team.data[0], id: "archived" };
  const { validate, draft } = session(
    true,
    undefined,
    [2, 4].map((revision) => ({ definition: saved, revision })),
  );
  const proposal = resultDraft("data:archived@2");
  for (const edit of proposal.changes) {
    if (
      edit.type !== "addNode" ||
      edit.node.kind !== "operation" ||
      edit.node.id !== "review"
    )
      continue;
    const { inputs } = edit.node.config;
    edit.node = op("review", "function", {
      inputs,
      outputs: [{ name: "finding", type: "data:archived@3" }],
      code: "return {output:'finding', value:input.claim}",
    });
  }
  proposal.changes = proposal.changes.filter(
    (c) =>
      c.type !== "connect" ||
      c.edge.from.node !== "review" ||
      c.edge.from.port !== "unanswered",
  );
  const ports = proposal.changes.find((c) => c.type === "setPorts")!;
  delete ports.outputs.unanswered2;
  proposal.data = [];
  expect(validate(proposal)).toMatchObject({
    valid: false,
    problems: expect.arrayContaining([
      expect.stringMatching(/review\.finding.*archived@2.*archived@4/),
    ]),
  });
  const edit = proposal.changes.find(
    (c) => c.type === "addNode" && c.node.id === "review",
  );
  if (edit?.type !== "addNode" || edit.node.kind !== "operation")
    throw Error("Missing function");
  edit.node.config.outputs = [{ name: "finding", type: "data:archived@2" }];
  expect(validate(proposal)).toMatchObject({ valid: true });
  const result = draft.valid!.result;
  expect(result.proposal.data).toEqual([]);
  expect(result.preview.outputs.result.type).toBe("data:archived@2");
  expect(result.preview.nodes.find((n) => n.id === "review")).toMatchObject({
    config: { inputs: [{ type: "data:archived@2" }] },
  });
});

it("wire binding never guesses across conflicting types, overwrites an explicit type or bypasses source access", () => {
  const proposal = resultDraft("data:change@1");
  const { validate } = session();
  const review = proposal.changes.find(
    (c) => c.type === "addNode" && c.node.id === "review",
  );
  if (review?.type !== "addNode" || review.node.kind !== "operation")
    throw Error("Missing agent");
  const other = graph("links", {}, {}, [], ["page.found > review.claim"])
    .edges[0];
  proposal.changes.push({ type: "connect", edge: { ...other, id: "extra" } });
  expect(validate(proposal)).toMatchObject({
    valid: false,
    problems: [
      expect.stringMatching(/review\.claim.*reader\.finding.*page\.found/),
    ],
  });
  proposal.changes.pop();
  expect(session(false).validate(proposal)).toMatchObject({
    valid: false,
    problems: expect.arrayContaining([
      expect.stringMatching(/page reader is unavailable/),
    ]),
  });
  review.node.config.inputs = [
    { name: "claim", type: "documents", required: true },
  ];
  expect(validate(proposal)).toMatchObject({
    valid: false,
    problems: expect.arrayContaining([
      expect.stringContaining("cannot connect data:change@1 to documents"),
    ]),
  });
});

it("binds within the proposed body before checking its parent and preserves its saved pin", () => {
  const nested = (type: string) => {
    const draft = resultDraft(type);
    const child = applyPatch(graph("body", {}, {}, [], []), draft.changes);
    const parent = graph(
      "parent",
      {},
      { result: port("data:change@1", false) },
      [body("work", "subgraph", child.id)],
      ["work.result > output.result"],
    );
    return graphProposal.parse({
      ...draft,
      subgraphs: [child],
      changes: [
        { type: "setPorts", inputs: parent.inputs, outputs: parent.outputs },
        { type: "addNode", node: parent.nodes[0] },
        { type: "connect", edge: parent.edges[0] },
      ],
    });
  };
  const { validate, draft } = session();
  expect(validate(nested("documents"))).toMatchObject({
    valid: false,
    problems: expect.arrayContaining([
      expect.stringMatching(/body \/ reader.finding.*data:change@1/),
    ]),
  });
  expect(validate(nested("data:change@1"))).toMatchObject({ valid: true });
  const { preview, proposal } = draft.valid!.result;
  expect(preview.nodes[0]).toMatchObject({
    body: { graph: "body", revision: 1 },
  });
  expect(proposal.subgraphs[0].outputs.result.type).toBe("data:change@1");
  expect(JSON.stringify(proposal)).not.toContain("$wire");
});

it("requires an explicit record definition and never echoes a malformed type or reuses a stale preview", () => {
  const { validate, draft, present } = session();
  expect(validate(resultDraft("data:change@1"))).toMatchObject({ valid: true });
  const prior = draft.valid!.token;
  const broken = resultDraft("PRIVATE_INVALID_TYPE");
  broken.data = [];
  const response = validate(broken);
  expect(response).toMatchObject({
    valid: false,
    problems: expect.arrayContaining([
      expect.stringMatching(/reader.finding.*Define a record in data/),
    ]),
  });
  expect(JSON.stringify(response)).not.toContain("PRIVATE_INVALID_TYPE");
  expect(present({ draft: prior })).toMatchObject({ presented: false });
});
