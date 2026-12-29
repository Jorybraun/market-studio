import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it, onTestFinished } from "vitest";
import { createAgentModels } from "../../lib/agents/workflow-models/agents";
import { Ingest } from "../../lib/ingest/store";
import { Store } from "../../lib/store";
import { createMcpServer } from "../../lib/mcp/server";
import {
  SqliteWorkflowStorage,
  Workflow,
  type GraphDefinition,
  type Json,
} from "../../lib/workflow";
import { handle } from "../../lib/workflow-api";
import { loadLibrary } from "../../lib/workflow/graph";
import { buildManifest } from "../../lib/workflow/manifest";
import {
  createOperationCatalog,
  portTypes,
} from "../../lib/workflow-operations";
import { type Workspace } from "../../app/components/graph-studio/model";
import { graph, op, body, port } from "../workflow/fixture";
import {
  pagesGraph,
  pagesJourney,
  recordLocalPages,
  exits,
  grant,
  share,
  send,
} from "./source-documents";

function local() {
  const db = new Store(":memory:");
  onTestFinished(() => db.db.close());
  const ingest = new Ingest(db);
  const storage = new SqliteWorkflowStorage(db);
  const catalog = createOperationCatalog({
    ingest,
    driveSources: (id) => recordLocalPages(ingest, id),
  });
  const workflow = new Workflow({ storage, catalog });
  async function finish(
    def: GraphDefinition,
    inputs: Record<string, Json> = {},
  ) {
    expect(await workflow.check(def)).toEqual([]);
    const saved = await workflow.save(def, 0);
    const run = await workflow.start({
      ...saved,
      inputs,
      event: { type: "manual", id: def.id },
      grants: grant,
    });
    while (await workflow.work());
    return (await storage.run(run.id))!;
  }
  return { db, ingest, storage, catalog, workflow, finish };
}

it("hands verified website excerpts to Eve's documents boundary with changed evidence, omissions, no usable pages and offline replay", async () => {
  const { storage, ingest } = local();
  await pagesJourney(storage, ingest);
});

it.each([
  [" ".repeat(130) + "hidden", null],
  ["open\nContact person@example.org", "open"],
  ["open\nCookie notice", "open"],
  ["a ".repeat(59) + "e\u0301" + "👩‍🔧", "a ".repeat(59) + "e\u0301"],
  ["a ".repeat(59) + "👩‍🔧 workshop", "a ".repeat(59)],
] as const)(
  "keeps a usable exact excerpt without exposing a footer or splitting a character (%#)",
  async (text, expected) => {
    const { storage, ingest } = local();
    const workflow = new Workflow({
      storage,
      catalog: createOperationCatalog({
        ingest,
        driveSources: (id) =>
          recordLocalPages(ingest, id, "open", false, undefined, text),
      }),
    });
    const ref = await workflow.save(pagesGraph("bounded"), 0);
    const run = await workflow.start({
      ...ref,
      event: { type: "manual", id: "limits" },
      inputs: {},
      grants: grant,
    });
    while (await workflow.work());
    const result = portTypes.documents.parse(
      (await storage.run(run.id))?.outputs?.partial,
    );
    const west = result.documents.find((d) => d.source === "west.example.org");
    expect(west?.text ?? null).toBe(expected);
    expect(result.request).toMatchObject({
      saved: "2",
      withheld: expected ? "0" : "1",
      shortened: expected ? "1" : "0",
      gaps: "0",
    });
    expect(JSON.stringify(result)).not.toContain("@");
  },
);

it("honors page and text bounds without turning omitted pages into negative evidence", async () => {
  const { storage, ingest } = local();
  const workflow = new Workflow({
    storage,
    catalog: createOperationCatalog({
      ingest,
      driveSources: (id) => recordLocalPages(ingest, id, "open, ".repeat(60)),
    }),
  });
  const definition = pagesGraph("capped");
  definition.nodes[3] = op("pages", "documents-from-sources", {
    maxPages: 1,
    charactersPerPage: 100,
  });
  const ref = await workflow.save(definition, 0);
  const run = await workflow.start({
    ...ref,
    event: { type: "manual", id: "one" },
    inputs: {},
    grants: grant,
  });
  while (await workflow.work());
  const value = portTypes.documents.parse(
    (await storage.run(run.id))?.outputs?.partial,
  );
  expect(value.documents).toHaveLength(1);
  expect(value.documents[0].text).toHaveLength(100);
  expect(value.request).toMatchObject({
    saved: "2",
    shortened: "1",
    capped: "1",
    withheld: "0",
  });
  expect(value.problem).toContain("unknown");
});

it("rejects a supplied run, a subgraph relay and an adjacent collector while preserving old unsealed replay", async () => {
  const { db, storage, workflow, finish, catalog } = local();
  const draft = pagesGraph("legacy");
  const outputLinks = [
    "collect.collected > output.saved",
    "collect.partial > output.saved",
    "collect.unknown > output.saved",
  ];
  const legacy = graph(
    "legacy",
    {},
    { saved: port("source-run") },
    draft.nodes.slice(0, 3),
    [
      "scope.market > sites.market",
      "sites.sources > collect.sources",
      ...outputLinks,
    ],
  );
  const earlier = await finish(legacy);
  expect(earlier.status).toBe("complete");
  // Only the disposable database is modified to represent a pre-seal receipt.
  db.db.exec("drop trigger workflow_effects_update");
  db.write("update workflow_effects set receipt=value where run=?", earlier.id);
  expect(await workflow.replay(earlier.id)).toMatchObject({
    status: "same",
    changes: [],
    missing: [],
  });
  await workflow.save(draft, 1);
  expect(await workflow.replay(earlier.id, 2)).toMatchObject({
    status: "incomplete",
  });
  const inputs = { saved: port("source-run") };
  const copied = { saved: earlier.outputs!.saved };
  async function rejected(
    definition: GraphDefinition,
    inputs: Record<string, Json> = {},
  ) {
    const reason = "Connect run directly";
    const issues = await workflow.check(definition);
    expect(issues.join()).toContain(reason);
    // A previously queued graph can predate authoring checks. Keep the
    // runtime denial exercised using its own immutable definition and pins.
    const ref = await storage.saveGraph(definition, 0);
    const start = {
      ...ref,
      inputs,
      event: { type: "manual", id: definition.id },
      grants: grant,
    };
    await expect(workflow.start(start)).rejects.toThrow(reason);
    const library = await loadLibrary(definition, (ref) => storage.graph(ref));
    const queued = await storage.createRun({
      ...start,
      id: "queued-" + definition.id,
      asOf: "2026-12-29T00:00:00.000Z",
      seed: "queued",
      manifest: buildManifest(
        [{ revision: ref.revision, definition }, ...library],
        catalog,
        {},
      ),
    });
    while (await workflow.work());
    return (await storage.run(queued.id))!;
  }
  const injected = await rejected(
    graph("copy", inputs, exits, [share], ["input.saved > pages.run", ...send]),
    copied,
  );
  expect(injected.error).toContain("original Collect");
  expect(await storage.effects(injected.id)).toHaveLength(0);
  const relay = await rejected(
    graph(
      "relay",
      {},
      exits,
      [body("child", "subgraph", "legacy"), share],
      ["child.saved > pages.run", ...send],
    ),
  );
  expect(relay.error).toContain("original Collect");
  const sibling = await rejected(
    graph(
      "sibling",
      inputs,
      { ...exits, ...legacy.outputs },
      [...legacy.nodes, share],
      [
        "scope.market > sites.market",
        "sites.sources > collect.sources",
        ...outputLinks,
        "input.saved > pages.run",
        ...send,
      ],
    ),
    copied,
  );
  expect(sibling.error).toContain("original Collect");
});

it.each([
  "https://west.example.org/notices?signature=PRIVATE",
  "https://other.example.org/notices",
  "https://127.0.0.1/notices",
  "https://west.example.org/other",
])(
  "withholds a page after an unsafe or out-of-scope redirect through %s",
  async (redirect) => {
    const { ingest, storage } = local();
    const workflow = new Workflow({
      storage,
      catalog: createOperationCatalog({
        ingest,
        driveSources: (id) =>
          recordLocalPages(ingest, id, "open", false, redirect),
      }),
    });
    const ref = await workflow.save(pagesGraph("restricted"), 0);
    const run = await workflow.start({
      ...ref,
      event: { type: "manual", id: "redirect" },
      inputs: {},
      grants: grant,
    });
    while (await workflow.work());
    const result = await storage.run(run.id);
    expect(result?.status).toBe("complete");
    expect(Object.keys(result!.outputs!)).toEqual(["unavailable"]);
    expect(JSON.stringify(result?.outputs)).not.toContain(redirect);
  },
);

it("uses the actual nested pass and refuses a previous pass receipt even for identical inputs", async () => {
  const { db, workflow, storage, finish } = local();
  const child = pagesGraph("inner");
  await workflow.save(child, 0);
  // Repeat the same pinned collection twice inside a nested body. The
  // source arguments are identical but each invocation owns its receipt.
  const loopBody = graph(
    "repeat",
    { state: port("documents") },
    { continue: port("documents", false), complete: port("documents", false) },
    [body("inner", "subgraph", "inner")],
    ["inner.complete > output.continue", "inner.partial > output.complete"],
  );
  expect(await workflow.check(loopBody)).toEqual([]);
  await workflow.save(loopBody, 0);
  const repeated = await finish(
    graph(
      "twice",
      { seed: port("documents") },
      { out: port("documents") },
      [body("turn", "loop", "repeat", { maxIterations: 2 })],
      [
        "input.seed > turn.state",
        "turn.complete > output.out",
        "turn.exhausted > output.out",
      ],
    ),
    {
      seed: {
        tool: "empty",
        request: {},
        documents: [],
        total: null,
        problem: null,
      },
    },
  );
  expect(repeated.status).toBe("complete");
  const [one, two] = await storage.effects(repeated.id);
  expect(one.path).toEqual(["turn", "pass:1", "inner", "collect"]);
  expect(two.path).toEqual(["turn", "pass:2", "inner", "collect"]);
  expect(one.inputHash).toBe(two.inputHash);
  expect(one.value).not.toEqual(two.value);
  expect(await workflow.replay(repeated.id)).toMatchObject({ status: "same" });
  db.db.exec("drop trigger workflow_effects_update");
  db.write(
    "update workflow_effects set value=?,receipt=? where run=? and path=?",
    JSON.stringify(one.value),
    JSON.stringify(one.receipt),
    repeated.id,
    JSON.stringify(two.path),
  );
  expect(await workflow.replay(repeated.id)).toMatchObject({
    status: "incomplete",
    outputs: null,
  });
});

it.each([
  "version",
  "text",
  "raw",
  "locator",
  "receipt",
  "grants",
  "coverage",
  "nonce",
])("refuses %s drift on replay of a direct collection", async (change) => {
  const { db, storage, workflow, finish, ingest } = local();
  const good = await finish(pagesGraph("tamper"));
  expect(good.status).toBe("complete");
  const [{ id }] = ingest.runs();
  if (change === "version") {
    const version = ingest.version(ingest.run(id).version);
    const other = ingest.save(version, 1);
    db.write("update ingest_runs set version=? where id=?", other, id);
  } else if (change === "raw") {
    db.db.exec("drop trigger ingest_blobs_update");
    db.write("update ingest_blobs set body=?", Buffer.from("changed"));
  } else if (change === "text" || change === "locator") {
    db.db.exec("drop trigger ingest_documents_update");
    db.write(
      change === "text"
        ? "update ingest_documents set text='changed'"
        : "update ingest_documents set observed='2024-01-01T00:00:00.000Z'",
    );
  } else if (change === "receipt") {
    db.db.exec("drop trigger workflow_effects_update");
    db.write("update workflow_effects set receipt=value where run=?", good.id);
  } else if (change === "grants")
    ingest.event(id, null, "Run started", { allowed: [] });
  else if (change === "nonce")
    db.write("update ingest_runs set nonce='different-pass' where id=?", id);
  else
    db.write("update ingest_sources set requests=requests+1 where run=?", id);
  const report = await workflow.replay(good.id);
  expect(report).toMatchObject({ status: "incomplete", outputs: null });
  expect(await storage.effects(good.id)).toHaveLength(1);
});

it("exposes one editable operation in Studio and MCP and refuses an ungranted two-card Eve consumer graph before dispatch", async () => {
  const { storage, ingest } = local();
  const dependencies = {
    ingest,
    agentModels: createAgentModels({}),
    findData: (id: string, revision: number) => storage.data(id, revision),
  };
  const catalog = createOperationCatalog(dependencies);
  const workflow = new Workflow({ catalog, storage });
  const server = {
    catalog,
    storage,
    workflow,
    dependencies,
    models: { missing: [] },
  };
  const signal = new AbortController().signal;
  const studio = (await handle(
    server,
    { op: "open", workspace: crypto.randomUUID() },
    signal,
  )) as Workspace;
  const operation = "documents-from-sources";
  const entry = studio.catalog.find((c) => c.id === operation)!;
  expect(entry).toMatchObject({
    revision: 1,
    defaultConfig: { maxPages: 6, charactersPerPage: 1000 },
    grants: ["source.read"],
  });
  const mcp = createMcpServer(server, signal);
  const client = new Client({ name: "review", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await mcp.connect(a);
  await client.connect(b);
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
  expect(await call("list_operations", {})).toContainEqual(
    expect.objectContaining({ id: operation }),
  );
  expect(await call("get_operation", { operation })).toMatchObject({
    defaultConfig: entry.defaultConfig,
    effect: "read",
    grants: ["source.read"],
    ports: {
      inputs: { run: port("source-run") },
      outputs: {
        complete: port("documents"),
        partial: port("documents"),
        unavailable: port("unanswered"),
      },
    },
  });
  const { type } = await call("save_data", {
    baseRevision: 0,
    definition: {
      id: "review",
      name: "Review",
      fields: [{ name: "finding", kind: "text" }],
    },
  });
  const { defaultConfig } = await call("get_operation", {
    operation: "agent",
    revision: 4,
  });
  const def = pagesGraph("handoff");
  for (const name of ["read", "challenge"]) {
    const node = op(name, "agent", {
      ...defaultConfig,
      goal: name + " the notices",
      inputs: [{ name: "evidence", type: "documents", required: true }],
      outputs: [{ name: "reported", type }],
    });
    if (node.kind === "operation") node.revision = 4;
    def.nodes.push(node);
    def.outputs[name] = port(type, false);
    const missing = name + "Missing";
    def.outputs[missing] = port("unanswered", false);
    def.edges.push({
      id: "gap-" + name,
      from: { node: name, port: "unanswered" },
      to: { node: "output", port: missing },
    });
    for (const [from, to] of [
      ["complete", "evidence"],
      ["partial", "evidence"],
      ["reported", name],
    ]) {
      const result = from === "reported";
      def.edges.push({
        id: "link-" + name + "-" + from,
        from: { node: result ? name : "pages", port: from },
        to: { node: result ? "output" : name, port: to },
      });
    }
  }
  expect(await workflow.check(def)).toEqual([]);
  const ref = await workflow.save(def, 0);
  expect(await workflow.grantsFor(ref)).toEqual(["model.call", "source.read"]);
  await expect(
    workflow.start({
      ...ref,
      event: { id: "denied", type: "manual" },
      inputs: {},
      grants: grant,
    }),
  ).rejects.toThrow("model.call");
  expect(ingest.runs()).toHaveLength(0);
  expect(await storage.runs()).toHaveLength(0);
});
