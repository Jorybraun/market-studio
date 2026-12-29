import {
  CompiledStateGraph,
  getConfig,
  StateGraph,
} from "@langchain/langgraph";
import { buildGraph } from "../../lib/agents/graph-builder";
import { applyPatch } from "../../lib/agents/graph-builder/patch";
import { mockModel } from "eve/evals";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  agentProposal,
  agentHandoffProblems,
  agentGraph,
  type AgentGraph,
} from "../../lib/agents/graph-builder/agent-graph";
import {
  place,
  teamCanvas,
  type Proposal,
} from "../../app/components/graph-studio/model";
import { handle } from "../../lib/workflow-api";
import {
  createOperationCatalog,
  type AgentModel,
} from "../../lib/workflow-operations";
import { evaluateRunRoutes } from "../../lib/workflow/run-inspection";
import { graph } from "./fixture";
import { connect, save, statuses, summary, workspace } from "./workspace";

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
const call = (name: string, input: Record<string, unknown>) => ({
  toolCalls: [{ name, input }],
});
const initial = graph("blank", {}, {}, [], []);
const manual = "The registrar rekeys each received loan form.";
const contrary =
  "The ledger imports each form automatically. There is no rekeying.";

// Real framework turns with a scripted planner and scripted readers. The
// branch is chosen from a tool result, never from the operator's question.
async function trial(
  passage: string,
  lookup = false,
  supplied?: "direct" | "compose" | "saved",
) {
  const design = agentGraph.parse(plan);
  if (supplied) {
    design.inputs = [
      {
        name: "evidence",
        record,
        list: true,
        targets: [{ agent: "intake", input: "terms" }],
      },
    ];
    const first = design.agents[0];
    first.tools = [];
    first.allowedPages = [];
    first.lookups = [
      {
        name: "find_terms",
        description: "Check supplied terms for the form",
        input: "terms",
      },
    ];
  }
  if (lookup) {
    design.agents[0].routes[0].list = true;
    design.agents[1].lookups = [
      {
        name: "find_receipt",
        description: "Search the cited receipt observations",
        input: "observation",
      },
    ];
  }
  const dispatched: string[] = [];
  const tasks: unknown[] = [];
  const page = vi.fn(async () => ({ url, text: passage }));
  const reader: AgentModel = {
    version: {
      model,
      revision: 1,
      maxInputBytes: 120000,
      maxOutputTokens: 1000,
      timeoutMs: 10000,
      price: { input: 0.1, output: 0.1 },
    },
    worstCost: () => 0,
    complete: async () => {
      throw Error("Legacy model called");
    },
    languageModel: () =>
      mockModel(({ lastUserMessage, toolResults, tools }) => {
        const task = JSON.parse(lastUserMessage!);
        dispatched.push(task.goal);
        tasks.push(getConfig()?.metadata?.langgraph_node);
        const names = tools.map((t) => t.name);
        if (supplied) {
          expect(names).not.toContain("read-page");
          expect(names).not.toContain("search-companies-house");
          if (task.goal === goal) {
            expect(names).toContain("find_terms");
            expect(task.inputs).toEqual({});
            expect(lastUserMessage).not.toContain(manual);
            expect(lastUserMessage).not.toContain(contrary);
            if (!toolResults.length)
              return call("find_terms", { query: "form" });
            const result = toolResults[0].output as {
              matches: { value: string; evidence: unknown[] }[];
            };
            if (!result.matches.length)
              return call("unanswered", { reason: "No cited form procedure." });
            const { value, evidence } = result.matches[0];
            return call("answer", {
              output: value === manual ? "manual" : "imported",
              value: { reason: { value, evidence } },
            });
          }
          expect(names).not.toContain("find_terms");
        }
        if (lookup && task.goal === design.agents[1].goal) {
          expect(names).toContain("find_receipt");
          expect(task.inputs).toEqual({});
          expect(lastUserMessage).not.toContain(manual);
          if (!toolResults.length)
            return call("find_receipt", { query: "rekeys" });
          const result = toolResults[0].output as {
            matches: { value: string; evidence: unknown[] }[];
          };
          expect(result.matches).toHaveLength(1);
          const { value, evidence } = result.matches[0];
          expect(value).toBe(manual);
          return call("answer", {
            output: "review",
            value: { reason: { value, evidence } },
          });
        }
        expect(names).not.toContain("find_receipt");
        if (task.inputs.observation)
          return call("answer", {
            output: "review",
            value: task.inputs.observation,
          });
        if (!toolResults.length) return call("read-page", { url });
        const {
          documents: [{ text, ...source }],
        } = toolResults[0].output as { documents: { text: string }[] };
        if (text !== manual && text !== contrary)
          return call("unanswered", {
            reason: "No supported handoff. Obtain the dated loan procedure.",
          });
        const observation = {
          reason: { value: text, evidence: [{ ...source, quote: text }] },
        };
        return call("answer", {
          output: text === manual ? "manual" : "imported",
          value:
            lookup && text === manual
              ? [{ key: "receipt-1", value: observation }]
              : observation,
        });
      }),
  };
  const dependencies = {
    readPage: page,
    agentModels: new Map([[model, reader]]),
  };
  const file = workspace();
  const records = connect(file, createOperationCatalog());
  const catalog = createOperationCatalog({
    ...dependencies,
    findData: (id, rev) => records.storage.data(id, rev),
  });
  const s = connect(file, catalog);
  if (supplied === "saved") {
    const [definition] = design.data;
    const incompatible = {
      ...definition,
      fields: Array.from({ length: 40 }, (_, i) => ({
        ...definition.fields[0],
        name: "other" + i,
        description: "界".repeat(500),
      })),
    };
    await s.storage.saveData(incompatible, 0);
    await s.storage.saveData(definition, 1);
    await s.storage.saveData(incompatible, 2);
    design.data = [];
    design.inputs![0].recordRevision = 2;
    for (const a of design.agents)
      for (const route of a.routes) route.recordRevision = 2;
  }
  const models = {
    missing: [],
    graphBuilderModel: () =>
      mockModel(({ tools, toolResults }) => {
        expect(tools.map((t) => t.name)).toContain("compose_agent_graph");
        if (!toolResults.length) return call("inspect_workflow", {});
        if (supplied === "saved") {
          if (toolResults.length === 1) return call("list_capabilities", {});
          if (toolResults.length === 2) {
            expect(
              Buffer.byteLength(JSON.stringify(toolResults[1].output)),
            ).toBeLessThanOrEqual(64_000);
            expect(toolResults[1].output).toMatchObject({
              schemaSummaries: true,
              data: [
                { revision: 1, definition: { id: record, fieldCount: 40 } },
                { revision: 2, definition: { id: record, fieldCount: 1 } },
                { revision: 3 },
              ],
            });
            return call("list_capabilities", {
              record: { id: record, revision: 1 },
            });
          }
          if (toolResults.length === 3) {
            expect(toolResults[2].output).toMatchObject({
              revision: 1,
              fieldCount: 40,
              next: 12,
            });
            return call("list_capabilities", {
              record: { id: record, revision: 1 },
              offset: 12,
            });
          }
          if (toolResults.length === 4) {
            expect(toolResults[3].output).toMatchObject({
              revision: 1,
              definition: {
                fields: expect.arrayContaining([
                  expect.objectContaining({ name: "other12" }),
                ]),
              },
              offset: 12,
              next: 24,
            });
            return call("list_capabilities", {
              record: { id: record, revision: 2 },
            });
          }
          if (toolResults.length === 5) {
            expect(toolResults[4].output).toMatchObject({
              revision: 2,
              definition: plan.data[0],
              next: null,
            });
            return call("compose_agent_graph", design);
          }
        }
        if (toolResults.length === 1)
          return supplied === "direct"
            ? call("validate_workflow", agentProposal(design))
            : call("compose_agent_graph", design);
        const result = toolResults.at(-1)!.output as {
          proposal?: Record<string, unknown>;
          draft?: string;
        };
        if (result.proposal) return call("validate_workflow", result.proposal);
        if (result.draft)
          return call("propose_workflow", { draft: result.draft });
        throw Error(JSON.stringify(result));
      }),
  };
  const proposal = (await handle(
    { ...s, dependencies, catalog, models },
    {
      op: "propose",
      definition: initial,
      layout: {},
      goal,
      workspace: crypto.randomUUID(),
    },
    new AbortController().signal,
  )) as Proposal;
  expect(proposal.marketReview?.roles).toHaveLength(3);
  if (lookup)
    expect(proposal.marketReview?.roles[1].lookups).toEqual(
      design.agents[1].lookups,
    );
  expect(await s.storage.graphs()).toEqual([]);
  expect(page).not.toHaveBeenCalled();
  if (supplied === "saved") expect(proposal.proposal.data).toEqual([]);
  for (const data of proposal.proposal.data) await s.storage.saveData(data, 0);
  const ref = await save(s, proposal.preview);
  async function execute(currentPassage: string) {
    const before = dispatched.length;
    const suppliedRecords = [
      {
        key: "row-1",
        value: {
          reason: {
            value: currentPassage,
            evidence: [
              {
                source: "Fictional terms",
                url,
                observedAt: "2026-01-02",
                quote: currentPassage,
              },
            ],
          },
        },
      },
    ];
    const { id: run } = await s.workflow.start({
      ...ref,
      event: { id: crypto.randomUUID(), type: "test.requested" },
      asOf: "2026-01-02T03:04:05.000Z",
      seed: "fixture",
      inputs: supplied ? { evidence: suppliedRecords } : {},
      grants: [
        ...(supplied ? [] : [{ id: "source.read", budgetMicros: 0 }]),
        { id: "model.call", budgetMicros: 500000 },
      ],
    });
    await s.drain();
    const result = await summary(s, run);
    expect(result.status, JSON.stringify(result.error)).toBe("complete");
    const turns = dispatched.length;
    const restart = connect(file, catalog);
    expect(await restart.workflow.replay(run)).toMatchObject({
      status: "same",
    });
    expect(dispatched).toHaveLength(turns);
    expect(page).toHaveBeenCalledTimes(supplied ? 0 : 1);
    return {
      dispatched: dispatched.slice(before),
      tasks: tasks.slice(before),
      definition: proposal.preview,
      outputs: result.outputs,
      states: await statuses(s, run),
    };
  }
  return { ...(await execute(passage)), repeatWith: execute };
}
it("the same approved agent graph delegates to different readers, skips the other and stops without evidence", async () => {
  const a = await trial(manual),
    b = await trial(contrary),
    c = await trial("Loan office opening hours.");
  expect(a.definition).toEqual(b.definition);
  expect(b.definition).toEqual(c.definition);
  expect(a.outputs).toMatchObject({
    manual: { reason: { evidence: [{ quote: manual }] } },
  });
  expect(b.outputs).toMatchObject({
    automation: { reason: { evidence: [{ quote: contrary }] } },
  });
  expect(c.outputs).toMatchObject({
    unanswered1: { reason: expect.stringContaining("dated loan procedure") },
  });
  expect(a.states).toMatchObject({
    registrar: "complete",
    exceptions: "skipped",
  });
  expect(b.states).toMatchObject({
    registrar: "skipped",
    exceptions: "complete",
  });
  expect(c.states).toMatchObject({
    registrar: "skipped",
    exceptions: "skipped",
  });
  expect(a.dispatched).toEqual([goal, goal, plan.agents[1].goal]);
  expect(b.dispatched).toEqual([goal, goal, plan.agents[2].goal]);
  expect(c.dispatched).toEqual([goal, goal]);
});
it("LangGraph schedules distinct Eve peers on supporting, contrary and missing evidence for a single saved revision", async () => {
  const builds = vi.spyOn(StateGraph.prototype, "compile");
  onTestFinished(() => builds.mockRestore());
  const first = await trial(manual, false, "compose");
  const compiled = builds.mock.results[0].value;
  expect(compiled).toBeInstanceOf(CompiledStateGraph);
  const actual = await compiled.getGraphAsync();
  expect(Object.keys(actual.nodes)).toEqual(
    expect.arrayContaining(["intake", "registrar", "exceptions"]),
  );
  for (const target of ["registrar", "exceptions"]) {
    expect(actual.edges).toContainEqual(
      expect.objectContaining({ source: "intake", target, conditional: true }),
    );
  }
  const other = await first.repeatWith(contrary);
  const gap = await first.repeatWith("The museum is open on Saturdays.");
  // The real LangGraph task context is captured inside each synthetic
  // model turn. No second-stage model is invoked merely to record a skip.
  expect(first.tasks).toEqual(["intake", "intake", "registrar"]);
  expect(other.tasks).toEqual(["intake", "intake", "exceptions"]);
  expect(gap.tasks).toEqual(["intake", "intake"]);
  expect(first.outputs).toHaveProperty("manual");
  expect(other.outputs).toHaveProperty("automation");
  expect(gap.outputs).toHaveProperty("unanswered1");
  expect(gap.states).toMatchObject({
    registrar: "skipped",
    exceptions: "skipped",
  });
});

it("Eve assigns a named lookup only to the receiving agent and replays the cited list handoff", async () => {
  const result = await trial(manual, true);
  expect(result.dispatched).toEqual([
    goal,
    goal,
    plan.agents[1].goal,
    plan.agents[1].goal,
  ]);
  expect(result.outputs).toMatchObject({
    manual: { reason: { value: manual, evidence: [{ quote: manual }] } },
  });
  expect(result.definition.nodes[1]).toMatchObject({
    revision: 4,
    config: {
      inputs: [{ name: "observation", type: "Item<data:observation@1>[]" }],
      lookups: [{ name: "find_receipt", input: "observation" }],
    },
  });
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

it("both authoring paths can start at supplied typed records and use a named lookup without web access", async () => {
  const first = await trial(manual, false, "direct");
  const authored = await trial(manual, false, "compose");
  expect(first.definition).toEqual(authored.definition);
  // Keep the same database, saved revision, roles, grants and model.
  const next = await first.repeatWith(contrary);
  const empty = await first.repeatWith("Gallery opening times.");
  expect(first.dispatched).toEqual([goal, goal, plan.agents[1].goal]);
  expect(next.dispatched).toEqual([goal, goal, plan.agents[2].goal]);
  expect(empty.dispatched).toEqual([goal, goal]);
  expect(teamCanvas(first.definition)).toBe(true);
  const layout = place(first.definition, {});
  expect(layout.input.x).toBeLessThan(layout.intake.x);
  expect(first.definition.inputs).toEqual({
    evidence: { type: "Item<data:observation@1>[]", required: true },
  });
  expect(first.states).toMatchObject({
    registrar: "complete",
    exceptions: "skipped",
  });
  expect(next.states).toMatchObject({
    registrar: "skipped",
    exceptions: "complete",
  });
  expect(empty.states).toMatchObject({
    registrar: "skipped",
    exceptions: "skipped",
  });
  expect(empty.outputs).toMatchObject({
    unanswered1: { reason: "No cited form procedure." },
  });
  expect(first.outputs).toMatchObject({
    manual: { reason: { evidence: [{ quote: manual }] } },
  });
});

it("Eve composes a lookup team with a saved record revision across supporting, contrary and missing inputs", async () => {
  const result = await trial(manual, false, "saved");
  expect(result.definition.inputs.evidence.type).toBe(
    "Item<data:observation@2>[]",
  );
  expect(result.definition.outputs.manual.type).toBe("data:observation@2");
  expect(result.definition.nodes[1]).toMatchObject({
    config: { inputs: [{ name: "observation", type: "data:observation@2" }] },
  });
  expect(result.outputs).toMatchObject({
    manual: { reason: { value: manual } },
  });
  const opposite = await result.repeatWith(contrary);
  expect(opposite.states).toMatchObject({
    registrar: "skipped",
    exceptions: "complete",
  });
  expect(opposite.outputs).toMatchObject({
    automation: { reason: { value: contrary } },
  });
  const missing = await result.repeatWith("Opening hours only.");
  expect(missing.states).toMatchObject({
    registrar: "skipped",
    exceptions: "skipped",
  });
  expect(missing.outputs).toHaveProperty("unanswered1");
});

it("Eve can mix new and pinned records but cannot silently rebind a saved contract", () => {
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

it("Eve checks optional corroboration, strict corroboration and missing primary evidence on one pinned team", async () => {
  const design = reviewTeam();
  const turns: {
    task: string;
    inputs: Record<string, unknown>;
  }[] = [];
  // Synthetic planner and cards use Eve's native tool protocol. Only the
  // provided source value changes between runs. No source grants or network.
  const adapter: AgentModel = {
    version: {
      model,
      revision: 1,
      maxInputBytes: 120000,
      maxOutputTokens: 1000,
      timeoutMs: 10000,
      price: { input: 0.1, output: 0.1 },
    },
    worstCost: () => 0,
    complete: async () => {
      throw Error("Legacy model dispatched");
    },
    languageModel: () =>
      mockModel(({ lastUserMessage }) => {
        const task = JSON.parse(lastUserMessage!);
        turns.push(task);
        const { entry, report } = task.inputs;
        if (entry && entry.reason.value !== "Signed")
          return call("unanswered", {
            reason: "No signature supplied. Request the signed entry.",
          });
        return call("answer", {
          output: task.outputs[0].name,
          value: entry ?? report,
        });
      }),
  };
  const file = workspace();
  const records = connect(file, createOperationCatalog());
  const dependencies = {
    agentModels: new Map([[model, adapter]]),
    findData: (id: string, rev: number) => records.storage.data(id, rev),
  };
  const catalog = createOperationCatalog(dependencies);
  const options = { dependencies: { data: "test" as const } };
  const s = connect(file, catalog, options);
  const proposal = (await handle(
    {
      ...s,
      catalog,
      dependencies,
      models: {
        missing: [],
        graphBuilderModel: () =>
          mockModel(({ toolResults }) => {
            if (!toolResults.length) return call("inspect_workflow", {});
            if (toolResults.length === 1)
              return call("compose_agent_graph", design);
            const last = toolResults.at(-1)!.output as {
              proposal?: Record<string, unknown>;
              draft?: string;
            };
            if (last.proposal) return call("validate_workflow", last.proposal);
            if (last.draft)
              return call("propose_workflow", { draft: last.draft });
            throw Error(JSON.stringify(last));
          }),
      },
    },
    {
      op: "propose",
      workspace: crypto.randomUUID(),
      definition: initial,
      layout: {},
      goal: design.summary,
    },
    new AbortController().signal,
  )) as Proposal;
  expect(turns).toEqual([]);
  for (const data of proposal.proposal.data) await s.storage.saveData(data, 0);
  const ref = await save(s, proposal.preview);
  expect(await s.workflow.grantsFor(ref)).toEqual(["model.call"]);
  const entry = (source: string, signed: boolean) => {
    const value = signed ? "Signed" : "Signature unknown";
    return {
      reason: {
        value,
        evidence: [
          { source, url: null, observedAt: "2026-01-02", quote: value },
        ],
      },
    };
  };
  const run = async (report: boolean, ledger: boolean) => {
    turns.length = 0;
    const inputs = {
      report: entry("Inspection", report),
      ledger: entry("Log", ledger),
    };
    const { id } = await s.workflow.start({
      ...ref,
      event: { id: crypto.randomUUID(), type: "review" },
      inputs,
      grants: [{ id: "model.call", budgetMicros: 500000 }],
    });
    await s.drain();
    const result = await summary(s, id);
    expect(result.status, JSON.stringify(result.error)).toBe("complete");
    const count = turns.length;
    expect(
      await connect(file, catalog, options).workflow.replay(id),
    ).toMatchObject({ status: "same" });
    expect(turns).toHaveLength(count);
    return {
      run: id,
      outputs: result.outputs,
      views: turns.filter((turn) => !Object.hasOwn(turn.inputs, "entry")),
    };
  };
  const both = await run(true, true);
  expect(both.views).toHaveLength(2);
  for (const view of both.views)
    expect(view.inputs).toEqual({
      report: entry("Inspection", true),
      ledger: entry("Log", true),
    });
  const one = await run(true, false);
  expect(one.views).toHaveLength(1);
  expect(one.views[0].inputs).toEqual({ report: entry("Inspection", true) });
  expect(one.views[0].task).toContain("A missing handoff is unknown");
  expect(one.outputs).toMatchObject({ finding: entry("Inspection", true) });
  expect(one.outputs).not.toHaveProperty("paired");
  const missing = await run(false, true);
  expect(missing.views).toEqual([]);
  expect(missing.outputs).not.toHaveProperty("finding");
  const check = (card: string, port: string | null) => ({
    path: [card],
    expected: [{ status: port ? "complete" : "skipped", port, invocations: 1 }],
  });
  const score = await evaluateRunRoutes(s.storage, {
    cases: [
      {
        run: both.run,
        checks: [check("review", "noted"), check("strict", "noted")],
      },
      {
        run: one.run,
        checks: [
          check("ledger", "unanswered"),
          check("review", "noted"),
          check("strict", null),
        ],
      },
      {
        run: missing.run,
        checks: [
          check("report", "unanswered"),
          check("review", null),
          check("strict", null),
        ],
      },
    ],
  });
  expect(score).toMatchObject({
    revision: 1,
    evidence: "Synthetic conformance",
    totals: { matched: 8, total: 8 },
  });
  turns.length = 0;
  const capped = await s.workflow.start({
    ...ref,
    event: { id: "no-budget", type: "review" },
    inputs: { report: entry("Inspection", true), ledger: entry("Log", true) },
    grants: [{ id: "model.call", budgetMicros: 0 }],
  });
  await s.drain();
  expect(turns).toHaveLength(0);
  expect(await summary(s, capped.id)).toMatchObject({
    status: "blocked",
    error: expect.stringContaining("budget"),
  });
  expect(await s.storage.effects(capped.id)).toEqual([]);
});

it.each(["compose", "direct", "revise"])(
  "%s validates the actual replacement rather than relying on earlier agent scope",
  async (mode) => {
    const prior = agentProposal(plan);
    const unsafe = structuredClone(prior);
    const first = unsafe.changes.find((c) => c.type === "addNode");
    if (first?.type !== "addNode" || first.node.kind !== "operation")
      throw Error("Missing source");
    first.node.config.allowedPages = [];
    const outcome = await buildGraph(
      {
        current: { definition: initial, revision: 0 },
        goal,
        library: [],
        catalog: new Map(),
        data: [],
        previous: mode === "revise" ? prior : undefined,
        signal: new AbortController().signal,
        validate: () => [],
      },
      () =>
        mockModel(({ toolResults }) => {
          if (!toolResults.length) {
            if (mode === "compose") return call("compose_agent_graph", plan);
            if (mode === "revise")
              return call("inspect_workflow", { previous: true });
          }
          if (toolResults.at(-1)?.name === "validate_workflow")
            return "Stopped";
          return call("validate_workflow", unsafe);
        }),
    );
    expect(outcome).toMatchObject({
      status: "rejected",
      problems: expect.arrayContaining([
        expect.stringContaining("Scope page reads"),
      ]),
    });
  },
);
