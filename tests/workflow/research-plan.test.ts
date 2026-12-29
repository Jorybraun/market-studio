import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import type { planResearch } from "../../lib/agents/graph-builder/research";
import { Ingest } from "../../lib/ingest/store";
import { createMcpServer } from "../../lib/mcp/server";
import { Store } from "../../lib/store";
import { handle } from "../../lib/workflow-api";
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

test("a planning-only enrichment study revises a weak identity check, stops at the cap and replays without calls", async () => {
  const { call, workflow, storage, drain, dependencies, server } =
    await setup();
  const designer = vi.spyOn(
    dependencies.agentModels!.get(researchModelRefs.reader)!,
    "complete",
  );
  const critic = vi.spyOn(
    dependencies.agentModels!.get(researchModelRefs.verifier)!,
    "complete",
  );
  const before = designer.mock.calls.length;
  const read = vi.spyOn(dependencies, "readPage");
  const study = await call("plan_enrichment", {
    prefix: "marine",
    market: "Marine equipment suppliers",
    goal: "How could we identify the owner of warranty returns?",
  });
  expect(study.requiredGrants).toEqual(["model.call"]);
  expect(
    study.definitions[0].nodes.map((n: { operation: string }) => n.operation),
  ).toEqual(["design-enrichment-test", "challenge-enrichment-test"]);
  expect(designer.mock.calls.length).toBe(before);
  for (const definition of study.definitions)
    await call("save_graph", { definition, baseRevision: 0 });
  const request = {
    graph: study.root,
    revision: 1,
    inputs: {},
    event: { id: "plan", type: "plan.requested" },
  };
  await expect(workflow.start({ ...request, grants: [] })).rejects.toThrow(
    /grant/i,
  );
  const { id } = await workflow.start({
    ...request,
    grants: [{ id: "model.call", budgetMicros: 1_000_000 }],
  });
  await drain();
  const run = await storage.run(id);
  expect({ status: run?.status, error: run?.error }).toEqual({
    status: "complete",
    error: null,
  });
  const expected = {
    cohort: null,
    coverage: [],
    stop: "finished",
    history: [
      { review: { verdict: "revise" } },
      {
        proposal: {
          identityCheck: expect.stringContaining("registration number"),
        },
        review: { verdict: "shortlist" },
      },
      {
        proposal: { kind: "service_offering" },
        review: { verdict: "shortlist" },
      },
    ],
  };
  expect(run?.outputs?.experiments).toMatchObject(expected);
  expect(
    await handle(
      server,
      { op: "snapshot", run: id, workspace: crypto.randomUUID() },
      new AbortController().signal,
    ),
  ).toMatchObject({ experiments: expected });
  expect(critic).toHaveBeenCalledTimes(3);
  expect(read).not.toHaveBeenCalled();
  designer.mockClear();
  critic.mockClear();
  expect(await workflow.replay(id)).toMatchObject({ status: "same" });
  expect(designer).not.toHaveBeenCalled();
  expect(critic).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

async function setup() {
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", "http://127.0.0.1:4189");
  vi.stubEnv("STUDIO_TEST_DATA", "1");
  const file = workspace();
  const store = new Store(file);
  onTestFinished(() => store.db.close());
  const ingest = new Ingest(store);
  const dependencies = testDependencies(store, ingest);
  const catalog = createOperationCatalog(dependencies);
  const session = connect(file, catalog, { dependencies: { data: "test" } });
  const server = { ...session, catalog, dependencies, models: { missing: [] } };
  const mcp = createMcpServer(server, new AbortController().signal);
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
  return { ...session, call, dependencies, ingest, server };
}

test("research proposals reject ambiguous briefs and never overwrite saved graphs", async () => {
  const { call, storage } = await setup();
  const operation = "read-facts";
  const legacy = await call("get_operation", { operation });
  expect(legacy.revision).toBe(1);
  expect(JSON.stringify(legacy.config)).not.toContain("balanced");
  const current = await call("get_operation", { operation, revision: 2 });
  expect(current.revision).toBe(2);
  expect(JSON.stringify(current.config)).toContain("balanced");
  await expect(
    call("get_operation", { operation, revision: 3 }),
  ).rejects.toThrow("Unknown operation");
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
  expect(plan.definitions[2].nodes[1].revision).toBe(2);
  expect(plan.definitions[2].nodes[2].revision).toBe(2);
  expect(plan.definitions[2].nodes[1].config).toMatchObject({
    kind: "workflow_step",
    passages: "matching",
    maxReads: 1,
  });
  expect(plan.definitions[3].nodes[0].config.industries).toEqual(["10520"]);
  for (const passagesPerCompany of [0, 1.5, 4])
    await expect(
      call("plan_research", { ...brief, passagesPerCompany }),
    ).rejects.toThrow();
  const deep = await call("plan_research", { ...brief, passagesPerCompany: 3 });
  expect(deep.definitions[2].nodes[1].config).toMatchObject({
    passages: "balanced",
    maxReads: 3,
  });
  expect(deep.definitions[2].nodes[2].config).toMatchObject({ maxChecks: 3 });
  expect(deep.requiredGrants).toEqual(plan.requiredGrants);
  expect(deep.assumptions.join(" ")).toContain("$0.30");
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

test("an HVAC service search reads only the field service fixtures, including evidence against the hypothesis", async () => {
  const session = await setup();
  const { call, storage, workflow, ingest, server } = session;
  // A simulated provider may leave no fixture marker on the document.
  // The original run's data pin must survive a change in workspace mode.
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", undefined);
  const save = ingest.document.bind(ingest);
  vi.spyOn(ingest, "document").mockImplementation((run, source, doc) =>
    save(run, source, {
      ...doc,
      fixture: undefined,
      url: doc.url.replace(".example/", ".test/"),
    }),
  );
  const plan = await call("plan_research", {
    prefix: "hvac",
    name: "Field service",
    kind: "workflow_step",
    question: "How do engineers report a completed job to billing?",
    industries: ["80200", "43220"],
    supportingQuery:
      "UK fire security HVAC maintenance engineer reports remedial quotes callouts contract",
    contraryQuery:
      "UK maintenance service contractor portal automated job sheets invoices",
    clues: ["paper job sheets"],
    against: ["automatically sync signed jobs"],
  });
  for (const definition of plan.definitions)
    await call("save_graph", { definition, baseRevision: 0 });
  const { id } = await workflow.start({
    graph: plan.root,
    revision: 1,
    inputs: {},
    event: { id: "hvac", type: "research.requested" },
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
      choice: hold.path.at(-1) === "review" ? "approved" : "linkExactNumbers",
      by: "Fixture reviewer",
      note: "Checked fictional service records",
    });
  }
  vi.stubEnv("STUDIO_TEST_DATA", undefined);
  expect(
    await handle(
      server,
      { op: "snapshot", run: id, workspace: crypto.randomUUID() },
      new AbortController().signal,
    ),
  ).toMatchObject({ dataMode: "test" });
  const sheet = await call("plan_research_eval", {
    run: id,
    kind: "workflow_step",
  });
  expect(sheet.dataMode).toBe("test");
  expect(sheet.coverage).toMatchObject({
    companies: 3,
    held: 0,
    fixture: 2,
    live: 0,
    withoutProposal: 1,
  });
  expect(sheet.cards.map((c: { company: string }) => c.company).sort()).toEqual(
    ["Nightjar Systems", "Oakline Heating"],
  );
  const scored = await call("evaluate_research", {
    run: id,
    kind: "workflow_step",
    labels: [
      { accountId: "GB:00000021", expected: "supported" },
      { accountId: "GB:00000022", expected: "contradicted" },
      { accountId: "GB:00000023", expected: "unknown" },
    ],
  });
  expect(scored.dataMode).toBe("test");
  expect(scored.differences).toEqual([]);
});

test("a brief becomes pinned graphs, a reviewed packet, an offline replay and labelled verdicts through MCP", async () => {
  const session = await setup();
  // The local demo supplies its own pages without a fixture HTTP server.
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", undefined);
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
  expect(
    session.store.many("select distinct origin from ingest_documents"),
  ).toEqual([{ origin: "fixture" }]);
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
  const { caseId } = planForReviewer.cards[0];
  const cases = {
    ...worksheet,
    worksheetId: planForReviewer.worksheetId,
    limit: planForReviewer.limit,
    labels: [{ caseId, expected: "supported" }],
  };
  expect(await call("evaluate_research_cases", cases)).toMatchObject({
    dataMode: "test",
    coverage: { labelled: 1, checked: 1, unchecked: 0 },
    precision: { numerator: 1, denominator: 1, value: 1 },
    recall: { numerator: 1, denominator: 1, value: 1 },
    differences: [],
  });
  for (const change of [
    { worksheetId: "a".repeat(64) },
    { limit: 9 },
    { labels: [{ caseId: "b".repeat(64), expected: "supported" }] },
    { labels: [...cases.labels, ...cases.labels] },
    { labels: [{ caseId, expected: "supported", observed: "supported" }] },
  ])
    await expect(
      call("evaluate_research_cases", { ...cases, ...change }),
    ).rejects.toThrow();
  expect(
    await call("evaluate_research_cases", {
      ...cases,
      labels: [{ caseId, expected: "contradicted" }],
    }),
  ).toMatchObject({
    differences: [{ caseId, expected: "contradicted", observed: "supported" }],
    precision: { numerator: 0, denominator: 1, value: 0 },
    recall: { denominator: 0, value: null },
  });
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

test("a deeper plan scores different propositions for one company without counting an invalid response as an abstention", async () => {
  const session = await setup();
  const { call, storage, dependencies, ingest } = session;
  const save = ingest.document.bind(ingest);
  vi.spyOn(ingest, "document").mockImplementation((run, source, doc) => {
    if (!doc.text.includes("identify acquisition targets"))
      return save(run, source, doc);
    const text =
      doc.text +
      " We offer research reports. We do not offer automated matching.";
    return save(run, source, { ...doc, text, raw: Buffer.from(text) });
  });
  const model = (ref: string) =>
    dependencies.researchModels!.get(researchModelKey(ref, brief.kind))!;
  const read = vi
    .spyOn(model(researchModelRefs.reader), "complete")
    .mockImplementation(async ({ input }) => {
      const { focus } = JSON.parse(input).document;
      return JSON.stringify({
        state: "observed",
        applicability: "applicable",
        polarity: "affirmed",
        value: {
          kind: brief.kind,
          workflow: focus.excerpt.includes("automated")
            ? "automated matching"
            : focus.excerpt,
          client: "buyers",
          promisedOutput: null,
        },
        eventTime: null,
        passage: focus,
      });
    });
  const verify = vi
    .spyOn(model(researchModelRefs.verifier), "complete")
    .mockImplementation(async ({ input }) => {
      const { focus } = JSON.parse(input).document;
      if (focus.excerpt.includes("reports")) return "invalid output";
      const negative = focus.excerpt.includes("automated");
      return JSON.stringify({
        verdict: negative ? "contradicted" : "supported",
        reason: negative ? "negation" : "entailed",
        passage: focus,
        probabilities: {
          supported: negative ? 0 : 1,
          contradicted: negative ? 1 : 0,
          unknown: 0,
        },
      });
    });
  const plan = await call("plan_research", {
    ...brief,
    clues: [...brief.clues, "research reports"],
    passagesPerCompany: 3,
  });
  for (const definition of plan.definitions)
    await call("save_graph", { baseRevision: 0, definition });
  const { id } = await session.workflow.start({
    graph: plan.root,
    revision: 1,
    inputs: {},
    event: { id: "mixed", type: "research.requested" },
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
      choice: hold.path.at(-1) === "review" ? "approved" : "linkExactNumbers",
      note: "Check both statements",
      by: "Reviewer",
    });
  }
  const ref = { run: id, kind: brief.kind };
  const sheet = await call("plan_research_eval", ref);
  expect(sheet.coverage).toMatchObject({
    proposals: 3,
    withoutProposal: 2,
    evidenceGaps: 0,
  });
  expect(
    new Set(sheet.cards.map((c: { accountId: string }) => c.accountId)),
  ).toEqual(new Set(["GB:00000001"]));
  const labels = sheet.cards
    .map(({ caseId, quote }: { caseId: string; quote: string }) => ({
      caseId,
      expected: quote.includes("automated") ? "contradicted" : "supported",
    }))
    .reverse();
  expect(
    await call("evaluate_research_cases", {
      ...ref,
      worksheetId: sheet.worksheetId,
      labels,
    }),
  ).toMatchObject({
    coverage: { labelled: 3, checked: 2, unchecked: 1, abstained: 0 },
    precision: { numerator: 1, denominator: 1, value: 1 },
    recall: { numerator: 1, denominator: 2, value: 0.5 },
    differences: [{ observed: "unchecked", expected: "supported" }],
  });
  expect(await session.workflow.replay(id)).toMatchObject({ status: "same" });
  expect(read).toHaveBeenCalledTimes(3);
  expect(verify).toHaveBeenCalledTimes(3);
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
  const cases = {
    ...ref,
    limit: full.limit,
    worksheetId: full.worksheetId,
    labels: full.cards.map(({ caseId }: { caseId: string }, i: number) => ({
      caseId,
      expected: i ? "supported" : "unknown",
    })),
  };
  await expect(
    call("evaluate_research_cases", {
      ...cases,
      labels: cases.labels.slice(1),
    }),
  ).rejects.toThrow();
  expect(await call("evaluate_research_cases", cases)).toMatchObject({
    coverage: { labelled: 2, checked: 2, abstained: 2, inconclusive: 1 },
    precision: { denominator: 0, value: null },
    recall: { denominator: 1, value: 0 },
    differences: [{ expected: "supported", observed: "unknown" }],
  });
  vi.spyOn(dependencies.ingest!, "detail").mockImplementation(() => {
    throw Error("Private error");
  });
  const unavailable = await call("plan_research_eval", ref);
  expect(unavailable.cards).toEqual([]);
  expect(unavailable.coverage.evidenceGaps).toBe(2);
  await expect(call("evaluate_research_cases", cases)).rejects.toThrow(
    /worksheet/i,
  );
  expect(JSON.stringify(unavailable)).not.toContain("Private error");
  expect(check).toHaveBeenCalledTimes(2);
});
