import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it, onTestFinished } from "vitest";
import {
  operationOf,
  type Workspace,
  type Command,
} from "../../app/components/graph-studio/model";
import { authoringChoices } from "../../lib/agents/graph-builder/tools";
import { createMcpServer } from "../../lib/mcp/server";
import { dataDefinition, operationKey } from "../../lib/workflow";
import { buildManifest } from "../../lib/workflow/manifest";
import { authorable } from "../../lib/workflow/model-authority";
import { handle } from "../../lib/workflow-api";
import { createOperationCatalog } from "../../lib/workflow-operations";
import { body, graph, op, port } from "./fixture";
import { connect, workspace } from "./workspace";

const type = "data:record@1";
const inputs = { record: port(type) };
const outputs = {
  result: port(type, false),
  unanswered: port("unanswered", false),
};
const legacy = graph(
  "leaf",
  inputs,
  outputs,
  [
    op("review", "agent", {
      prompt: "Check supplied evidence.",
      model: "unavailable",
      inputs: [{ name: "record", type }],
      outputs: [{ name: "result", type }],
      tools: [],
    }),
  ],
  [
    "input.record > review.record",
    "review.result > output.result",
    "review.unanswered > output.unanswered",
  ],
);
const middle = graph(
  "middle",
  inputs,
  outputs,
  [body("child", "subgraph", "leaf")],
  [
    "input.record > child.record",
    "child.result > output.result",
    "child.unanswered > output.unanswered",
  ],
);
const listener = graph(
  "listener",
  {},
  outputs,
  [
    op("trigger", "event", { event: "changed", data: type }),
    body("child", "subgraph", "middle"),
  ],
  [
    "trigger.data > child.record",
    "child.result > output.result",
    "child.unanswered > output.unanswered",
  ],
);
const reason = "agent@1 is for historical review only";
const record = { title: { value: null, evidence: [] } };

async function setup() {
  const file = workspace();
  const { storage: records } = connect(file, createOperationCatalog());
  await records.saveData(
    dataDefinition.parse({
      id: "record",
      name: "Record",
      fields: [{ name: "title", kind: "text" }],
    }),
    0,
  );
  const dependencies = {
    findData: (id: string, revision: number) => records.data(id, revision),
  };
  const catalog = createOperationCatalog(dependencies);
  const server = {
    ...connect(file, catalog),
    catalog,
    dependencies,
    models: { missing: [] },
  };
  const { storage, workflow } = server;
  const library = [legacy, middle, listener].map((definition) => ({
    definition,
    revision: 1,
  }));
  for (const { definition } of library) await storage.saveGraph(definition, 0);
  // Only the earlier pin is restricted. A new revision must not move any parent.
  const clean = graph(
    "leaf",
    inputs,
    { result: port(type) },
    [
      op("copy", "function", {
        inputs: [{ name: "record", type }],
        outputs: [{ name: "result", type }],
        code: "return {output:'result', value:input.record};",
      }),
    ],
    ["input.record > copy.record", "copy.result > output.result"],
  );
  await workflow.save(clean, 1);
  library.push({ definition: clean, revision: 2 });
  const signal = new AbortController().signal;
  const studio = (c: Command) => handle(server, c, signal);
  return { server, storage, workflow, library, studio, signal };
}

it("allows exactly the six reviewed Eve model revisions and fails closed on new model operations", async () => {
  const catalog = createOperationCatalog();
  const modelSteps = [...catalog.values()].filter(
    (o) => o.effect === "model" || o.grants.includes("model.call"),
  );
  const approved = [
    "agent@3",
    "agent@4",
    "company-specialist@1",
    "company-specialist@2",
    "design-enrichment-test@2",
    "challenge-enrichment-test@2",
  ];
  const historical = [
    "agent@1",
    "agent@2",
    "read-facts@1",
    "read-facts@2",
    "verify-facts@1",
    "verify-facts@2",
    "decide-company@1",
    "plan-sources@1",
    "design-enrichment-test@1",
    "challenge-enrichment-test@1",
  ];
  const keys = (allowed: boolean) =>
    modelSteps
      .filter((o) => authorable(o) === allowed)
      .map((o) => operationKey(o.id, o.revision))
      .sort();
  expect(keys(true)).toEqual(approved.sort());
  expect(keys(false)).toEqual(historical.sort());
  expect(
    authorable({ id: "agent", revision: 5, grants: [], effect: "model" }),
  ).toBe(false);
  expect(
    authorable({
      id: "new-tool",
      revision: 1,
      grants: ["model.call"],
      effect: "pure",
    }),
  ).toBe(false);
  const { workflow } = connect(workspace(), catalog);
  for (const key of historical) {
    const step = catalog.get(key)!;
    const definition = graph(
      "manual",
      {},
      {},
      [
        {
          id: "check",
          title: "Check",
          brief: "",
          kind: "operation",
          operation: step.id,
          config: step.defaultConfig,
          revision: step.revision,
        },
      ],
      [],
    );
    await expect(workflow.save(definition, 0)).rejects.toThrow(
      key + " is for historical review only",
    );
    expect(await workflow.check(definition)).toContainEqual(
      expect.stringContaining(key + " is for historical review only"),
    );
  }
});

it("keeps historical pins inspectable in Studio and excludes their parents from Eve discovery", async () => {
  const { server, library, studio, storage, workflow } = await setup();
  const workspaceId = crypto.randomUUID();
  const view = (await studio({
    op: "open",
    workspace: workspaceId,
  })) as Workspace;
  expect(view.catalog.every(authorable)).toBe(true);
  expect(view.historyCatalog?.map((o) => o.id + "@" + o.revision)).toEqual([
    "agent@1",
  ]);
  expect(operationOf(legacy.nodes[0], view)?.revision).toBe(1);
  expect(
    view.graphs
      .filter((g) => g.historyOnly)
      .map((g) => g.definition.id)
      .sort(),
  ).toEqual(["listener", "middle"]);
  expect(view.models).toEqual([]);
  expect(view.grants.find((g) => g.id === "model.call")?.ready).toBe(false);
  expect(view.revisions["leaf@1"]).toEqual(legacy);
  const choices = authoringChoices({ catalog: server.catalog, library });
  expect(choices.graphs).toMatchObject([
    { definition: { id: "leaf" }, revision: 2 },
  ]);
  expect(choices.operations.has("agent@1")).toBe(false);
  expect(choices.operations.has("agent@4")).toBe(true);
  for (const definition of [legacy, middle, listener]) {
    expect((await workflow.check(definition)).join(" ")).toContain(reason);
    const check = await studio({
      op: "check",
      workspace: workspaceId,
      definition,
    });
    expect(JSON.stringify(check)).toContain(reason);
    await expect(
      studio({
        op: "save",
        workspace: workspaceId,
        definition,
        layout: {},
        baseRevision: 1,
        baseLayoutRevision: 1,
      }),
    ).rejects.toThrow(reason);
    await expect(
      studio({
        op: "start",
        workspace: workspaceId,
        graph: definition.id,
        revision: 1,
        event: "changed",
        requestId: crypto.randomUUID(),
        inputs: {},
        grants: [],
      }),
    ).rejects.toThrow(reason);
  }
  expect(await storage.runs()).toEqual([]);
});

it("MCP checks the actual pinned grandchild on edits, manual starts and event delivery", async () => {
  const { server, signal, storage } = await setup();
  const mcp = createMcpServer(server, signal);
  const client = new Client({ name: "authority", version: "1" });
  const [near, far] = InMemoryTransport.createLinkedPair();
  await mcp.connect(far);
  await client.connect(near);
  onTestFinished(async () => {
    await client.close();
    await mcp.close();
  });
  const call = async (name: string, args: Record<string, unknown>) => {
    const response = await client.callTool({ name, arguments: args });
    const [{ text }] = response.content as { text: string }[];
    if (response.isError) throw Error(text);
    return JSON.parse(text);
  };
  const ref = { graph: "listener", revision: 1 };
  expect(await call("get_graph", ref)).toMatchObject({
    definition: listener,
    historyOnly: true,
  });
  expect(await call("list_graphs", {})).toContainEqual(
    expect.objectContaining({ ...ref, historyOnly: true }),
  );
  expect(
    await call("inspect_agent_graph", {
      graph: "leaf",
      revision: 1,
      node: "review",
    }),
  ).toMatchObject({ nodes: [{ operation: "agent", revision: 1 }] });
  expect(await call("list_events", {})).toEqual([]);
  await expect(
    call("send_event", { event: "changed", eventId: "one", data: record }),
  ).rejects.toThrow("No graph listens");
  await expect(
    call("start_run", { ...ref, requestId: crypto.randomUUID() }),
  ).rejects.toThrow(reason);
  expect((await call("preflight_graph", ref)).checks).toContainEqual(
    expect.objectContaining({
      graph: "leaf",
      revision: 1,
      issues: [expect.stringContaining(reason)],
    }),
  );
  const { draft, version } = await call("begin_graph_edit", {
    graph: "listener",
    baseRevision: 1,
  });
  const edit = await call("edit_graph", {
    draft,
    version,
    changes: [
      { type: "configureNode", id: "trigger", config: { event: "another" } },
    ],
  });
  expect(edit.issues).toContainEqual(expect.stringContaining(reason));
  await expect(
    call("save_graph_edit", { draft, version: edit.version }),
  ).rejects.toThrow(reason);
  expect(await storage.runs()).toEqual([]);
  expect(await storage.graph(ref)).toEqual(listener);
});

it("blocks a queued historical card and retry before dispatch without rewriting the manifest or creating effects", async () => {
  const { server, workflow, storage } = await setup();
  const manifest = buildManifest(
    [{ definition: legacy, revision: 1 }],
    server.catalog,
    {},
  );
  const run = await storage.createRun({
    graph: "leaf",
    revision: 1,
    id: "run-history",
    event: { type: "manual", id: "earlier" },
    inputs: { record },
    asOf: "2026-10-10T00:00:00.000Z",
    seed: "seed",
    grants: [],
    manifest,
  });
  const check = async () => {
    await workflow.work();
    expect(await storage.run(run.id)).toMatchObject({
      manifest,
      status: "blocked",
      error: expect.stringContaining(reason),
    });
    expect(await storage.effects(run.id)).toEqual([]);
    expect(await storage.holds(run.id)).toEqual([]);
  };
  await check();
  await workflow.retry(run.id);
  await check();
  expect(await storage.graph(run)).toEqual(legacy);
});

it("replays a skipped historical model card without changing its pin or consulting a provider", async () => {
  const { server, workflow, storage } = await setup();
  // A past graph could omit the optional outer input. Its required receiving
  // port then skipped the agent and recorded neither an effect nor an answer.
  const definition = {
    ...legacy,
    id: "old-optional",
    inputs: { record: port(type, false) },
  };
  const ref = await storage.saveGraph(definition, 0);
  const manifest = buildManifest(
    [{ definition, revision: ref.revision }],
    server.catalog,
    {},
  );
  const run = await storage.createRun({
    ...ref,
    id: "run-skipped",
    event: { type: "manual", id: "skipped" },
    inputs: {},
    asOf: "2026-10-10T00:00:00.000Z",
    seed: "seed",
    grants: [],
    manifest,
  });
  await workflow.work();
  expect(await storage.run(run.id)).toMatchObject({
    manifest,
    status: "complete",
  });
  expect(await storage.trace(run.id)).toContainEqual(
    expect.objectContaining({ path: ["review"], status: "skipped" }),
  );
  expect(await workflow.replay(run.id)).toMatchObject({
    status: "same",
    changes: [],
    missing: [],
  });
  expect(await storage.effects(run.id)).toEqual([]);
  await expect(
    workflow.start({
      ...ref,
      event: { id: "new", type: "manual" },
      inputs: {},
    }),
  ).rejects.toThrow(reason);
});
