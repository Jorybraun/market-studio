import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GraphDefinition } from "../../lib/workflow";

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "studio-"));
  vi.stubEnv("STUDIO_DIRECTORY", directory);
  vi.stubEnv("STUDIO_TEST_DATA", "1");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

it("starts every listening graph once per event, with the event's data", async () => {
  const { workflowServer } = await import("../../lib/workflow-server");
  const { createMcpServer } = await import("../../lib/mcp/server");
  const server = await workflowServer();
  const { workflow, storage } = server;
  const client = new Client({ name: "test", version: "1" });
  const [near, far] = InMemoryTransport.createLinkedPair();
  await createMcpServer(server, new AbortController().signal).connect(far);
  await client.connect(near);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const [{ text }] = result.content as { text: string }[];
    if (result.isError) throw Error(text);
    return JSON.parse(text);
  };

  await call("save_data", {
    baseRevision: 0,
    definition: {
      id: "job",
      name: "Job",
      fields: [{ name: "title", kind: "text" }],
    },
  });
  const type = "data:job@1";
  const event = (id: string) => ({
    id,
    title: "Job posted",
    brief: "",
    kind: "operation" as const,
    operation: "event",
    revision: 1,
    config: { event: "Job posted", data: type },
  });
  const graph = (id: string): GraphDefinition => ({
    schemaVersion: 1,
    id,
    name: id,
    inputs: {},
    outputs: { job: { type, required: true } },
    nodes: [event("start")],
    edges: [
      {
        id: "a",
        from: { node: "start", port: "data" },
        to: { node: "output", port: "job" },
      },
    ],
  });
  for (const id of ["first", "second"])
    await call("save_graph", { definition: graph(id), baseRevision: 0 });
  expect(await call("list_events")).toMatchObject([
    { event: "Job posted", data: type, graph: "first" },
    { event: "Job posted", data: type, graph: "second" },
  ]);

  const data = { title: { value: "Analyst", evidence: [] } };
  const sent = { event: "Job posted", eventId: "job-7", data };
  const lead = {
    source: "Team post",
    url: "https://www.linkedin.com/example",
    observedAt: "2026-05-01",
    quote: "Analyst",
  };
  const rejected = await call("send_event", {
    ...sent,
    data: { title: { value: "Analyst", evidence: [lead] } },
  });
  expect(rejected).toMatchObject(
    ["first", "second"].map(() => ({
      problem: expect.stringContaining("Check an independent source"),
    })),
  );
  const partial = { ...lead, url: "//www.linkedin.com/posts/fixture" };
  expect(
    await call("send_event", {
      ...sent,
      data: { title: { value: "Analyst", evidence: [partial] } },
    }),
  ).toMatchObject([
    { problem: expect.stringContaining("absolute HTTP") },
    { problem: expect.stringContaining("absolute HTTP") },
  ]);
  expect(await storage.runs()).toHaveLength(0);
  const runs = await call("send_event", sent);
  expect(runs).toHaveLength(2);
  expect(
    (await call("send_event", sent)).map((r: { run: string }) => r.run),
  ).toEqual(runs.map((r: { run: string }) => r.run));
  expect(
    await call("send_event", {
      ...sent,
      data: { title: { value: "Clerk", evidence: [] } },
    }),
  ).toMatchObject([
    { problem: expect.stringContaining("different event") },
    {},
  ]);
  expect(
    await call("send_event", { ...sent, eventId: "job-8", data: { title: 1 } }),
  ).toMatchObject([{ problem: expect.stringContaining("Not valid") }, {}]);
  await expect(
    call("send_event", { ...sent, event: "Job removed" }),
  ).rejects.toThrow("No graph listens");

  // A new revision keeps the run it already started for this event.
  const edited = { ...graph("first"), name: "Edited" };
  await call("save_graph", { definition: edited, baseRevision: 1 });
  expect((await call("send_event", sent))[0]).toMatchObject({
    run: runs[0].run,
    revision: 1,
  });
  // A later listener cannot be given different data under the same ID.
  await call("save_graph", { definition: graph("third"), baseRevision: 0 });
  expect(
    (
      await call("send_event", {
        ...sent,
        data: { title: { value: "Clerk", evidence: [] } },
      })
    ).every((r: { problem?: string }) =>
      r.problem?.includes("different event"),
    ),
  ).toBe(true);
  const renamed = graph("first");
  renamed.nodes = [
    { ...event("start"), config: { event: "Job changed", data: type } },
  ];
  await call("save_graph", { definition: renamed, baseRevision: 2 });
  expect(await call("send_event", { ...sent, event: "Job changed" })).toEqual([
    expect.objectContaining({
      problem: expect.stringContaining("different event"),
    }),
  ]);
  const needy = graph("needy");
  needy.inputs = { extra: { type, required: true } };
  expect((await workflow.check(needy))[0]).toContain("must be optional");
  const { handle } = await import("../../lib/workflow-api");
  await expect(
    handle(
      server,
      {
        op: "start",
        workspace: crypto.randomUUID(),
        requestId: crypto.randomUUID(),
        graph: "outbound",
        revision: 1,
        event: "test",
        inputs: { packet: {} },
        grants: [],
      },
      new AbortController().signal,
    ),
  ).rejects.toThrow('cannot be given the input "packet"');

  while (await workflow.work());
  const run = (await storage.run(runs[0].run))!;
  expect(run).toMatchObject({ status: "complete", outputs: { job: data } });
  expect((await workflow.replay(run.id)).status).toBe("same");

  await expect(
    workflow.start({
      graph: "first",
      revision: 1,
      event: { id: "x", type: "Other" },
      inputs: {},
    }),
  ).rejects.toThrow('starts from the event "Job posted"');
  const twice = graph("twice");
  twice.nodes.push(event("again"));
  expect(await workflow.check(twice)).toContain(
    'Node "again": a graph can start from one event only',
  );
  const nested = graph("nested");
  nested.nodes = [
    {
      id: "start",
      title: "start",
      brief: "",
      kind: "subgraph",
      body: { graph: "first", revision: 1 },
    },
  ];
  nested.edges[0].from.port = "job";
  expect(await workflow.check(nested)).toEqual([
    expect.stringContaining("cannot run inside another graph"),
  ]);
});
