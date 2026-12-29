import { buildGraph } from "../../lib/agents/graph-builder";
import { applyPatch } from "../../lib/agents/graph-builder/patch";
import { mockModel } from "eve/evals";
import { expect, it, vi } from "vitest";
import {
  agentProposal,
  agentHandoffProblems,
  agentGraph,
  type AgentGraph,
} from "../../lib/agents/graph-builder/agent-graph";
import type { Proposal } from "../../app/components/graph-studio/model";
import { handle } from "../../lib/workflow-api";
import {
  createOperationCatalog,
  type AgentModel,
} from "../../lib/workflow-operations";
import { graph } from "./fixture";
import {
  connect,
  save,
  start,
  statuses,
  summary,
  workspace,
} from "./workspace";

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
async function trial(passage: string) {
  const dispatched: string[] = [];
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
      mockModel(({ lastUserMessage, toolResults }) => {
        const task = JSON.parse(lastUserMessage!);
        dispatched.push(task.goal);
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
        return call("answer", {
          output: text === manual ? "manual" : "imported",
          value: {
            reason: { value: text, evidence: [{ ...source, quote: text }] },
          },
        });
      }),
  };
  const dependencies = {
    readPage: page,
    agentModels: new Map([[model, reader]]),
  };
  const stored: AgentGraph["data"] = [];
  const catalog = createOperationCatalog({
    ...dependencies,
    findData: (id, rev) =>
      rev === 1 ? stored.find((d) => d.id === id) : undefined,
  });
  const file = workspace();
  const s = connect(file, catalog);
  const models = {
    missing: [],
    graphBuilderModel: () =>
      mockModel(({ tools, toolResults }) => {
        expect(tools.map((t) => t.name)).toContain("compose_agent_graph");
        if (!toolResults.length) return call("inspect_workflow", {});
        if (toolResults.length === 1) return call("compose_agent_graph", plan);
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
  expect(await s.storage.graphs()).toEqual([]);
  expect(page).not.toHaveBeenCalled();
  for (const data of proposal.proposal.data) {
    await s.storage.saveData(data, 0);
    stored.push(data);
  }
  const ref = await save(s, proposal.preview);
  const run = await start(s, ref, {}, [
    { id: "source.read", budgetMicros: 0 },
    { id: "model.call", budgetMicros: 500000 },
  ]);
  const result = await summary(s, run);
  expect(result.status, JSON.stringify(result.error)).toBe("complete");
  const turns = dispatched.length;
  const restart = connect(file, catalog);
  expect(await restart.workflow.replay(run)).toMatchObject({ status: "same" });
  expect(dispatched).toHaveLength(turns);
  expect(page).toHaveBeenCalledTimes(1);
  return {
    dispatched,
    definition: proposal.preview,
    outputs: result.outputs,
    states: await statuses(s, run),
  };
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
