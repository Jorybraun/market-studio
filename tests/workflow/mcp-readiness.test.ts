import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { createMcpServer } from "../../lib/mcp/server";
import { Store } from "../../lib/store";
import {
  dataDefinition,
  graphDefinition,
  SqliteWorkflowStorage,
  Workflow,
} from "../../lib/workflow";
import { createOperationCatalog } from "../../lib/workflow-operations";
import { researchModelRefs } from "../../lib/workflow-operations/models";
import { graph as fixtureGraph, op, port } from "./fixture";

afterEach(() => {
  vi.unstubAllEnvs();
});

async function setup() {
  vi.stubEnv("STUDIO_MCP_GRANTS", "source.read,not-a-grant");
  vi.stubEnv("COMPANIES_HOUSE_KEY", undefined);
  const store = new Store(":memory:");
  onTestFinished(() => store.db.close());
  const storage = new SqliteWorkflowStorage(store);
  const dependencies = {
    findData: (name: string, revision: number) => storage.data(name, revision),
  };
  const catalog = createOperationCatalog(dependencies);
  const workflow = new Workflow({ storage, catalog });
  const mcp = createMcpServer(
    { storage, workflow, catalog, dependencies, models: { missing: [] } },
    new AbortController().signal,
  );
  const client = new Client({ name: "preflight-test", version: "1" });
  const [near, far] = InMemoryTransport.createLinkedPair();
  await mcp.connect(far);
  await client.connect(near);
  onTestFinished(async () => {
    await client.close();
    await mcp.close();
  });
  async function preflight(graph: string, revision = 1) {
    const result = await client.callTool({
      name: "preflight_graph",
      arguments: { graph, revision },
    });
    const [{ text }] = result.content as { text: string }[];
    if (result.isError) throw Error(text);
    return JSON.parse(text);
  }
  return { client, preflight, store, storage, workflow, dependencies };
}

test("MCP replay correlates changed items without exposing keys, outputs or effect text", async () => {
  const { client, workflow } = await setup();
  const ref = await workflow.save(
    fixtureGraph(
      "replay",
      {},
      { result: port("market") },
      [
        op("brief", "define-market", {
          name: "Advisers",
          question: "Which firms fit?",
          jurisdiction: "GB",
          industries: ["70229"],
        }),
      ],
      ["brief.market > output.result"],
    ),
    0,
  );
  const run = await workflow.start({
    ...ref,
    event: { id: "replay", type: "fixture" },
    inputs: {},
  });
  const replay = vi.spyOn(workflow, "replay");
  const call = () =>
    client.callTool({ name: "replay_run", arguments: { run: run.id } });
  expect((await call()).isError).toBe(true);
  expect(replay).not.toHaveBeenCalled();
  await workflow.work();
  expect((await call()).isError).toBeFalsy();
  const first = ["each", "item:https://fixture.example/private-item", "read"];
  const second = ["each", "item:private-quote", "read"];
  replay.mockResolvedValue({
    status: "incomplete",
    outputs: { secret: "private-output" },
    changes: [first, second].map((path) => ({
      path,
      before: "found",
      after: null,
    })),
    missing: [
      { path: second, reason: 'No result was recorded for "private-effect"' },
      { path: first, reason: "No decision was recorded for this review" },
    ],
  });
  const result = await call();
  expect(result.isError).toBeFalsy();
  const [{ text }] = result.content as { text: string }[];
  expect(text).not.toMatch(/private-|fixture\.example/);
  expect(JSON.parse(text)).toMatchObject({
    status: "incomplete",
    changes: [
      { path: ["each", "item:1", "read"], before: "found", after: null },
      { path: ["each", "item:2", "read"] },
    ],
    missing: [
      { path: ["each", "item:2", "read"], reason: "Missing recorded result" },
      { path: ["each", "item:1", "read"], reason: "Missing review decision" },
    ],
  });
  replay.mockRejectedValueOnce(Error("private-error"));
  const failed = await call();
  expect(failed.isError).toBe(true);
  expect(JSON.stringify(failed.content)).not.toContain("private-error");
});

test("preflight refuses an absent revision without creating a graph", async () => {
  const { client, storage, preflight } = await setup();
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  for (const retired of [
    "plan_research",
    "plan_company_research",
    "plan_enrichment",
  ])
    expect(names).not.toContain(retired);
  const listed = await client.callTool({ name: "list_graphs", arguments: {} });
  expect(JSON.parse((listed.content as { text: string }[])[0].text)).toEqual(
    [],
  );
  expect(
    tools.find((tool) => tool.name === "preflight_graph")?.annotations
      ?.readOnlyHint,
  ).toBe(true);
  await expect(preflight("absent")).rejects.toThrow(
    "Unknown graph or revision",
  );
  expect(await storage.graphs()).toEqual([]);
});

const child = (tool: string) =>
  graphDefinition.parse({
    schemaVersion: 1,
    id: "reader",
    name: "Read a source",
    inputs: {},
    outputs: {
      answer: { type: "data:finding@1", required: false },
      unanswered: { type: "unanswered", required: false },
    },
    nodes: [
      {
        id: "read",
        title: "Read",
        kind: "operation",
        operation: "agent",
        revision: 4,
        config: {
          goal: "Check the supplied source.",
          stopConditions: ["Stop when the evidence runs out."],
          model: researchModelRefs.reader,
          tools: [tool],
          sites: tool === "read-page" ? ["library.example"] : [],
          prompt: "private example prompt",
          inputs: [],
          outputs: [{ name: "answer", type: "data:finding@1" }],
        },
      },
    ],
    edges: ["answer", "unanswered"].map((port) => ({
      id: port,
      from: { node: "read", port },
      to: { node: "output", port },
    })),
  });

test("preflight checks the pinned agent and its selected tools without writing or dispatching", async () => {
  const { preflight, storage, workflow, store } = await setup();
  await storage.saveData(
    dataDefinition.parse({
      id: "finding",
      name: "Finding",
      fields: [{ name: "claim", kind: "text" }],
    }),
    0,
  );
  const first = child("read-page");
  const body = await workflow.save(first, 0);
  await workflow.save(child("search-companies-house"), 1);
  await workflow.save(
    {
      ...first,
      id: "parent",
      nodes: [{ id: "read", title: "Read", kind: "subgraph", body }],
    },
    0,
  );
  const changes = () => store.db.prepare("select total_changes()").get();
  const before = changes();
  const start = vi.spyOn(workflow, "start");
  const report = await preflight("parent");
  expect(report).toEqual({
    mode: "live",
    verification: "configuration only",
    requiredGrants: ["model.call", "source.read"],
    allowedGrants: ["source.read"],
    missingGrants: ["model.call"],
    checks: [
      { graph: "parent", revision: 1, issues: [], missingDependencies: [] },
      {
        graph: "reader",
        revision: 1,
        issues: ['Node "read": agent model is not connected'],
        missingDependencies: [{ node: "read", missing: "page reader" }],
      },
    ],
  });
  expect(start).not.toHaveBeenCalled();
  expect(changes()).toEqual(before);
  expect(await storage.runs()).toEqual([]);
});

test("goal-only MCP planning checks access and refuses disconnected Eve before saving or running", async () => {
  const { client, storage } = await setup();
  const ask = async (extra = {}) => {
    const result = await client.callTool({
      name: "ask_eve",
      arguments: { goal: "Research a potential audience", ...extra },
    });
    expect(result.isError).toBe(true);
    return JSON.stringify(result.content);
  };
  expect(await ask()).toContain("model.call grant");
  vi.stubEnv("STUDIO_MCP_GRANTS", "model.call");
  expect(await ask()).toContain("Eve is not connected");
  expect(await ask({ selected: "absent" })).toContain(
    "original graph definition",
  );
  expect(await ask({ reviewRun: "unknown" })).toContain(
    "original graph definition",
  );
  expect(await storage.graphs()).toEqual([]);
  expect(await storage.runs()).toEqual([]);
});

test("MCP planning refuses an ungranted model before invoking Eve", async () => {
  const { client, storage } = await setup();
  const response = await client.callTool({
    name: "ask_eve",
    arguments: {
      goal: "Research this market",
      definition: {
        schemaVersion: 1,
        id: "fresh",
        name: "Draft",
        nodes: [],
        edges: [],
        inputs: {},
        outputs: {},
      },
    },
  });
  expect(response.isError).toBe(true);
  expect(response.content).toEqual([
    expect.objectContaining({
      text: expect.stringContaining("model.call grant"),
    }),
  ]);
  expect(await storage.runs()).toEqual([]);
  expect(await storage.graphs()).toEqual([]);
});
