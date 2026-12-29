import { Ingest } from "../../lib/ingest/store";
import { pagesGraph } from "../workflow-operations/source-documents";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, onTestFinished, test, vi } from "vitest";
import { createMcpServer } from "../../lib/mcp/server";
import {
  createOperationCatalog,
  type OperationDependencies,
} from "../../lib/workflow-operations";
import { connect, workspace } from "./workspace";
import { createAgentModels } from "../../lib/agents/workflow-models/agents";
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
      models: { missing: [] },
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

test("an omitted graph input cannot start a source-free reviewer, including after a parent abstains", async () => {
  const file = workspace();
  const records = connect(file, createOperationCatalog());
  const read = vi.fn(async (url: string) => ({ url, text: "Hours only." }));
  const s = await open(
    file,
    Date.now,
    {
      agentModels: createAgentModels({}),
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
  expect(await workflow.check(parent(2))).toEqual([]);
  expect(await storage.runs()).toEqual([]);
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

test("MCP blocks supplied page runs on full saves, draft edits and pinned preflight, and accepts a repaired direct branch", async () => {
  const file = workspace();
  const records = connect(file, createOperationCatalog());
  const { call, workflow, storage } = await open(file, Date.now, {
    ingest: new Ingest(records.store),
  });
  const def = pagesGraph("letters");
  const forged = {
    ...def,
    inputs: { supplied: port("source-run", false) },
    edges: [
      ...def.edges,
      {
        id: "extra",
        from: { node: "input", port: "supplied" },
        to: { node: "pages", port: "run" },
      },
    ],
  };
  const reason = "Connect run directly";
  const check = await call("check_graph", { definition: forged });
  expect(check.issues).toEqual([
    { node: "pages", message: expect.stringContaining(reason) },
  ]);
  await expect(
    call("save_graph", { definition: forged, baseRevision: 0 }),
  ).rejects.toThrow(reason);
  // An operator can retain unfinished work. Neither that draft nor a pin
  // of it becomes runnable by going through another entry point.
  await workflow.save(forged, 0);
  const parent = graph(
    "archive",
    {},
    def.outputs,
    [body("linked", "subgraph", def.id)],
    Object.keys(def.outputs).map(
      (exit) => "linked." + exit + " > output." + exit,
    ),
  );
  const parentRef = await storage.saveGraph(parent, 0);
  expect((await call("check_graph", { definition: parent })).issues).toEqual([
    { message: expect.stringContaining('letters@1: Node "pages": ' + reason) },
  ]);
  await expect(
    call("save_graph", { definition: parent, baseRevision: 1 }),
  ).rejects.toThrow(reason);
  expect((await call("preflight_graph", parentRef)).checks[1].issues).toEqual([
    expect.stringContaining(reason),
  ]);
  await expect(
    workflow.start({
      ...parentRef,
      event: { type: "manual", id: "check" },
      inputs: {},
      grants: [],
    }),
  ).rejects.toThrow(reason);

  const { draft } = await call("begin_graph_edit", {
    graph: def.id,
    baseRevision: 1,
  });
  await expect(call("save_graph_edit", { draft, version: 1 })).rejects.toThrow(
    reason,
  );
  const fixed = await call(
    "edit_graph",
    edit(draft, 1, { type: "disconnect", id: "extra" }),
  );
  expect(fixed.issueCount).toBe(0);
  const ref = await call("save_graph_edit", { draft, version: fixed.version });
  expect(ref.revision).toBe(2);
  const result = await call("preflight_graph", { graph: def.id, revision: 2 });
  expect(result.checks[0].issues).toEqual([]);
  expect(result.requiredGrants).toEqual(["source.read"]);
  await expect(
    workflow.start({
      graph: def.id,
      revision: 2,
      inputs: {},
      event: { type: "manual", id: "unapproved" },
      grants: [],
    }),
  ).rejects.toThrow("Grant first: source.read");
  expect((await call("preflight_graph", parentRef)).checks[1].issues).toEqual([
    expect.stringContaining(reason),
  ]);
  expect(await storage.runs()).toEqual([]);
});
