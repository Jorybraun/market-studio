import { expect, test, vi } from "vitest";
import {
  body,
  catalogOf,
  emit,
  graph,
  number,
  op,
  operation,
  port,
  review,
} from "./fixture";
import {
  connect,
  save,
  start,
  statuses,
  summary,
  workspace,
} from "./workspace";

const rows = [
  { key: "r/1", value: 1 },
  { key: "r:2", value: 2 },
  { key: "r 3", value: 3 },
];
const input = { items: port("Item<number>[]") };
const output = { results: port("ItemResult<number>[]") };
const item = graph(
  "item",
  { item: number },
  { result: number },
  [op("read")],
  ["input.item > read.in", "read.out > output.result"],
);
const list = (mode: "stop" | "collect") =>
  graph(
    "list",
    input,
    output,
    [
      body("each", "foreach", "item", {
        concurrency: 1,
        maxItems: 3,
        onItemFailure: mode,
      }),
    ],
    ["input.items > each.items", "each.results > output.results"],
  );
const pair = graph(
  "pair",
  { ...input, check: number },
  { ...output, decision: number },
  [body("batch", "subgraph", "list"), op("confirm", "review")],
  [
    "input.items > batch.items",
    "batch.results > output.results",
    "input.check > confirm.in",
    "confirm.approved > output.decision",
    "confirm.rejected > output.decision",
  ],
);

function fixture() {
  const attempts: number[] = [];
  const calls: number[] = [];
  const read = operation(
    "read",
    { inputs: { in: number }, outputs: { out: number } },
    async (context, { inputs }) => {
      const n = Number(inputs.in);
      attempts.push(n);
      const answer = await context.effect(
        { key: "lookup", grant: "web", input: n, maxCostMicros: 1 },
        async () => {
          calls.push(n);
          return { value: n, costMicros: 1, receipt: { n } };
        },
      );
      // A second operation attempt would silently change the collected result.
      if (n === 2 && attempts.filter((v) => v === 2).length === 1)
        throw Error("Unusable page");
      return emit(answer);
    },
    { effect: "read", grants: ["web"] },
  );
  const file = workspace();
  const open = () => connect(file, catalogOf(read, review));
  return { attempts, calls, open };
}
const grants = [{ id: "web", budgetMicros: 3 }];
const yes = { by: "A", note: "Reviewed", choice: "approved" };

test("a collected failure survives an unrelated hold, restart and offline replay", async () => {
  const { attempts, calls, open } = fixture();
  const first = open();
  const id = await start(
    first,
    await save(first, item, list("collect"), pair),
    { items: rows, check: 4 },
    grants,
  );
  expect((await summary(first, id)).status).toBe("held");
  expect(await statuses(first, id)).toMatchObject({
    "batch/each/item:r:2": "failed",
    confirm: "held",
  });
  expect(attempts).toEqual([1, 2, 3]);
  first.store.db.close();

  const next = open();
  const [hold] = await next.storage.holds(id);
  await next.storage.decide(hold.id, yes);
  await next.drain();
  const outputs = {
    results: [
      { key: "r/1", status: "complete", value: 1 },
      { key: "r:2", status: "failed", error: "Unusable page" },
      { key: "r 3", status: "complete", value: 3 },
    ],
    decision: 4,
  };
  expect(await summary(next, id)).toMatchObject({
    status: "complete",
    outputs,
  });
  expect(attempts).toEqual([1, 2, 3]);
  const trace = await next.storage.trace(id);
  expect(trace.filter((e) => e.status === "failed").map((e) => e.path)).toEqual(
    [
      ["batch", "each", "item:r:2", "read"],
      ["batch", "each", "item:r:2"],
    ],
  );
  expect(await next.workflow.replay(id)).toEqual({
    status: "same",
    outputs,
    changes: [],
    missing: [],
  });
  expect(await next.storage.trace(id)).toEqual(trace);
  expect(calls).toEqual([1, 2, 3]);
});

test("only explicit retry advances a stopped item after a sibling decision, reusing its receipt", async () => {
  const { attempts, calls, open } = fixture();
  const first = open();
  const id = await start(
    first,
    await save(first, item, list("stop"), pair),
    { items: rows, check: 4 },
    grants,
  );
  expect((await summary(first, id)).status).toBe("held");
  expect(attempts).toEqual([1, 2]);
  first.store.db.close();
  const next = open();
  const [hold] = await next.storage.holds(id);
  await next.storage.decide(hold.id, yes);
  await next.drain();
  expect(await summary(next, id)).toMatchObject({
    status: "failed",
    error: "batch / each / item:r:2 / read: Unusable page",
  });
  expect(attempts).toEqual([1, 2]);
  await next.workflow.retry(id);
  await next.drain();
  expect(await summary(next, id)).toMatchObject({
    status: "complete",
    outputs: { results: rows.map((row) => ({ ...row, status: "complete" })) },
  });
  expect(attempts).toEqual([1, 2, 2, 3]);
  expect((await next.workflow.replay(id)).status).toBe("same");
  expect(calls).toEqual([1, 2, 3]);
});

test("replay respects the recorded sibling failure order and still checks the successful sibling", async () => {
  const branch = (name: string) =>
    operation(
      name,
      {
        inputs: { in: number },
        outputs: { out: number },
      },
      async () => {
        if (name === "kept") return emit(10);
        throw Error(name + " failed");
      },
    );
  const children = graph(
    "item",
    { item: number },
    { result: number },
    [op("first"), op("second"), op("kept"), op("combine")],
    [
      "input.item > first.in",
      "input.item > second.in",
      "input.item > kept.in",
      "first.out > combine.a",
      "second.out > combine.b",
      "kept.out > combine.c",
      "combine.out > output.result",
    ],
  );
  const session = connect(
    workspace(),
    catalogOf(
      branch("first"),
      branch("second"),
      branch("kept"),
      operation(
        "combine",
        {
          inputs: { a: number, b: number, c: number },
          outputs: { out: number },
        },
        async () => emit(0),
      ),
    ),
  );
  const { workflow, storage } = session;
  const id = await start(
    session,
    await save(session, children, list("collect")),
    { items: [rows[0]] },
  );
  const completed = (await storage.run(id))!;
  const trace = await storage.trace(id);
  expect(completed.status).toBe("complete");
  expect(
    trace.some((t) => t.path.at(-1) === "kept" && t.status === "complete"),
  ).toBe(true);
  // Emulate the persisted result from a worker whose second branch finished
  // first. Only the read view changes. No legacy tables are mutated.
  const outputs = {
    results: [{ key: rows[0].key, status: "failed", error: "second failed" }],
  };
  vi.spyOn(storage, "run").mockResolvedValue({ ...completed, outputs });
  vi.spyOn(storage, "trace").mockResolvedValue(
    trace.map((t) =>
      t.path.length === 2 && t.status === "failed"
        ? { ...t, summary: "second failed" }
        : t,
    ),
  );
  expect(await workflow.replay(id)).toEqual({
    status: "same",
    outputs,
    changes: [],
    missing: [],
  });
  const outcomes = await storage.outcomes(id);
  vi.spyOn(storage, "outcomes").mockResolvedValue(
    outcomes.map((o) => ({ ...o, value: 11 })),
  );
  expect((await workflow.replay(id)).changes).toEqual([
    expect.objectContaining({ path: ["each", "item:r/1", "kept"] }),
  ]);
});

test("a held item inside a collected loop pass stays pending, never a failed item", async () => {
  const child = graph(
    "gate",
    { state: number },
    {
      continue: { ...number, required: false },
      complete: { ...number, required: false },
    },
    [op("review")],
    [
      "input.state > review.in",
      "review.approved > output.complete",
      "review.rejected > output.continue",
    ],
  );
  const looping = graph(
    "item",
    { item: number },
    { result: number },
    [body("passes", "loop", "gate", { maxIterations: 2 })],
    [
      "input.item > passes.state",
      "passes.complete > output.result",
      "passes.exhausted > output.result",
    ],
  );
  const file = workspace();
  const catalog = catalogOf(review);
  const first = connect(file, catalog);
  const id = await start(
    first,
    await save(first, child, looping, list("collect")),
    { items: rows.slice(0, 1) },
  );
  const [one] = await first.storage.holds(id);
  await first.storage.decide(one.id, { ...yes, choice: "rejected", value: 8 });
  await first.drain();
  expect((await summary(first, id)).status).toBe("held");
  expect((await first.workflow.replay(id)).status).toBe("incomplete");
  first.store.db.close();

  const next = connect(file, catalog);
  const holds = await next.storage.holds(id);
  expect(holds.map((h) => h.path)).toEqual(
    [1, 2].map((i) => ["each", "item:r/1", "passes", "pass:" + i, "review"]),
  );
  await next.storage.decide(holds[1].id, yes);
  await next.drain();
  expect(await summary(next, id)).toMatchObject({
    status: "complete",
    outputs: { results: [{ key: "r/1", value: 8, status: "complete" }] },
  });
  expect(
    (await next.storage.trace(id)).some((e) => e.status === "failed"),
  ).toBe(false);
  expect((await next.workflow.replay(id)).status).toBe("same");
});
