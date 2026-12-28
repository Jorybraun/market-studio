import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import type { planResearch } from "../../lib/agents/graph-builder/research";
import { Ingest } from "../../lib/ingest/store";
import { createMcpServer } from "../../lib/mcp/server";
import { Store } from "../../lib/store";
import { createOperationCatalog } from "../../lib/workflow-operations";
import { researchModelKey } from "../../lib/workflow-operations/dependencies";
import { researchModelRefs } from "../../lib/workflow-operations/models";
import { testDependencies } from "../../lib/workflow-test-data";
import { connect, statuses, workspace } from "./workspace";

const brief = {
  prefix: "advisers",
  name: "Acquisition advisers",
  industries: ["70229"],
  question: "Who searches for acquisition targets?",
  kind: "service_offering",
  supportingQuery: "UK acquisition advisers manual search",
  contraryQuery: "UK acquisition advisers automated matching",
  clues: ["identify acquisition targets"],
  against: ["automated matching"],
};

afterEach(() => vi.unstubAllEnvs());

async function setup() {
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", "http://127.0.0.1:4189");
  vi.stubEnv("STUDIO_TEST_DATA", "1");
  const file = workspace();
  const store = new Store(file);
  onTestFinished(() => store.db.close());
  const dependencies = testDependencies(store, new Ingest(store));
  const catalog = createOperationCatalog(dependencies);
  const session = connect(file, catalog);
  const mcp = createMcpServer(
    { ...session, catalog, dependencies, models: { missing: [] } },
    new AbortController().signal,
  );
  const client = new Client({ name: "research-test", version: "1" });
  const [near, far] = InMemoryTransport.createLinkedPair();
  await mcp.connect(far);
  await client.connect(near);
  onTestFinished(async () => {
    await client.close();
    await mcp.close();
  });
  async function call(name: string, args: Record<string, unknown>) {
    const response = await client.callTool({ name, arguments: args });
    const [{ text }] = response.content as { text: string }[];
    if (response.isError) throw Error(text);
    return JSON.parse(text);
  }
  return { ...session, call, dependencies };
}

test("research proposals reject ambiguous briefs and never overwrite saved graphs", async () => {
  const { call, storage } = await setup();
  await expect(
    call("plan_research", {
      ...brief,
      contraryQuery: "  UK ACQUISITION advisers   manual search ",
    }),
  ).rejects.toThrow("distinct search");
  await expect(
    call("plan_research", { ...brief, against: brief.clues }),
  ).rejects.toThrow("counterevidence");
  await expect(
    call("plan_research", {
      ...brief,
      against: ["not identify acquisition targets"],
    }),
  ).rejects.toThrow("counterevidence");
  await expect(
    call("plan_research", { ...brief, industries: ["nope"] }),
  ).rejects.toThrow();
  const plan = await call("plan_research", {
    ...brief,
    kind: "workflow_step",
    industries: ["10520"],
    maxPerIndustry: 10,
  });
  expect(plan.definitions[1].nodes[0].config).toEqual({ maxPerIndustry: 10 });
  expect(plan.definitions[2].nodes[1].config).toMatchObject({
    kind: "workflow_step",
    passages: "matching",
    maxReads: 1,
  });
  expect(plan.definitions[3].nodes[0].config.industries).toEqual(["10520"]);
  await call("save_graph", {
    definition: plan.definitions[0],
    baseRevision: 0,
  });
  await expect(call("plan_research", brief)).rejects.toThrow(
    "Graph ID already in use",
  );
  expect(await storage.graphs()).toHaveLength(1);
  expect(await storage.runs()).toEqual([]);
});

test("a brief becomes pinned graphs, a reviewed packet, an offline replay and labelled verdicts through MCP", async () => {
  const session = await setup();
  const { call, workflow, storage, dependencies } = session;
  const search = vi.spyOn(dependencies, "searchRegister");
  const plan: ReturnType<typeof planResearch> = await call(
    "plan_research",
    brief,
  );
  expect(plan.root).toBe("advisers-review");
  expect(plan.definitions.map((g) => g.id)).toEqual([
    "advisers-sources",
    "advisers-companies",
    "advisers-read",
    plan.root,
  ]);
  expect(await storage.graphs()).toEqual([]);
  for (const definition of plan.definitions) {
    expect((await call("check_graph", { definition })).issues).toEqual([]);
    await call("save_graph", { definition, baseRevision: 0 });
  }
  const ref = { graph: plan.root, revision: 1 };
  const readiness = await call("preflight_graph", ref);
  expect(readiness.requiredGrants).toEqual(plan.requiredGrants);
  expect(readiness.checks).toHaveLength(4);
  for (const check of readiness.checks)
    expect(check).toMatchObject({ issues: [], missingDependencies: [] });
  const request = {
    ...ref,
    inputs: {},
    event: { id: "pilot", type: "research.requested" },
  };
  await expect(workflow.start(request)).rejects.toThrow("Grant first");
  expect(search).not.toHaveBeenCalled();
  const { id } = await workflow.start({
    ...request,
    grants: plan.requiredGrants.map((id) => ({ id, budgetMicros: 1_000_000 })),
  });
  const labels = {
    run: id,
    kind: brief.kind,
    labels: [
      { accountId: "GB:00000001", expected: "supported" },
      { accountId: "GB:00000002", expected: "contradicted" },
      { accountId: "GB:00000003", expected: "unknown" },
    ],
  };
  await expect(call("evaluate_research", labels)).rejects.toThrow(
    "must be complete",
  );
  const worksheet = { run: id, kind: brief.kind };
  await expect(call("plan_research_eval", worksheet)).rejects.toThrow(
    "must be complete",
  );
  const visited: string[] = [];
  for (let i = 0; i < 4; i++) {
    await session.drain();
    const run = (await storage.run(id))!;
    if (run.status !== "held") break;
    const hold = (await storage.holds(id)).find((h) => !h.decision)!;
    const path = hold.path.join("/");
    visited.push(path);
    expect(["find/check", "review"]).toContain(path);
    await storage.decide(hold.id, {
      choice: path === "review" ? "approved" : "linkExactNumbers",
      note: "Checked fictional evidence",
      by: "Reviewer",
    });
  }
  const run = (await storage.run(id))!;
  expect({ status: run.status, error: run.error }).toEqual({
    status: "complete",
    error: null,
  });
  expect(visited).toContain("review");
  expect(run.outputs).toMatchObject({
    insufficient: {
      companies: 3,
      known: 1,
      unknown: 2,
      results: { matching: 1 },
    },
    approved: { companies: expect.any(Array) },
  });
  expect(await statuses(session, id)).toMatchObject({
    "research/item:GB:00000001/verify": "complete",
    // Birch has an authentic page, but only about statutory accounting.
    "research/item:GB:00000002/verify": "skipped",
    "research/item:GB:00000003/verify": "skipped",
  });
  expect(await call("evaluate_research", labels)).toMatchObject({
    coverage: { labelled: 3, supported: 1, unknown: 2 },
    differences: [
      {
        accountId: "GB:00000002",
        expected: "contradicted",
        observed: "unknown",
      },
    ],
    wrongIds: [],
    precision: { numerator: 1, denominator: 1, value: 1 },
    recall: { numerator: 1, denominator: 1, value: 1 },
  });
  const count = search.mock.calls.length;
  const planForReviewer = await call("plan_research_eval", worksheet);
  expect(planForReviewer.coverage).toMatchObject({
    proposals: 1,
    selected: 1,
    evidenceGaps: 0,
    companies: 3,
    withoutProposal: 2,
  });
  expect(planForReviewer.cards).toMatchObject([
    {
      accountId: "GB:00000001",
      company: "Alder Search",
      quote: "We identify acquisition targets for corporate buyers.",
      expected: null,
    },
  ]);
  expect(JSON.stringify(planForReviewer.cards)).not.toMatch(
    /Checked fictional evidence|verdict|supported|entailed|readerVersion|verifierVersion|probabilities/,
  );
  expect(await call("plan_research_eval", worksheet)).toEqual(planForReviewer);
  await expect(
    call("plan_research_eval", { ...worksheet, limit: 21 }),
  ).rejects.toThrow();
  expect(count).toBeGreaterThan(0);
  expect(await workflow.replay(id)).toMatchObject({
    status: "same",
    changes: [],
    missing: [],
  });
  expect(search).toHaveBeenCalledTimes(count);
});

test("review cards include abstentions, withhold decisions and keep missing evidence visible", async () => {
  const session = await setup();
  const { call, storage, dependencies } = session;
  const verifier = dependencies.researchModels!.get(
    researchModelKey(researchModelRefs.verifier, brief.kind),
  )!;
  const check = vi.spyOn(verifier, "complete").mockResolvedValue(
    JSON.stringify({
      verdict: "unknown",
      reason: "insufficient_context",
      passage: null,
      probabilities: { supported: 0.1, contradicted: 0.1, unknown: 0.8 },
    }),
  );
  const plan = await call("plan_research", {
    ...brief,
    clues: ["identify acquisition targets", "statutory accounts"],
  });
  for (const definition of plan.definitions)
    await call("save_graph", { baseRevision: 0, definition });
  const { id } = await session.workflow.start({
    graph: plan.root,
    revision: 1,
    inputs: {},
    event: { id: "blind", type: "research.requested" },
    grants: plan.requiredGrants.map((id: string) => ({
      id,
      budgetMicros: 1_000_000,
    })),
  });
  for (let i = 0; i < 4; i++) {
    await session.drain();
    const hold = (await storage.holds(id)).find((h) => !h.decision);
    if (!hold) break;
    await storage.decide(hold.id, {
      choice:
        hold.path.at(-1) === "review" ? "needsResearch" : "linkExactNumbers",
      note: "Confidential review",
      by: "Reviewer",
    });
  }
  expect(check).toHaveBeenCalledTimes(2);
  const ref = { run: id, kind: brief.kind };
  const full = await call("plan_research_eval", ref);
  expect(full.coverage).toMatchObject({
    companies: 3,
    withoutProposal: 1,
    proposals: 2,
    fixture: 2,
    live: 0,
    evidenceGaps: 0,
  });
  expect(full.cards).toHaveLength(2);
  expect(JSON.stringify(full.cards)).not.toMatch(
    /insufficient_context|verdict|probabilities|Confidential review|needsResearch/,
  );
  const first = await call("plan_research_eval", { ...ref, limit: 1 });
  expect(first.cards).toEqual(full.cards.slice(0, 1));
  expect(first.coverage.omitted).toBe(1);
  vi.spyOn(dependencies.ingest!, "detail").mockImplementation(() => {
    throw Error("Private error");
  });
  const unavailable = await call("plan_research_eval", ref);
  expect(unavailable.cards).toEqual([]);
  expect(unavailable.coverage.evidenceGaps).toBe(2);
  expect(JSON.stringify(unavailable)).not.toContain("Private error");
  expect(check).toHaveBeenCalledTimes(2);
});
