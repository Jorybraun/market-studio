import { validateProposal } from "../../lib/agents/graph-builder/validation";
import { expect, it } from "vitest";
import { applyPatch } from "../../lib/agents/graph-builder/patch";
import {
  agentProposal,
  agentHandoffProblems,
  agentGraph,
  type AgentGraph,
} from "../../lib/agents/graph-builder/agent-graph";
import { graph } from "./fixture";
const url = "https://archive.example/loans";
const goal = "Decide which step in receiving museum loans needs investigation.";
const model = "synthetic/desk";
const record = "observation";
const send = (name: string, when: string, agent: string, input: string) => ({
  name,
  record,
  when,
  targets: [{ agent, input }],
});
function role(
  id: string,
  question: string,
  routes: AgentGraph["agents"][number]["routes"],
  read = false,
) {
  return {
    id,
    title: id,
    goal: question,
    prompt: question,
    assumptions: [],
    stopConditions: ["Stop without a dated statement."],
    tools: read ? ["read-page" as const] : [],
    model,
    allowedPages: read ? [url] : [],
    sites: [],
    maxSteps: 3,
    spendingLimitCents: 10,
    routes,
  };
}
const plan: AgentGraph = {
  name: "Museum loans",
  summary:
    "Inspect the intake process and delegate only the justified question.",
  assumptions: [],
  data: [
    {
      id: record,
      name: "Cited observation",
      description: "Reason for the handoff",
      fields: [
        {
          name: "reason",
          kind: "text",
          description: "A statement supporting the selected route.",
        },
      ],
    },
  ],
  agents: [
    role(
      "intake",
      goal,
      [
        send("manual", "staff rekey loan forms", "registrar", "observation"),
        send(
          "imported",
          "the import is automatic",
          "exceptions",
          "observation",
        ),
      ],
      true,
    ),
    role("registrar", "Check who rekeys forms.", [
      send("review", "the handoff is stated", "output", "manual"),
    ]),
    role("exceptions", "Check which failed imports require intervention.", [
      send("review", "imports are documented", "output", "automation"),
    ]),
  ],
};
const initial = graph("blank", {}, {}, [], []);
it("the composer rejects unwired lookups and preserves earlier card revisions", () => {
  const wrong = agentGraph.parse(plan);
  wrong.agents[1].lookups = [
    {
      name: "find_terms",
      description: "Read assigned policy terms",
      input: "unwired",
    },
  ];
  expect(() => agentProposal(wrong)).toThrow(/registrar.unwired/);
  expect(() => agentProposal(wrong, 3)).toThrow(/revision 4/);
  expect(agentProposal(plan, 3).changes).toContainEqual(
    expect.objectContaining({
      type: "addNode",
      node: expect.objectContaining({ revision: 3 }),
    }),
  );
});
it("The composer can mix new and pinned records but cannot silently rebind a saved contract", () => {
  const design = agentGraph.parse(plan);
  design.inputs = [
    {
      name: "brief",
      record: "ticket",
      recordRevision: 4,
      targets: [{ agent: "intake", input: "brief" }],
    },
  ];
  const available = (id: string, rev: number) => id === "ticket" && rev === 4;
  const draft = agentProposal(design, 4, available);
  expect(draft.data).toEqual(plan.data);
  const preview = applyPatch(initial, draft.changes);
  expect(preview.inputs.brief.type).toBe("data:ticket@4");
  expect(preview.outputs.manual.type).toBe("data:observation@1");
  expect(() => agentProposal(design, 4, () => false)).toThrow(
    /Unknown saved record/,
  );
  delete design.inputs[0].recordRevision;
  expect(() => agentProposal(design, 4, available)).toThrow(/recordRevision/);
  design.inputs[0] = { ...design.inputs[0], record, recordRevision: 1 };
  expect(() => agentProposal(design, 4, () => true)).toThrow(
    /either a new or a saved/,
  );
});

it("rejects an orphan, missing recipient, unknown record and an unscoped reader", () => {
  const copy = () => agentGraph.parse(plan);
  const orphan = copy();
  orphan.agents[0].routes.pop();
  expect(() => agentProposal(orphan)).toThrow(/evidence input/);
  const missing = copy();
  missing.agents[0].routes[0].targets[0].agent = "ghost";
  expect(() => agentProposal(missing)).toThrow(/Unknown receiving agent/);
  const record = copy();
  record.agents[0].routes[0].record = "ghost";
  expect(() => agentProposal(record)).toThrow(/Define the record/);
  const broad = copy();
  broad.agents[0].allowedPages = [];
  expect(() => agentProposal(broad)).toThrow(/Scope page reads/);
});

it("rejects exclusive exits required together, including after another pair of agents", () => {
  const single = agentGraph.parse(plan);
  single.agents.pop();
  single.agents[0].routes[1].targets = [{ agent: "registrar", input: "other" }];
  expect(() => agentProposal(single)).toThrow(/mutually exclusive/);
  single.agents[0].routes[1].targets[0].input = "observation";
  expect(() => agentProposal(single)).not.toThrow();

  const branch = agentGraph.parse(plan);
  branch.agents[1].routes[0].targets = [{ agent: "combine", input: "first" }];
  branch.agents[2].routes[0].targets = [{ agent: "combine", input: "second" }];
  branch.agents.push(
    role("combine", "Inspect available records.", [
      send("record", "verified passage", "output", "result"),
    ]),
  );
  expect(() => agentProposal(branch)).toThrow(/mutually exclusive/);
  branch.agents[2].routes[0].targets[0].input = "first";
  expect(() => agentProposal(branch)).not.toThrow();
});

it("a lookup cannot be bypassed by connecting the same output directly to the same agent", () => {
  const team = agentGraph.parse(plan);
  team.agents[1].lookups = [
    { name: "find_terms", description: "Look up a term", input: "observation" },
  ];
  team.agents[0].routes[0].targets.push({
    agent: "registrar",
    input: "duplicate",
  });
  expect(() => agentProposal(team)).toThrow(/both a lookup and a plain input/);
  team.agents[0].routes[0].targets.pop();
  team.agents[1].lookups[0].input = "terms";
  team.inputs = [
    {
      name: "records",
      record,
      targets: [
        { agent: "registrar", input: "terms" },
        { agent: "registrar", input: "duplicate" },
      ],
    },
  ];
  expect(() => agentProposal(team)).toThrow(/both a lookup and a plain input/);
  team.inputs[0].targets.pop();
  expect(() => agentProposal(team)).not.toThrow();
  team.inputs.push({
    name: "other",
    record,
    targets: [{ agent: "registrar", input: "terms" }],
  });
  expect(() => agentProposal(team)).toThrow(/two values at once/);
});

it("independent sources can join on separate inputs but may not overwrite one port", () => {
  const parallel = agentGraph.parse(plan);
  parallel.agents[0].routes = [
    send("first", "first source", "exceptions", "left"),
  ];
  parallel.agents[1] = role(
    "reader",
    "Read a second source.",
    [send("second", "second source", "exceptions", "left")],
    true,
  );
  expect(() => agentProposal(parallel)).toThrow(/two values at once/);
  parallel.agents[1].routes[0].targets[0].input = "right";
  const graph = applyPatch(initial, agentProposal(parallel).changes);
  expect(agentHandoffProblems(graph)).toEqual([]);
  const second = graph.edges.find(
    (e) => e.from.node === "reader" && e.from.port === "second",
  )!;
  second.to.port = "left";
  expect(agentHandoffProblems(graph)).toEqual([
    expect.stringContaining("exceptions.left"),
  ]);
  const fan = agentGraph.parse(plan);
  fan.agents[0].routes = [
    {
      ...send("manual", "Both sources", "registrar", "observed"),
      targets: [
        { agent: "registrar", input: "observed" },
        { agent: "exceptions", input: "observed" },
      ],
    },
  ];
  expect(() => agentProposal(fan)).not.toThrow();
});

function reviewTeam(): AgentGraph {
  const source = (id: string) =>
    role(id, "Check the " + id + " for a signed entry.", [
      {
        name: "signed",
        when: "The entry is signed",
        record,
        targets: [
          { agent: "review", input: id, required: id !== "ledger" },
          { agent: "strict", input: id },
        ],
      },
    ]);
  return {
    ...plan,
    name: "Exhibit condition review",
    summary:
      "Check a signed report with optional corroboration and compare a two-source check.",
    inputs: ["report", "ledger"].map((agent) => ({
      name: agent,
      record,
      targets: [{ agent, input: "entry" }],
    })),
    agents: [
      source("report"),
      source("ledger"),
      role("review", "Review the signed report with any supporting entry.", [
        send("noted", "The report is signed", "output", "finding"),
      ]),
      role("strict", "Check both signatures.", [
        send("noted", "Both entries are signed", "output", "paired"),
      ]),
    ],
  };
}

it("alternative handoffs must agree on type and requiredness, cannot collide or make a lookup optional", () => {
  const team = reviewTeam();
  const [primary, secondary, reviewer] = team.agents;
  const route = secondary.routes[0];
  const variant = { ...structuredClone(route), name: "counterSigned" };
  secondary.routes.push(variant);
  // The sources can deliver together, but the two exits of one source cannot.
  const graph = applyPatch(initial, agentProposal(team).changes);
  expect(graph.nodes[2]).toMatchObject({
    revision: 4,
    config: {
      inputs: [
        { name: "report", required: true },
        { name: "ledger", required: false },
      ],
    },
  });
  expect(() => agentProposal(team, 3)).not.toThrow();
  delete variant.targets[0].required;
  expect(() => agentProposal(team)).toThrow(/agree on required/);
  variant.targets[0].required = true;
  expect(() => agentProposal(team)).toThrow(/agree on required/);
  variant.targets[0].required = false;
  variant.list = true;
  expect(() => agentProposal(team)).toThrow(/Different record types/);
  variant.list = false;
  primary.routes[0].targets.push({
    agent: "review",
    input: "ledger",
    required: false,
  });
  expect(() => agentProposal(team)).toThrow(/two values at once/);
  primary.routes[0].targets.pop();
  primary.routes[0].targets[0].required = false;
  expect(() => agentProposal(team)).toThrow(/required evidence input/);
  primary.routes[0].targets[0].required = true;
  reviewer.lookups = [
    { name: "find_note", input: "ledger", description: "Find a signed note" },
  ];
  expect(() => agentProposal(team)).toThrow(
    /lookup input and must be required/,
  );
  reviewer.lookups[0].input = "report";
  expect(() => agentProposal(team)).not.toThrow();
  reviewer.routes[0].targets[0].required = false;
  expect(() => agentProposal(team)).toThrow(/only on a receiving agent/);
  delete reviewer.routes[0].targets[0].required;
  team.inputs![0].targets[0].required = false;
  expect(() => agentProposal(team)).toThrow(
    /Supplied graph inputs are required/,
  );
});

it.each(["compose", "direct", "revise"])(
  "%s validation refuses a replacement that loses its reader scope",
  (mode) => {
    const previous = agentProposal(plan);
    const unsafe = structuredClone(previous);
    const first = unsafe.changes.find((c) => c.type === "addNode");
    if (first?.type !== "addNode" || first.node.kind !== "operation")
      throw Error("Missing source");
    first.node.config.allowedPages = [];
    const { problems } = validateProposal(
      {
        current: { definition: initial, revision: 0 },
        goal,
        library: [],
        catalog: new Map(),
        data: [],
        composingAgents: mode === "compose",
        previous: mode === "revise" ? previous : undefined,
        signal: new AbortController().signal,
        validate: () => [],
      },
      unsafe,
    );
    expect(problems).toContainEqual(
      expect.stringContaining("Scope page reads"),
    );
  },
);
