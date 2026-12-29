import {
  CompiledStateGraph,
  getConfig,
  getCurrentTaskInput,
} from "@langchain/langgraph";
import { expect, test, vi } from "vitest";
import { compileWorkflow } from "../../lib/workflow/langgraph";
import { Program, pause, type Host } from "../../lib/workflow/compile";
import { LeaseLost } from "../../lib/workflow/storage";
import {
  add,
  both,
  catalogOf,
  emit,
  graph,
  maybe,
  number,
  op,
  operation,
  review,
  threshold,
} from "./fixture";
import {
  connect,
  save,
  start,
  statuses,
  summary,
  workspace,
} from "./workspace";

test("an uneven LangGraph fan-in waits for a skipped branch and optional late evidence exactly once", async () => {
  const visits: unknown[] = [];
  const views: unknown[] = [];
  const join = operation(
    "join",
    { inputs: { main: number, extra: maybe }, outputs: { out: number } },
    async (_, { inputs }) => {
      visits.push(getConfig().metadata?.langgraph_node);
      views.push(getCurrentTaskInput());
      return emit(Number(inputs.main) + Number(inputs.extra ?? 0));
    },
  );
  const definition = graph(
    "uneven",
    { n: number },
    { result: number, low: maybe },
    [
      op("fork", "threshold", { min: 5 }),
      op("direct", "add", { by: 0 }),
      op("long", "add", { by: 1 }),
      op("later", "add", { by: 1 }),
      op("combine", "join"),
    ],
    [
      "input.n > fork.in",
      "input.n > direct.in",
      "fork.low > output.low",
      "fork.high > long.in",
      "long.out > later.in",
      "direct.out > combine.main",
      "later.out > combine.extra",
      "combine.out > output.result",
    ],
  );
  const catalog = catalogOf(add, threshold, join);
  const { graph: app } = compileWorkflow(definition, [], catalog);
  expect(app).toBeInstanceOf(CompiledStateGraph);
  expect(app.checkpointer).toBe(false);
  const actual = await app.getGraphAsync();
  expect(actual.edges).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        source: "fork",
        target: "long",
        conditional: true,
      }),
      expect.objectContaining({
        source: "fork",
        target: "$skip.long",
        conditional: true,
      }),
      expect.objectContaining({
        source: "$settled.direct",
        target: "$join.combine",
      }),
      expect.objectContaining({
        source: "$settled.later",
        target: "$join.combine",
      }),
      expect.objectContaining({
        source: "$join.combine",
        target: "combine",
        conditional: true,
      }),
    ]),
  );
  const s = connect(workspace(), catalog);
  const ref = await save(s, definition);
  for (const n of [3, 9876543]) {
    const { id } = await s.workflow.start({
      ...ref,
      inputs: { n },
      event: { id: String(n), type: "fixture" },
    });
    await s.drain();
    expect(await summary(s, id)).toMatchObject({
      status: "complete",
      outputs: { result: n > 5 ? 2 * n + 2 : n },
    });
    expect(await statuses(s, id)).toMatchObject({
      long: n > 5 ? "complete" : "skipped",
      later: n > 5 ? "complete" : "skipped",
    });
    expect((await s.workflow.replay(id)).status).toBe("same");
  }
  expect(visits).toEqual(Array(4).fill("combine"));
  expect(JSON.stringify(views)).not.toContain("9876543");
  expect(views[0]).toMatchObject({
    $ports: { long: [], later: [], direct: ["out"] },
  });
});

test("a one-parent approval and a parallel two-parent join both settle before suspension", async () => {
  const joined = vi.fn(both.run);
  const file = workspace();
  const catalog = catalogOf(add, review, { ...both, run: joined });
  const first = connect(file, catalog);
  const definition = graph(
    "peers",
    { n: number },
    { total: number, decision: number },
    [
      op("a", "add", { by: 1 }),
      op("b", "add", { by: 2 }),
      op("gate", "review"),
      op("sum", "both"),
    ],
    [
      "input.n > a.in",
      "input.n > b.in",
      "a.out > gate.in",
      "a.out > sum.a",
      "b.out > sum.b",
      "gate.approved > output.decision",
      "gate.rejected > output.decision",
      "sum.out > output.total",
    ],
  );
  const id = await start(first, await save(first, definition), { n: 4 });
  expect(await statuses(first, id)).toMatchObject({
    gate: "held",
    sum: "complete",
  });
  expect(joined).toHaveBeenCalledTimes(1);
  first.store.db.close();
  const next = connect(file, catalog);
  const [hold] = await next.storage.holds(id);
  await next.storage.decide(hold.id, {
    by: "Test",
    choice: "approved",
    note: "Reviewed",
  });
  await next.drain();
  expect(joined).toHaveBeenCalledTimes(1);
  expect(await summary(next, id)).toMatchObject({
    status: "complete",
    outputs: { total: 11, decision: 5 },
  });
  expect((await next.workflow.replay(id)).status).toBe("same");
});

test("lease loss drains in-flight LangGraph peers, takes precedence over a hold and never enters a successor", async () => {
  const graphDefinition = graph(
    "drain",
    { n: number },
    { result: number },
    [
      op("lost", "add", { by: 1 }),
      op("slow", "add", { by: 1 }),
      op("pause", "add", { by: 1 }),
      op("child", "add", { by: 1 }),
    ],
    [
      "input.n > lost.in",
      "input.n > slow.in",
      "input.n > pause.in",
      "slow.out > child.in",
      "child.out > output.result",
      "lost.out > output.result",
      "pause.out > output.result",
    ],
  );
  const visited: string[] = [];
  const lost = new LeaseLost();
  const host: Host = {
    signal: new AbortController().signal,
    note: vi.fn(),
    async operation(node) {
      if (node.id === "lost") throw lost;
      if (node.id === "pause") pause();
      await new Promise((resolve) => setTimeout(resolve, 5));
      visited.push(node.id);
      return { port: "out", value: 1 };
    },
  };
  await expect(
    new Program([], catalogOf(add), host).run(graphDefinition, { n: 1 }),
  ).rejects.toBe(lost);
  expect(visited).toEqual(["slow"]);
  expect(host.note).not.toHaveBeenCalled();
});

test("the compiled graph supports long validated chains and a historical constructor ID", async () => {
  const ids = Array.from({ length: 36 }, (_, i) =>
    i === 8 ? "constructor" : "card-" + i,
  );
  const steps = ids.map((id) => op(id, "add", { by: 1 }));
  const edges = ids.map(
    (id, i) => (i ? ids[i - 1] + ".out" : "input.n") + " > " + id + ".in",
  );
  const definition = graph("deep", { n: number }, { result: number }, steps, [
    ...edges,
    ids.at(-1) + ".out > output.result",
  ]);
  const s = connect(workspace(), catalogOf(add));
  const id = await start(s, await save(s, definition), { n: 2 });
  expect(await summary(s, id)).toMatchObject({
    status: "complete",
    outputs: { result: 38 },
  });
  expect((await s.workflow.replay(id)).status).toBe("same");
});
