import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, onTestFinished, test, vi } from "vitest";
import { createMcpServer } from "../../lib/mcp/server";
import { handle } from "../../lib/workflow-api";
import { command } from "../../app/components/graph-studio/model";
import { add, body, catalogOf, graph, number, op, port } from "./fixture";
import { connect, save, start, workspace } from "./workspace";

async function setup() {
  const catalog = catalogOf(add);
  const s = connect(workspace(), catalog, {
    dependencies: { data: "test", model: "private-model" },
  });
  const server = { ...s, catalog, dependencies: {}, models: { missing: [] } };
  const signal = new AbortController().signal;
  const mcp = createMcpServer(server, signal);
  const client = new Client({ name: "route-check", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await mcp.connect(a);
  await client.connect(b);
  onTestFinished(async () => {
    await client.close();
    await mcp.close();
  });
  const child = graph(
    "worker",
    { item: number },
    { result: number },
    [op("process", "add", { by: 5 })],
    ["input.item > process.in", "process.out > output.result"],
  );
  const root = graph(
    "work",
    { items: port("Item<number>[]") },
    { results: port("ItemResult<number>[]") },
    [
      body("each", "foreach", "worker", {
        maxItems: 10,
        concurrency: 2,
        onItemFailure: "stop",
      }),
    ],
    ["input.items > each.items", "each.results > output.results"],
  );
  const ref = await save(s, child, root);
  const run = await start(
    s,
    ref,
    { items: [{ key: "https://example.test/private-key", value: 37129564 }] },
    [{ id: "private-grant", budgetMicros: 37129564 }],
  );
  const path = ["each", "item:*", "process"];
  const check = {
    path,
    expected: [{ status: "complete", port: "out", invocations: 1 }],
  };
  const input = { cases: [{ run, checks: [check] }] };
  const call = (args: Record<string, unknown> = input) =>
    client.callTool({ name: "evaluate_run_routes", arguments: args });
  return { ...s, client, call, check, run, input, server, signal };
}

test("route_eval_is_read_only_and_replay_dispatches_nothing", async () => {
  const s = await setup();
  expect(
    (await s.client.listTools()).tools.find(
      (t) => t.name === "evaluate_run_routes",
    )?.annotations?.readOnlyHint,
  ).toBe(true);
  const changes = () => s.store.db.prepare("select total_changes() n").get()?.n;
  const before = changes();
  const spies = [
    vi.spyOn(s.workflow, "start"),
    vi.spyOn(s.workflow, "replay"),
    vi.spyOn(s.storage, "effects"),
    vi.spyOn(s.storage, "trace"),
    vi.spyOn(s.storage, "run"),
    vi.spyOn(s.storage, "outcomes"),
    vi.spyOn(s.storage, "outcome"),
  ];
  const response = await s.call();
  expect(response.isError).toBeFalsy();
  const report = JSON.parse((response.content as { text: string }[])[0].text);
  expect(report).toMatchObject({
    mode: "test",
    evidence: "Synthetic conformance",
    totals: { total: 1, matched: 1 },
    cases: [{ checks: [{ ...s.check, observed: s.check.expected }] }],
  });
  expect(JSON.stringify(report)).not.toMatch(
    /37129564|private-|example\.test|[0-9a-f]{64}/,
  );
  expect(report.limitation).toContain("quality are unverified");
  const request = command.parse({
    op: "evaluateRunRoutes",
    workspace: crypto.randomUUID(),
    ...s.input,
  });
  expect(await handle(s.server, request, s.signal)).toEqual(report);
  for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  expect(changes()).toBe(before);
  expect((await s.workflow.replay(s.run)).status).toBe("same");
  expect(changes()).toBe(before);
});

test("route_eval_never_exposes_private_item_keys_or_receipts", async () => {
  const s = await setup();
  for (const part of [
    "item:private-key",
    "item:1",
    "pass:private-quote",
    "*",
  ]) {
    const check = { ...s.check, path: ["each", part, "process"] };
    const result = await s.call({ cases: [{ run: s.run, checks: [check] }] });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).not.toMatch(/private-|37129564/);
  }
  vi.spyOn(s.storage, "runStructure").mockRejectedValueOnce(
    Error("private-receipt"),
  );
  const failure = await s.call();
  expect(failure.isError).toBe(true);
  expect(JSON.stringify(failure.content)).not.toContain("private-");
});

test("route_eval_rejects_caller_claimed_scores_and_quality", async () => {
  const s = await setup();
  for (const args of [
    { ...s.input, score: 100 },
    { ...s.input, grants: ["model.call"] },
    { cases: [{ ...s.input.cases[0], quality: "independent" }] },
    {
      cases: [
        { run: s.run, checks: [{ ...s.check, observed: s.check.expected }] },
      ],
    },
    {
      cases: [
        {
          run: s.run,
          checks: [
            {
              ...s.check,
              expected: [{ ...s.check.expected[0], verified: true }],
            },
          ],
        },
      ],
    },
  ]) {
    expect((await s.call(args)).isError).toBe(true);
    expect(
      command.safeParse({
        workspace: crypto.randomUUID(),
        op: "evaluateRunRoutes",
        ...args,
      }).success,
    ).toBe(false);
  }
});
