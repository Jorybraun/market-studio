import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { Ingest } from "../../lib/ingest/store";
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
import { starterGraphs } from "../../lib/workflow-templates";
import { testDependencies } from "../../lib/workflow-test-data";
import { graph as fixtureGraph, op, port } from "./fixture";

afterEach(() => {
  vi.unstubAllEnvs();
});

async function setup(fixture = false) {
  vi.stubEnv("STUDIO_TEST_DATA", fixture ? "1" : undefined);
  vi.stubEnv("STUDIO_MCP_GRANTS", "source.read,not-a-grant");
  vi.stubEnv("COMPANIES_HOUSE_KEY", undefined);
  const store = new Store(":memory:");
  onTestFinished(() => store.db.close());
  const storage = new SqliteWorkflowStorage(store);
  const dependencies = {
    ...(fixture ? testDependencies(store, new Ingest(store)) : {}),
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
        revision: 1,
        config: {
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

test("preflight distinguishes missing live research models and registry access from MCP grants", async () => {
  const { workflow, preflight } = await setup();
  vi.stubEnv(
    "STUDIO_MCP_GRANTS",
    "companies-house.read,source.read,model.call",
  );
  for (const graph of starterGraphs) await workflow.save(graph, 0);
  const report = await preflight("market-plan");
  expect(report.missingGrants).toEqual([]);
  expect(report.checks).toContainEqual(
    expect.objectContaining({
      graph: "research-company",
      missingDependencies: expect.arrayContaining([
        { node: "read", missing: "pinned reader model" },
        { node: "read", missing: "pinned verifier model" },
      ]),
    }),
  );
  expect(report.checks).toContainEqual(
    expect.objectContaining({
      graph: "find-companies",
      missingDependencies: expect.arrayContaining([
        { node: "register", missing: "Companies House credential" },
      ]),
    }),
  );
  vi.stubEnv("COMPANIES_HOUSE_KEY", "fictional-credential");
  const configured = JSON.stringify(await preflight("market-plan"));
  expect(configured).not.toContain("fictional-credential");
  expect(configured).not.toContain("Companies House credential");
  expect(configured).toContain("Companies House connector");
});

test("preflight catches connected reader and verifier models pinned to the wrong role", async () => {
  const { workflow, preflight } = await setup(true);
  const graph = structuredClone(
    starterGraphs.find((g) => g.id === "research-company")!,
  );
  const reader = graph.nodes.find((n) => n.id === "read");
  if (reader?.kind !== "operation") throw Error("Reader missing");
  const { reader: old, verifier } = reader.config;
  reader.config = { ...reader.config, reader: verifier, verifier: old };
  await workflow.save(graph, 0);
  const report = await preflight(graph.id);
  expect(report.checks[0].missingDependencies).toEqual([
    { node: "read", missing: "pinned reader model" },
    { node: "read", missing: "pinned verifier model" },
  ]);
});

test("preflight uses fixture dependencies and grants without reading a provider", async () => {
  const { workflow, preflight, dependencies } = await setup(true);
  const search = vi.spyOn(dependencies, "searchRegister");
  const read = vi.spyOn(dependencies, "readPage");
  for (const graph of starterGraphs) await workflow.save(graph, 0);
  const report = await preflight("market-plan");
  expect(report.mode).toBe("fixture");
  expect(report.requiredGrants).toEqual([
    "companies-house.read",
    "model.call",
    "source.read",
  ]);
  expect(report.missingGrants).toEqual([]);
  for (const check of report.checks) {
    expect(check.issues).toEqual([]);
    expect(check.missingDependencies).toEqual([]);
  }
  expect(search).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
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
