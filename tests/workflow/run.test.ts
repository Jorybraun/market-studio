import { describe, expect, test } from "vitest";
import {
  add,
  body,
  both,
  catalogOf,
  climb,
  emit,
  graph,
  maybe,
  number,
  op,
  operation,
  port,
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

const catalog = catalogOf(add, both, review, threshold);

const branch = graph(
  "branch",
  { in: number },
  { out: number },
  [
    op("check", "threshold", { min: 10 }),
    op("up", "add", { by: 100 }),
    op("down", "add", { by: -100 }),
    op("last", "add", { by: 1 }),
  ],
  [
    "input.in > check.in",
    "check.high > up.in",
    "check.low > down.in",
    "up.out > last.in",
    "down.out > last.in",
    "last.out > output.out",
  ],
);

describe("routing", () => {
  test.each([
    [12, 113, "down"],
    [3, -96, "up"],
  ])("%i takes one route and joins after it", async (input, out, skipped) => {
    const session = connect(workspace(), catalog);
    const id = await start(session, await save(session, branch), { in: input });
    expect(await summary(session, id)).toMatchObject({
      status: "complete",
      outputs: { out },
    });
    const trace = await statuses(session, id);
    expect(trace).toMatchObject({ [skipped]: "skipped", last: "complete" });
    expect(
      Object.values(trace).filter((status) => status === "skipped"),
    ).toHaveLength(1);
  });

  test("a changed saved rule changes the route", async () => {
    const session = connect(workspace(), catalog);
    await save(session, branch);
    const stricter = structuredClone(branch);
    stricter.nodes[0] = op("check", "threshold", { min: 20 });
    const ref = await session.workflow.save(stricter, 1);
    expect(ref.revision).toBe(2);
    const id = await start(session, ref, { in: 12 });
    expect((await summary(session, id)).outputs).toEqual({ out: -87 });
  });

  test("two values on one input fail that step", async () => {
    const session = connect(workspace(), catalog);
    const ref = await save(
      session,
      graph(
        "clash",
        { a: number, b: number },
        { out: number },
        [op("sum", "add", { by: 1 })],
        ["input.a > sum.in", "input.b > sum.in", "sum.out > output.out"],
      ),
    );
    const id = await start(session, ref, { a: 1, b: 2 });
    expect(await summary(session, id)).toMatchObject({
      status: "failed",
      error: 'sum: Input "in" received two values',
    });
  });

  test("a failed branch does not stop a parallel one, and retry continues", async () => {
    let broken = true;
    let calls = 0;
    const flaky = operation(
      "flaky",
      { inputs: { in: number }, outputs: { out: number } },
      async (_, { inputs }) => {
        if (broken) throw Error("Bad row");
        return emit(inputs.in);
      },
    );
    const slow = operation(
      "slow",
      { inputs: { in: number }, outputs: { out: number } },
      async (_, { inputs }) => {
        calls++;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return emit(inputs.in);
      },
    );
    const session = connect(workspace(), catalogOf(flaky, slow, both));
    const ref = await save(
      session,
      graph(
        "parallel",
        { in: number },
        { out: number },
        [op("flaky"), op("slow"), op("sum", "both")],
        [
          "input.in > flaky.in",
          "input.in > slow.in",
          "flaky.out > sum.a",
          "slow.out > sum.b",
          "sum.out > output.out",
        ],
      ),
    );
    const id = await start(session, ref, { in: 2 });
    expect(await summary(session, id)).toMatchObject({
      status: "failed",
      error: "flaky: Bad row",
    });
    expect(await statuses(session, id)).toEqual({
      flaky: "failed",
      slow: "complete",
    });
    broken = false;
    await session.workflow.retry(id);
    await session.drain();
    expect(await summary(session, id)).toMatchObject({
      status: "complete",
      outputs: { out: 4 },
    });
    expect(calls).toBe(1);
  });

  test("a missing required output fails instead of completing", async () => {
    const session = connect(workspace(), catalog);
    const definition = graph(
      "partial",
      { in: number },
      { high: number, low: number },
      [op("check", "threshold", { min: 10 })],
      [
        "input.in > check.in",
        "check.high > output.high",
        "check.low > output.low",
      ],
    );
    const id = await start(session, await save(session, definition), { in: 1 });
    expect(await summary(session, id)).toMatchObject({
      status: "failed",
      error: 'Required output "high" was not produced',
    });
  });
});

describe("composition", () => {
  const twice = (maxIterations: number) =>
    graph(
      "twice",
      { in: number },
      { done: maybe, spent: maybe },
      [body("climb", "loop", "climb", { maxIterations })],
      [
        "input.in > climb.state",
        "climb.complete > output.done",
        "climb.exhausted > output.spent",
      ],
    );

  test.each([
    [5, { done: 12 }, 3],
    [2, { spent: 8 }, 2],
  ])("a loop of at most %i passes gives %j", async (limit, outputs, passes) => {
    const session = connect(workspace(), catalog);
    const id = await start(session, await save(session, climb, twice(limit)), {
      in: 0,
    });
    expect(await summary(session, id)).toMatchObject({
      status: "complete",
      outputs,
    });
    const paths = Object.keys(await statuses(session, id));
    expect(paths.filter((path) => path.endsWith("/add"))).toEqual(
      Array.from({ length: passes }, (_, i) => `climb/pass:${i + 1}/add`),
    );
  });

  test("a plan reuses one pinned subgraph after its source is edited", async () => {
    const session = connect(workspace(), catalog);
    const plan = graph(
      "plan",
      { in: number },
      { out: number },
      [
        body("first", "subgraph", "branch"),
        body("second", "subgraph", "branch"),
      ],
      [
        "input.in > first.in",
        "first.out > second.in",
        "second.out > output.out",
      ],
    );
    const ref = await save(session, branch, plan);
    const edited = structuredClone(branch);
    edited.nodes[0] = op("check", "threshold", { min: 1000 });
    await session.workflow.save(edited, 1);
    const id = await start(session, ref, { in: 12 });
    expect((await summary(session, id)).outputs).toEqual({ out: 214 });
    expect(await statuses(session, id)).toMatchObject({
      "first/up": "complete",
      "second/up": "complete",
      "second/down": "skipped",
    });
  });
});

describe("foreach", () => {
  const items = port("Item<number>[]");
  const results = port("ItemResult<number>[]");
  const picky = operation(
    "picky",
    { inputs: { in: number }, outputs: { out: number } },
    async (_, { inputs }) => {
      if (inputs.in === 2) throw Error("Unreadable");
      return emit(inputs.in);
    },
  );
  const child = graph(
    "child",
    { item: number, bonus: number },
    { result: number },
    [op("read", "picky"), op("sum", "both")],
    [
      "input.item > read.in",
      "read.out > sum.a",
      "input.bonus > sum.b",
      "sum.out > output.result",
    ],
  );
  const parent = (onItemFailure: "collect" | "stop", maxItems = 10) =>
    graph(
      "parent",
      { items, bonus: number },
      { results },
      [
        body("each", "foreach", "child", {
          maxItems,
          concurrency: 1,
          onItemFailure,
        }),
      ],
      [
        "input.items > each.items",
        "input.bonus > each.bonus",
        "each.results > output.results",
      ],
    );
  const list = [3, 2, 1].map((value) => ({ key: "c" + value, value }));

  test("keeps order and shows a collected failure to the next step", async () => {
    const session = connect(workspace(), catalogOf(both, picky));
    const ref = await save(session, child, parent("collect"));
    const id = await start(session, ref, { items: list, bonus: 10 });
    expect(await summary(session, id)).toMatchObject({
      status: "complete",
      outputs: {
        results: [
          { key: "c3", status: "complete", value: 13 },
          { key: "c2", status: "failed", error: "Unreadable" },
          { key: "c1", status: "complete", value: 11 },
        ],
      },
    });
    expect(await statuses(session, id)).toMatchObject({
      each: "complete",
      "each/item:c2": "failed",
      "each/item:c2/read": "failed",
    });
    expect((await session.workflow.replay(id)).status).toBe("same");
  });

  test("stops before later items when asked to", async () => {
    const session = connect(workspace(), catalogOf(both, picky));
    const ref = await save(session, child, parent("stop"));
    const id = await start(session, ref, { items: list, bonus: 10 });
    expect(await summary(session, id)).toMatchObject({
      status: "failed",
      outputs: null,
      error: "each / item:c2 / read: Unreadable",
    });
    expect(await statuses(session, id)).not.toHaveProperty("each/item:c1");
  });

  test.each([
    [[...list, list[0]], 10, 'each: Duplicate item key "c3"'],
    [list, 2, "each: Received 3 items; the limit is 2"],
  ])("rejects a bad list before any item runs", async (input, max, error) => {
    const session = connect(workspace(), catalogOf(both, picky));
    const ref = await save(session, child, parent("collect", max));
    const id = await start(session, ref, { items: input, bonus: 1 });
    expect(await summary(session, id)).toMatchObject({
      status: "failed",
      error,
    });
    expect(await statuses(session, id)).toEqual({ each: "failed" });
  });

  test("an empty list completes", async () => {
    const session = connect(workspace(), catalogOf(both, picky));
    const ref = await save(session, child, parent("collect"));
    const id = await start(session, ref, { items: [], bonus: 1 });
    expect((await summary(session, id)).outputs).toEqual({ results: [] });
  });
});
