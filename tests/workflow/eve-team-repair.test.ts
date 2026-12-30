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
import { graph, op, port } from "./fixture";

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

function session(pageReader = true, previous?: BuildRequest["previous"]) {
  const draft: StudioDraft = {
    inspectedCapabilities: true,
    inspectedPrior: !!previous,
  };
  const tools = authoringTools(
    {
      current: { definition: graph("blank", {}, {}, [], []), revision: 0 },
      catalog: createOperationCatalog({ agentModels }),
      goal,
      data: [],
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
              revision === 1 ? types.find((t) => t.id === id) : undefined,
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
