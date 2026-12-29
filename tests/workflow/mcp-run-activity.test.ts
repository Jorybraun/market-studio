import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, onTestFinished, test, vi } from "vitest";
import { createMcpServer } from "../../lib/mcp/server";
import {
  body,
  catalogOf,
  emit,
  graph,
  number,
  op,
  operation,
  port,
} from "./fixture";
import { connect, save, start, workspace } from "./workspace";

test("MCP attributes repeated reads to distinct pinned bodies without exporting concrete identities or changing the run", async () => {
  const secret = "private-activity-test";
  const read = vi.fn(async () => ({
    value: 7,
    costMicros: null,
    receipt: { secret },
  }));
  const record = operation(
    "read",
    { inputs: { in: number }, outputs: { out: number } },
    async (ctx) => {
      const n = await ctx.effect(
        {
          key: secret,
          grant: "companies-house.read",
          input: secret,
          maxCostMicros: 0,
        },
        read,
      );
      return emit(n);
    },
    { effect: "read", grants: ["companies-house.read"] },
  );
  const catalog = catalogOf(record);
  const s = connect(workspace(), catalog, {
    dependencies: { data: "test", adapter: secret },
  });
  const worker = graph(
    "worker",
    { item: number },
    { result: number },
    [op("read")],
    ["input.item > read.in", "read.out > output.result"],
  );
  const each = graph(
    "batch",
    { items: port("Item<number>[]") },
    { out: port("ItemResult<number>[]") },
    [
      body("each", "foreach", "worker", {
        concurrency: 1,
        maxItems: 5,
        onItemFailure: "stop",
      }),
    ],
    ["input.items > each.items", "each.results > output.out"],
  );
  const root = graph(
    "root",
    each.inputs,
    { left: each.outputs.out, right: each.outputs.out },
    [body("left", "subgraph", "batch"), body("right", "subgraph", "batch")],
    [
      "input.items > left.items",
      "input.items > right.items",
      "left.out > output.left",
      "right.out > output.right",
    ],
  );
  const ref = await save(s, worker, each, root);
  const run = await start(
    s,
    ref,
    {
      items: [
        { key: secret, value: 41 },
        { key: "https://example.test/" + secret, value: 43 },
      ],
    },
    [
      { id: "companies-house.read", budgetMicros: 0 },
      { id: secret, budgetMicros: 935178 },
    ],
  );
  await s.workflow.save({ ...worker, nodes: [op("later")], edges: [] }, 1);
  expect(read).toHaveBeenCalledTimes(4);
  const mcp = createMcpServer(
    { ...s, catalog, dependencies: {}, models: { missing: [] } },
    new AbortController().signal,
  );
  const client = new Client({ name: "activity", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await mcp.connect(a);
  await client.connect(b);
  onTestFinished(async () => {
    await client.close();
    await mcp.close();
  });
  const call = (args: Record<string, unknown>) =>
    client.callTool({ name: "inspect_run", arguments: { run, ...args } });
  const spies = [
    vi.spyOn(s.storage, "run"),
    vi.spyOn(s.storage, "trace"),
    vi.spyOn(s.storage, "effects"),
    vi.spyOn(s.storage, "outcomes"),
    vi.spyOn(s.workflow, "start"),
    vi.spyOn(s.workflow, "replay"),
  ];
  const changes = () => s.store.db.prepare("select total_changes() n").get()?.n;
  const before = changes();
  for (const focus of ["left", "right"]) {
    const path = [focus, "each", "item:*", "read"];
    const response = await call({ activityPath: path });
    expect(response.isError).toBeFalsy();
    const [{ text }] = response.content as { text: string }[];
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40960);
    expect(text).not.toMatch(
      /private-|935178|example\.test|companies-house\.read|receipt|later|adapter|[0-9a-f]{64}/,
    );
    const report = JSON.parse(text);
    expect(report.effects).toMatchObject({
      sourceReads: 4,
      done: 4,
      unpriced: 4,
      reportedCostMicros: 0,
    });
    expect(report.activity.cards[0].path).toEqual(path);
    expect(report.activity.cards).toHaveLength(2);
    for (const card of report.activity.cards)
      expect(card).toMatchObject({
        graph: "worker",
        revision: 1,
        operation: "read",
        invocations: 2,
        skipped: 0,
        effects: { sourceReads: 2, done: 2, unpriced: 2 },
      });
    expect(report.activity.unattributed.sourceReads).toBe(0);
  }
  for (const args of [
    { activityPath: ["left", "each", "item:" + secret, "read"] },
    { activityPath: ["pass:1"] },
    { grants: [secret] },
  ]) {
    const response = await call(args);
    expect(response.isError).toBe(true);
    expect(JSON.stringify(response.content)).not.toContain(secret);
  }
  for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledTimes(4);
  expect(changes()).toBe(before);
});
