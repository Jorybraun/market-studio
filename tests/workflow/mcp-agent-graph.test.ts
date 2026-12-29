import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, onTestFinished, test, vi } from "vitest";
import { createMcpServer } from "../../lib/mcp/server";
import {
  createOperationCatalog,
  type OperationDependencies,
} from "../../lib/workflow-operations";
import { connect, workspace, statuses } from "./workspace";
import { testDependencies } from "../../lib/workflow-test-data";
import { Ingest } from "../../lib/ingest/store";
import { Store } from "../../lib/store";
import { simulatedPlanner } from "../../lib/agents/graph-builder/simulation";
import type { Proposal } from "../../app/components/graph-studio/model";
import { buildManifest } from "../../lib/workflow/manifest";
import { body, graph, op, port } from "./fixture";

async function open(
  file: string,
  now = Date.now,
  dependencies: OperationDependencies = {},
  mode?: "test",
) {
  const catalog = createOperationCatalog(dependencies);
  const s = connect(file, catalog, {
    now,
    ...(mode && { dependencies: { data: mode } }),
  });
  const server = createMcpServer(
    {
      ...s,
      catalog,
      dependencies,
      models: { missing: [], graphBuilderModel: simulatedPlanner },
    },
    new AbortController().signal,
  );
  const client = new Client({ name: "graph-editor", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  onTestFinished(async () => {
    await client.close();
    await server.close();
  });
  async function call(name: string, args: Record<string, unknown>) {
    const res = await client.callTool({ name, arguments: args });
    const [{ text }] = res.content as { text: string }[];
    if (res.isError) throw Error(text);
    return JSON.parse(text);
  }
  return { ...s, call, catalog };
}
const add = {
  type: "addNode",
  node: op("scope", "define-market", {
    name: "Learning",
    question: "Which firms fit?",
    industries: ["91020"],
    jurisdiction: "GB",
  }),
};

test("an MCP-authored handoff runs only after a cited observation and skips the receiver on abstention", async () => {
  vi.stubEnv("STUDIO_TEST_DATA", "1");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const source = new Store(":memory:");
  onTestFinished(() => source.db.close());
  const deps = testDependencies(source, new Ingest(source));
  let supported = true;
  const read = vi.fn<NonNullable<OperationDependencies["readPage"]>>(
    async (url, signal) =>
      supported
        ? deps.readPage!(url, signal)
        : { url, text: "Hours of operation only." },
  );
  const file = workspace();
  const records = connect(file, createOperationCatalog());
  const session = await open(
    file,
    Date.now,
    {
      ...deps,
      readPage: read,
      findData: (id, revision) => records.storage.data(id, revision),
    },
    "test",
  );
  const { call, workflow, drain, storage } = session;
  const proposal: Proposal = await call("ask_eve", {
    goal: "Compare https://linen.example/dispatch with https://linen.example/returns",
    definition: graph("linen", {}, {}, [], []),
  });
  for (const definition of proposal.proposal.data)
    await call("save_data", { definition, baseRevision: 0 });
  const { draft } = await call("begin_graph_edit", {
    graph: "linen",
    baseRevision: 0,
  });
  let version = 1;
  for (const step of proposal.proposal.changes) {
    const updated = await call("edit_graph", edit(draft, version, step));
    version = updated.version;
  }
  const reader = proposal.preview.nodes.find((n) => n.id === "reader-1");
  if (reader?.kind !== "operation") throw Error("Expected reader");
  const config = { ...reader.config, sites: [] };
  Reflect.deleteProperty(config, "allowedPages");
  const change = async (step: unknown) => {
    const result = await call("edit_graph", edit(draft, version, step));
    version = result.version;
    return result.issues.join(" ");
  };
  expect(
    await change({ type: "replaceNode", node: { ...reader, config } }),
  ).toMatch(/Scope page reads/);
  await expect(call("save_graph_edit", { draft, version })).rejects.toThrow(
    /Scope page reads/,
  );
  const configure = (config: Record<string, unknown>) =>
    change({ type: "configureNode", id: reader.id, config });
  expect(
    await configure({
      allowedPages: reader.config.allowedPages,
      sites: ["offsite.example"],
    }),
  ).toMatch(/outside its allowed sites/);
  expect(await configure({ sites: ["linen.example"], maxSteps: 1 })).toMatch(
    /separate step/,
  );
  expect(await configure({ maxSteps: reader.config.maxSteps })).toBe("");
  expect(await storage.runs()).toEqual([]);
  expect(read).not.toHaveBeenCalled();
  const ref = await call("save_graph_edit", { draft, version });
  async function execute(id: string) {
    const run = await workflow.start({
      ...ref,
      inputs: {},
      event: { id, type: "test" },
      grants: [
        { id: "source.read", budgetMicros: 0 },
        { id: "model.call", budgetMicros: 500000 },
      ],
    });
    await drain();
    const done = await storage.run(run.id);
    expect(done?.status, done?.error ?? "").toBe("complete");
    const calls = read.mock.calls.length;
    expect(await call("replay_run", { run: run.id })).toMatchObject({
      status: "same",
    });
    expect(read).toHaveBeenCalledTimes(calls);
    return {
      id: run.id,
      outputs: done?.outputs,
      states: await statuses(session, run.id),
    };
  }
  const positive = await execute("documented");
  expect(positive.states.compare).toBe("complete");
  expect(positive.outputs).toMatchObject({
    finding: { process: { value: "Returned stock" } },
  });
  const emitted = await call("get_run", { run: positive.id });
  expect(emitted.outputOrigins).toMatchObject([
    {
      output: "finding",
      path: ["compare"],
      port: "finding",
      operation: "agent",
    },
  ]);
  expect(emitted.unresolvedOutputs).toEqual([]);
  expect(read).toHaveBeenCalledTimes(2);
  const cardReport = await call("inspect_run", {
    run: positive.id,
    activityPath: ["reader-1"],
  });
  expect(cardReport.effects).toMatchObject({
    modelCalls: 4,
    sourceReads: 2,
    done: 6,
  });
  expect(cardReport.activity.cards).toMatchObject(
    ["reader-1", "compare"].map((id) => ({
      path: [id],
      operation: "agent",
      graph: "linen",
      revision: 1,
      invocations: 1,
      skipped: 0,
      effects: { modelCalls: 2, sourceReads: 1, done: 3, unknown: 0 },
    })),
  );
  expect(read).toHaveBeenCalledTimes(2);
  supported = false;
  read.mockClear();
  const negative = await execute("insufficient");
  expect(negative.states.compare).toBe("skipped");
  expect(negative.outputs).toHaveProperty("unanswered1");
  expect(
    (await call("get_run", { run: negative.id })).outputOrigins,
  ).toMatchObject([
    { path: ["reader-1"], output: "unanswered1", port: "unanswered" },
  ]);
  expect(read).toHaveBeenCalledTimes(1);
  const definition = await storage.graph(ref);
  const before = await storage.runs();
  const diff = await call("compare_runs", {
    before: negative.id,
    after: positive.id,
  });
  expect(diff).toMatchObject({
    graph: "linen",
    mode: "test",
    partial: false,
    grantChanges: { added: 0, removed: 0, limitsRaised: 0, limitsLowered: 0 },
    cards: { added: [], removed: [], changed: [] },
    wiringChanged: false,
    before: { revision: 1, effects: { sourceReads: 1 } },
    after: { revision: 1, effects: { sourceReads: 2 } },
    routes: expect.arrayContaining([
      expect.objectContaining({
        path: ["compare"],
        before: [expect.objectContaining({ status: "skipped" })],
        after: [
          expect.objectContaining({ status: "complete", port: "finding" }),
        ],
      }),
    ]),
  });
  expect(JSON.stringify(diff)).not.toMatch(
    /linen\.example|Hours of operation|receipt|Returned stock/i,
  );
  await expect(
    call("compare_runs", { before: negative.id, after: negative.id }),
  ).rejects.toThrow(/different runs/);
  const report = await call("inspect_run", { run: negative.id });
  expect(report).toMatchObject({
    graph: "linen",
    revision: 1,
    status: "complete",
    routes: expect.arrayContaining([
      expect.objectContaining({ path: ["compare"], status: "skipped" }),
      expect.objectContaining({ path: ["reader-1"], port: "unanswered" }),
    ]),
    effects: expect.objectContaining({ sourceReads: 1 }),
    activity: {
      cards: [
        { path: ["reader-1"], skipped: 0, effects: { sourceReads: 1 } },
        {
          path: ["compare"],
          invocations: 1,
          skipped: 1,
          maxAttempt: 0,
          effects: { sourceReads: 0, modelCalls: 0, unknown: 0 },
        },
      ],
    },
  });
  expect(JSON.stringify(report)).not.toMatch(
    /linen\.example|Hours of operation|receipt/i,
  );
  const ask = (reviewRun: string, base = definition) =>
    call("ask_eve", {
      definition: base,
      goal: "Review any skipped path",
      reviewRun,
    });
  const preview = await ask(negative.id);
  const focus = await call("inspect_run", {
    run: negative.id,
    node: "reader-1",
  });
  expect(focus.focus).toBe("reader-1");
  expect(focus.routes[0]).toMatchObject({
    path: ["reader-1"],
    port: "unanswered",
  });
  const readerPreview = await call("ask_eve", {
    definition,
    goal: "Review just the reader",
    reviewRun: negative.id,
    selected: "reader-1",
  });
  expect(readerPreview.proposal.changes).toMatchObject([
    { type: "replaceNode", node: { id: "reader-1" } },
  ]);
  await expect(
    call("inspect_run", { run: negative.id, node: "missing" }),
  ).rejects.toThrow(/pinned root/);
  await expect(
    call("ask_eve", {
      definition,
      goal: "Inspect a missing card",
      reviewRun: negative.id,
      selected: "missing",
    }),
  ).rejects.toThrow(/pinned root/);
  expect(preview.proposal.summary).toContain("skipped");
  expect(preview.proposal.changes).toMatchObject([
    { type: "replaceNode", node: { id: "compare" } },
  ]);
  await expect(ask(positive.id)).rejects.toThrow(/No supported change/);
  await expect(ask("missing")).rejects.toThrow(/unchanged current/);
  await expect(
    ask(negative.id, { ...definition!, name: "Changed" }),
  ).rejects.toThrow(/unchanged current/);
  expect(await storage.runs()).toEqual(before);
  expect(await storage.revisions(ref.graph)).toHaveLength(1);
  expect(read).toHaveBeenCalledTimes(1);
  await workflow.save({ ...definition!, name: "Another" }, 1);
  await expect(ask(negative.id)).rejects.toThrow(/unchanged current/);
  expect(await call("inspect_run", { run: negative.id })).toMatchObject({
    revision: 1,
  });
});

test("an omitted graph input cannot start a source-free reviewer, including after a parent abstains", async () => {
  vi.stubEnv("STUDIO_TEST_DATA", "1");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const file = workspace();
  const records = connect(file, createOperationCatalog());
  const read = vi.fn(async (url: string) => ({ url, text: "Hours only." }));
  const s = await open(
    file,
    Date.now,
    {
      ...testDependencies(records.store, new Ingest(records.store)),
      readPage: read,
      findData: (id, revision) => records.storage.data(id, revision),
    },
    "test",
  );
  const { call, storage, workflow } = s;
  const { defaultConfig } = await call("get_operation", {
    operation: "agent",
    revision: 4,
  });
  const { type } = await call("save_data", {
    baseRevision: 0,
    definition: {
      id: "report",
      name: "Report",
      fields: ["company", "process", "clue"].map((name) => ({
        name,
        kind: "text",
      })),
    },
  });
  const card = (id: string, overrides: object) => ({
    ...op(id, "agent", {
      ...defaultConfig,
      outputs: [{ name: "reported", type }],
      ...overrides,
    }),
    revision: 4,
  });
  const outputs = {
    result: port(type, false),
    missing: port("unanswered", false),
  };
  const child = (required: boolean) =>
    graph(
      "child",
      { supply: port(type, false) },
      outputs,
      [card("review", { inputs: [{ name: "entry", type, required }] })],
      [
        "input.supply > review.entry",
        "review.reported > output.result",
        "review.unanswered > output.missing",
      ],
    );
  const parent = (revision: number) =>
    graph(
      "outer",
      {},
      outputs,
      [
        card("read", {
          inputs: [],
          tools: ["read-page"],
          allowedPages: ["https://linen.example/dispatch"],
        }),
        body("child", "subgraph", "child", {
          body: { graph: "child", revision },
        }),
      ],
      [
        "read.reported > child.supply",
        "read.unanswered > output.missing",
        "child.result > output.result",
      ],
    );
  const reason = "review needs at least one connected required evidence input.";
  const unsafe = child(false);
  expect((await call("check_graph", { definition: unsafe })).issues).toEqual([
    { message: reason },
  ]);
  await expect(workflow.save(unsafe, 0)).rejects.toThrow(reason);
  await expect(
    call("save_graph", { definition: unsafe, baseRevision: 0 }),
  ).rejects.toThrow(reason);
  const old = await storage.saveGraph(unsafe, 0);
  const outer = await storage.saveGraph(parent(1), 0);
  const request = {
    event: { id: "empty", type: "test" },
    inputs: {},
    grants: [
      { id: "source.read", budgetMicros: 0 },
      { id: "model.call", budgetMicros: 500000 },
    ],
  };
  for (const ref of [old, outer])
    await expect(workflow.start({ ...request, ...ref })).rejects.toThrow(
      reason,
    );
  expect(await storage.runs()).toEqual([]);
  expect(read).not.toHaveBeenCalled();

  // A required card port causes a skip on empty input. A required outer
  // supply also suffices, since the host then enforces its presence.
  const supplied = child(false);
  supplied.inputs.supply.required = true;
  expect(await workflow.check(supplied)).toEqual([]);
  await workflow.save(child(true), 1);
  const ref = await workflow.save(parent(2), 1);
  const { id } = await workflow.start({ ...request, ...ref });
  await s.drain();
  expect((await storage.run(id))?.outputs).toHaveProperty("missing");
  expect(await statuses(s, id)).toMatchObject({
    read: "complete",
    "child/review": "skipped",
  });
  expect((await storage.effects(id)).every((e) => e.path[0] === "read")).toBe(
    true,
  );
  expect((await workflow.replay(id)).status).toBe("same");
  expect(read).toHaveBeenCalledTimes(1);
});

test("preflight refuses a pinned all-optional reviewer for new work while a previously queued run recovers and replays", async () => {
  vi.stubEnv("STUDIO_TEST_DATA", "1");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const source = new Store(":memory:");
  onTestFinished(() => source.db.close());
  const file = workspace();
  const records = connect(file, createOperationCatalog());
  const deps = testDependencies(source, new Ingest(source));
  const read = vi.fn(deps.readPage!);
  const dependencies = {
    ...deps,
    readPage: read,
    findData: (id: string, revision: number) =>
      records.storage.data(id, revision),
  };
  const session = await open(file, Date.now, dependencies, "test");
  const { call, storage, workflow, catalog } = session;
  const proposal: Proposal = await call("ask_eve", {
    definition: graph("legacy", {}, {}, [], []),
    goal: "Compare https://linen.example/dispatch with https://linen.example/returns",
  });
  for (const definition of proposal.proposal.data)
    await call("save_data", { definition, baseRevision: 0 });
  const legacy = proposal.preview;
  const reviewer = legacy.nodes.find((n) => n.id === "compare");
  if (reviewer?.kind !== "operation" || !Array.isArray(reviewer.config.inputs))
    throw Error("Expected a receiving agent");
  reviewer.config.inputs = reviewer.config.inputs.map((p) => ({
    ...(p as object),
    required: false,
  }));
  const reason =
    "compare needs at least one connected required evidence input.";
  expect(await workflow.check(legacy)).toEqual([reason]);
  await expect(workflow.save(legacy, 0)).rejects.toThrow(reason);
  expect(await storage.graphs()).toEqual([]);
  // Seed a pre-fix revision and a queued run through the storage interface.
  // No new-start validation is used to manufacture the historical record.
  const ref = await storage.saveGraph(legacy, 0);
  const parent = graph(
    "outer",
    {},
    {},
    [body("child", "subgraph", legacy.id)],
    [],
  );
  const nested = "legacy@1: " + reason;
  expect(await workflow.check(parent)).toContain(nested);
  expect(
    (await call("check_graph", { definition: parent })).issues,
  ).toContainEqual({ message: nested });
  await expect(workflow.save(parent, 0)).rejects.toThrow(nested);
  await expect(
    call("save_graph", { definition: parent, baseRevision: 0 }),
  ).rejects.toThrow(nested);
  const outer = await storage.saveGraph(parent, 0);
  const plan = await call("preflight_graph", outer);
  expect(plan.checks).toContainEqual(
    expect.objectContaining({
      graph: legacy.id,
      revision: 1,
      issues: [reason],
    }),
  );
  const grants = [
    { id: "source.read", budgetMicros: 0 },
    { id: "model.call", budgetMicros: 500000 },
  ];
  const request = { event: { id: "new", type: "test" }, inputs: {}, grants };
  for (const pin of [ref, outer])
    await expect(workflow.start({ ...pin, ...request })).rejects.toThrow(
      reason,
    );
  expect(await storage.runs()).toEqual([]);
  expect(read).not.toHaveBeenCalled();

  const queued = await storage.createRun({
    ...ref,
    ...request,
    id: "run-" + crypto.randomUUID(),
    event: { id: "previous", type: "test" },
    asOf: "2026-10-18T00:00:00.000Z",
    seed: "prior",
    manifest: buildManifest([{ definition: legacy, revision: 1 }], catalog, {
      data: "test",
    }),
  });
  session.store.db.close();
  const resumed = connect(file, catalog, { dependencies: { data: "test" } });
  await resumed.drain();
  const result = await resumed.storage.run(queued.id);
  expect(result?.status, result?.error ?? "").toBe("complete");
  expect(read).toHaveBeenCalledTimes(2);
  const before = await resumed.storage.effects(queued.id);
  expect((await resumed.workflow.replay(queued.id)).status).toBe("same");
  expect(await resumed.storage.effects(queued.id)).toEqual(before);
  expect(read).toHaveBeenCalledTimes(2);
});

const boundary = {
  type: "setPorts",
  inputs: {},
  outputs: { scope: port("market") },
};
const edge = {
  id: "return",
  from: { node: "scope", port: "market" },
  to: { node: "output", port: "scope" },
};
const wire = { type: "connect", edge };

test("draft comparison and save resolve nested data revisions on the root and pinned children", async () => {
  const { call, workflow, storage } = await open(workspace());
  const inputs = {
    document: port("ItemResult<Item<data:clause@2>[]>[]", false),
  };
  const child = graph(
    "child",
    inputs,
    boundary.outputs,
    [add.node],
    ["scope.market > output.scope"],
  );
  await workflow.save(child, 0);
  const parent = graph(
    "parent",
    { manual: port("data:clause@2") },
    boundary.outputs,
    [body("work", "subgraph", "child")],
    ["work.scope > output.scope"],
  );
  await workflow.save(parent, 0);
  const record = {
    id: "clause",
    name: "Clause",
    fields: [{ name: "rule", kind: "text" }],
  };
  await call("save_data", { definition: record, baseRevision: 0 });
  const { draft, version } = await call("begin_graph_edit", {
    graph: "parent",
    baseRevision: 1,
  });
  const report = await call("compare_graph_edit", { draft, version });
  expect(report.preflight.checks).toMatchObject([
    { graph: "parent", issues: [expect.stringContaining("inputs.manual")] },
    { graph: "child", issues: [expect.stringContaining("inputs.document")] },
  ]);
  await expect(call("save_graph_edit", { draft, version })).rejects.toThrow(
    /child@1.*clause@2/,
  );
  await expect(
    call("save_graph", { definition: parent, baseRevision: 1 }),
  ).rejects.toThrow(/child@1.*clause@2/);
  expect(await storage.revisions("parent")).toHaveLength(1);
  await call("save_data", {
    definition: { ...record, name: "Reviewed clause" },
    baseRevision: 1,
  });
  const ready = await call("compare_graph_edit", { draft, version });
  expect(ready.preflight.checks).toMatchObject([
    { issues: [] },
    { issues: [] },
  ]);
  // The data became available without a definition edit. Preserve the pin.
  expect(await call("save_graph_edit", { draft, version })).toMatchObject({
    revision: 1,
  });
});

test("a draft preflight compares changed pins and restoring a revision preserves history and prior runs", async () => {
  const session = await open(workspace());
  const { call, workflow, storage } = session;
  const child = graph(
    "child",
    {},
    boundary.outputs,
    [add.node],
    ["scope.market > output.scope"],
  );
  await workflow.save(child, 0);
  await workflow.save({ ...child, name: "Second" }, 1);
  const original = graph(
    "parent",
    {},
    boundary.outputs,
    [body("work", "subgraph", "child")],
    ["work.scope > output.scope"],
  );
  const first = await workflow.save(original, 0);
  const run = await workflow.start({
    ...first,
    event: { type: "test", id: "before" },
    inputs: {},
  });
  await session.drain();
  expect((await storage.run(run.id))?.status).toBe("complete");
  const updated = structuredClone(original);
  const work = updated.nodes[0];
  if (work.kind === "operation") throw Error("Expected subgraph");
  work.body.revision = 2;
  await workflow.save(updated, 1);
  const restore = { graph: "parent", baseRevision: 2, restoreRevision: 1 };
  await expect(
    call("begin_graph_edit", { ...restore, restoreRevision: 2 }),
  ).rejects.toThrow(/earlier/);
  const { draft, version } = await call("begin_graph_edit", restore);
  const raced = await call("begin_graph_edit", restore);
  const report = await call("compare_graph_edit", { draft, version });
  expect(report).toMatchObject({
    stale: false,
    baseRevision: 2,
    changes: {
      nodes: { changed: ["work"] },
      edges: { changed: [] },
      dependencies: { added: ["child@1"], removed: ["child@2"] },
    },
    preflight: {
      verification: "configuration only",
      checks: [
        { graph: "parent", revision: null },
        { graph: "child", revision: 1 },
      ],
    },
  });
  expect(await storage.revisions("parent")).toHaveLength(2);
  expect(await storage.runs()).toHaveLength(1);
  const next = await call("save_graph_edit", { draft, version });
  expect(next).toMatchObject({ graph: "parent", revision: 3 });
  expect(await storage.graph(next)).toEqual(original);
  expect(await storage.graph({ ...first, revision: 2 })).toEqual(updated);
  const stale = { draft: raced.draft, version: raced.version };
  expect(await call("compare_graph_edit", stale)).toMatchObject({
    stale: true,
    latestRevision: 3,
  });
  await expect(call("save_graph_edit", stale)).rejects.toThrow(/newer/);
  expect((await workflow.replay(run.id)).status).toBe("same");
});

test("draft comparison flags permission and source changes without echoing prompts or calling tools", async () => {
  const readPage = vi.fn(async (url: string) => ({
    url,
    text: "no call expected",
  }));
  const { call, workflow, storage } = await open(workspace(), Date.now, {
    readPage,
  });
  const card = {
    ...op("research", "agent", {
      prompt: "SYNTHETIC_PRIVATE",
      goal: "Check the terms",
      stopConditions: ["No evidence."],
      tools: [],
      sites: [],
      model: "synthetic/test",
      inputs: [],
      outputs: [],
    }),
    revision: 4,
  };
  await workflow.save(graph("clips", {}, {}, [card], []), 0);
  const { draft } = await call("begin_graph_edit", {
    graph: "clips",
    baseRevision: 1,
  });
  await call(
    "edit_graph",
    edit(draft, 1, {
      type: "configureNode",
      id: "research",
      config: { tools: ["read-page"], sites: ["scope.example"] },
    }),
  );
  await expect(
    call("compare_graph_edit", { draft, version: 1 }),
  ).rejects.toThrow(/changed/);
  const report = await call("compare_graph_edit", { draft, version: 2 });
  expect(report.changes).toMatchObject({
    grants: { added: ["source.read"], removed: [] },
    settings: [{ id: "research", fields: ["sites", "tools"] }],
  });
  expect(report.preflight.checks[0].issues.length).toBeGreaterThan(0);
  expect(JSON.stringify(report)).not.toMatch(
    /SYNTHETIC_PRIVATE|scope\.example/,
  );
  expect(await storage.runs()).toEqual([]);
  expect(readPage).not.toHaveBeenCalled();
});
const init = { graph: "learning", baseRevision: 0 };
const edit = (draft: string, version: number, ...changes: unknown[]) => ({
  draft,
  version,
  changes,
});

test("an interrupted MCP edit survives a restart and stale or broken batches cannot clobber it", async () => {
  const file = workspace();
  const writer = await open(file);
  const { draft } = await writer.call("begin_graph_edit", init);
  const next = await writer.call("edit_graph", edit(draft, 1, add));
  expect(next.version).toBe(2);
  expect(next.issueCount).toBeGreaterThan(0);
  writer.store.db.close();
  const { call, storage } = await open(file);
  await expect(call("save_graph_edit", { draft, version: 2 })).rejects.toThrow(
    /connect route/,
  );
  expect(await storage.graphs()).toEqual([]);
  await expect(call("edit_graph", edit(draft, 1, boundary))).rejects.toThrow(
    /changed/,
  );
  await expect(
    call("edit_graph", edit(draft, 2, boundary, add)),
  ).rejects.toThrow(/already in use/);
  expect(await call("inspect_agent_graph", { draft })).toMatchObject({
    version: 2,
    outputs: {},
    nodes: [{ id: "scope" }],
  });
  const wrong = {
    ...wire,
    edge: { ...edge, from: { node: "scope", port: "missing" } },
  };
  expect(
    (await call("edit_graph", edit(draft, 2, boundary, wrong))).issueCount,
  ).toBeGreaterThan(0);
  await expect(call("save_graph_edit", { draft, version: 3 })).rejects.toThrow(
    /unknown output/,
  );
  const fixed = await call(
    "edit_graph",
    edit(draft, 3, { type: "disconnect", id: "return" }, wire),
  );
  expect(fixed).toMatchObject({ version: 4, issueCount: 0 });
  const ref = await call("save_graph_edit", { draft, version: 4 });
  await expect(call("edit_graph", edit(draft, 4, boundary))).rejects.toThrow(
    /expired or changed/,
  );
  expect(
    await call("inspect_agent_graph", { ...ref, node: "scope" }),
  ).toMatchObject({ edges: [edge] });
  expect(await storage.runs()).toEqual([]);
});

test("MCP keeps the pinned body and layout when a draft changes one card, and refuses a competing save", async () => {
  const { call, storage, workflow } = await open(workspace());
  const child = graph(
    "child",
    {},
    boundary.outputs,
    [add.node],
    ["scope.market > output.scope"],
  );
  await workflow.save(child, 0);
  const layout = { lesson: { x: 20, y: 80 } };
  const root = graph(
    "learning",
    {},
    boundary.outputs,
    [body("lesson", "subgraph", "child")],
    ["lesson.scope > output.scope"],
  );
  await workflow.save(root, 0, layout);
  await workflow.save({ ...child, name: "Changed" }, 1);
  const start = () => call("begin_graph_edit", { ...init, baseRevision: 1 });
  const { draft } = await start();
  const other = await start();
  await call(
    "edit_graph",
    edit(draft, 1, {
      type: "replaceNode",
      node: { ...root.nodes[0], title: "Another title" },
    }),
  );
  const ref = await call("save_graph_edit", { draft, version: 2 });
  expect(await storage.layout(ref)).toEqual(layout);
  expect(await call("inspect_agent_graph", ref)).toMatchObject({
    nodes: [{ body: { graph: "child", revision: 1 } }],
  });
  await expect(
    call("save_graph_edit", { draft: other.draft, version: 1 }),
  ).rejects.toThrow(/newer graph/);
  expect(await storage.graph({ graph: init.graph, revision: 1 })).toEqual(root);
});

test("two editors cannot claim the same draft version and inactive drafts expire", async () => {
  let time = 0;
  const { call, storage } = await open(workspace(), () => time);
  const { draft } = await call("begin_graph_edit", init);
  const race = await Promise.allSettled([
    storage.drafts.update(draft, 1, graph("learning", {}, {}, [], [])),
    storage.drafts.update(draft, 1, graph("learning", {}, {}, [], [])),
  ]);
  expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  time = 86400000;
  await expect(call("inspect_agent_graph", { draft })).rejects.toThrow(
    /expired/,
  );
  expect(await storage.graphs()).toEqual([]);
});

test("an update during save invalidates publication, and a failed layout transaction keeps the edited draft", async () => {
  const { call, storage, store } = await open(workspace());
  const { draft } = await call("begin_graph_edit", init);
  await call("edit_graph", edit(draft, 1, add, boundary, wire));
  const real = storage.saveGraph.bind(storage);
  vi.spyOn(storage, "saveGraph").mockImplementationOnce(
    async (definition, expected, edit) => {
      await storage.drafts.update(draft, 2, {
        ...definition,
        name: "Revised title",
      });
      return real(definition, expected, edit);
    },
  );
  await expect(call("save_graph_edit", { draft, version: 2 })).rejects.toThrow(
    /changed/,
  );
  expect(await storage.graphs()).toEqual([]);
  store.db.exec(
    "create trigger reject_layout before insert on workflow_layouts begin select raise(abort,'Layout unavailable'); end;",
  );
  await expect(call("save_graph_edit", { draft, version: 3 })).rejects.toThrow(
    /Layout unavailable/,
  );
  expect(await storage.graphs()).toEqual([]);
  expect(await call("inspect_agent_graph", { draft })).toMatchObject({
    name: "Revised title",
    version: 3,
  });
  store.db.exec("drop trigger reject_layout");
  expect(await call("save_graph_edit", { draft, version: 3 })).toEqual({
    graph: init.graph,
    revision: 1,
  });
});

test("an unfinished pinned child blocks an otherwise valid MCP graph", async () => {
  const { call, workflow } = await open(workspace());
  await workflow.save(graph("child", {}, boundary.outputs, [], []), 0);
  const { draft } = await call("begin_graph_edit", init);
  await call(
    "edit_graph",
    edit(
      draft,
      1,
      { type: "addNode", node: body("scope", "subgraph", "child") },
      boundary,
      { ...wire, edge: { ...edge, from: { node: "scope", port: "scope" } } },
    ),
  );
  await expect(call("save_graph_edit", { draft, version: 2 })).rejects.toThrow(
    /child@1.*add at least one node/,
  );
});
