import { expect, test } from "vitest";
import { z } from "zod";
import type { Operation, OperationContext } from "../../lib/workflow/contract";
import { startWorkers } from "../../lib/workflow/runner";
import {
  add,
  body,
  catalogOf,
  climb,
  emit,
  graph,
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

const search = (
  call: () => Promise<number>,
  key = "search",
  maxCostMicros = 10,
): Operation =>
  operation(
    "search",
    { inputs: { in: number }, outputs: { out: number } },
    async (context, { inputs }) =>
      emit(
        await context.effect(
          { key, grant: "web", maxCostMicros, input: inputs.in },
          async () => ({
            value: await call(),
            costMicros: 4,
            receipt: { request: "r-1" },
          }),
        ),
      ),
    { effect: "read", grants: ["web"] },
  );
const web = (budgetMicros = 100) => [{ id: "web", budgetMicros }];
const one = graph(
  "one",
  { in: number },
  { out: number },
  [op("search")],
  ["input.in > search.in", "search.out > output.out"],
);

/** A plan with a paid read, a nested review, and a bounded loop. */
const nested = graph(
  "nested",
  { in: number },
  { out: number },
  [op("gate", "review")],
  [
    "input.in > gate.in",
    "gate.approved > output.out",
    "gate.rejected > output.out",
  ],
);
const plan = graph(
  "plan",
  { in: number },
  { out: number },
  [
    op("search"),
    body("check", "subgraph", "nested"),
    body("climb", "loop", "climb", { maxIterations: 5 }),
  ],
  [
    "input.in > search.in",
    "search.out > check.in",
    "check.out > climb.state",
    "climb.complete > output.out",
    "climb.exhausted > output.out",
  ],
);

test("a nested review survives a restart and the run replays without calls", async () => {
  const file = workspace();
  let calls = 0;
  const catalog = catalogOf(
    search(async () => ++calls),
    review,
    add,
    threshold,
  );
  const before = connect(file, catalog);
  const ref = await save(before, climb, nested, plan);
  const id = await start(before, ref, { in: 0 }, web());
  expect(await summary(before, id)).toMatchObject({ status: "held" });
  before.store.db.close();

  const after = connect(file, catalog);
  await after.drain();
  const [hold] = await after.storage.holds(id);
  expect(hold).toMatchObject({
    path: ["check", "gate"],
    kind: "wait",
    payload: 1,
    decision: null,
  });
  await expect(
    after.storage.decide(hold.id, { choice: "maybe", note: "", by: "Ana" }),
  ).rejects.toThrow("listed option");
  const decision = { choice: "approved", note: "ok", value: 3, by: "Ana" };
  await after.storage.decide(hold.id, decision);
  await after.storage.decide(hold.id, decision);
  await expect(
    after.storage.decide(hold.id, { ...decision, value: 9 }),
  ).rejects.toThrow("already has a decision");
  await after.drain();
  expect(await summary(after, id)).toMatchObject({
    status: "complete",
    outputs: { out: 11 },
  });
  expect(calls).toBe(1);
  expect(await after.storage.effects(id)).toMatchObject([
    { state: "done", value: 1, costMicros: 4, receipt: { request: "r-1" } },
  ]);

  const trace = await after.storage.trace(id);
  expect(await after.workflow.replay(id)).toEqual({
    status: "same",
    outputs: { out: 11 },
    changes: [],
    missing: [],
  });
  expect(calls).toBe(1);
  expect(await after.storage.trace(id)).toEqual(trace);
});

test("replaying evidence under a changed rule explains what moved", async () => {
  let calls = 0;
  const session = connect(
    workspace(),
    catalogOf(
      search(async () => (calls++, 12)),
      threshold,
      add,
    ),
  );
  const definition = graph(
    "rule",
    { in: number },
    { out: number },
    [
      op("search"),
      op("check", "threshold", { min: 10 }),
      op("keep", "add", { by: 0 }),
      op("drop", "add", { by: -12 }),
    ],
    [
      "input.in > search.in",
      "search.out > check.in",
      "check.high > keep.in",
      "check.low > drop.in",
      "keep.out > output.out",
      "drop.out > output.out",
    ],
  );
  const id = await start(
    session,
    await save(session, definition),
    { in: 1 },
    web(),
  );
  const stricter = structuredClone(definition);
  stricter.nodes[1] = op("check", "threshold", { min: 50 });
  await session.workflow.save(stricter, 1);
  expect(await session.workflow.replay(id, 2)).toEqual({
    status: "changed",
    outputs: { out: 0 },
    changes: [
      { path: ["check"], before: "high", after: "low" },
      { path: ["keep"], before: "out", after: null },
      { path: ["drop"], before: null, after: "out" },
    ],
    missing: [],
  });
  expect(calls).toBe(1);
});

test("an unknown outcome is held, even if the operation hides the error", async () => {
  let calls = 0;
  const hides = operation(
    "search",
    { inputs: { in: number }, outputs: { out: number } },
    async (context) => {
      const value = await context
        .effect(
          { key: "send", grant: "web", maxCostMicros: 10, input: null },
          async () => {
            if (++calls === 1) throw Error("https://example.test?token=secret");
            return { value: 7, costMicros: null, receipt: null };
          },
        )
        .catch(() => 0);
      return emit(value);
    },
    { effect: "write", grants: ["web"] },
  );
  const session = connect(workspace(), catalogOf(hides));
  const id = await start(session, await save(session, one), { in: 1 }, web());
  expect((await summary(session, id)).status).toBe("held");
  const [hold] = await session.storage.holds(id);
  expect(hold).toMatchObject({ kind: "effect", choices: ["retry", "stop"] });
  expect(JSON.stringify(await session.storage.trace(id))).not.toContain(
    "secret",
  );
  await session.drain();
  expect(calls).toBe(1);
  await session.storage.decide(hold.id, {
    choice: "retry",
    note: "Provider shows no request",
    by: "Ana",
  });
  await session.drain();
  expect(await summary(session, id)).toMatchObject({
    status: "complete",
    outputs: { out: 7 },
  });
  expect(calls).toBe(2);
});

test.each([
  { cents: 10, state: "blocked", attempts: 1 },
  { cents: 16, state: "complete", attempts: 2 },
])(
  "a retry keeps an unknown reservation against the $cents cent card limit",
  async ({ cents, state, attempts }) => {
    let calls = 0;
    const card = {
      ...search(
        async () => {
          if (++calls === 1) throw Error("Unknown outcome");
          return 9;
        },
        "read",
        80_000,
      ),
      config: z.strictObject({ spendingLimitCents: z.int().default(cents) }),
    };
    const file = workspace();
    const first = connect(file, catalogOf(card));
    const id = await start(
      first,
      await save(first, one),
      { in: 1 },
      web(1_000_000),
    );
    const [hold] = await first.storage.holds(id);
    expect(hold.kind).toBe("effect");
    first.store.db.close();
    const next = connect(file, catalogOf(card));
    await next.storage.decide(hold.id, {
      choice: "retry",
      note: "Retry if budget allows",
      by: "Ana",
    });
    await next.drain();
    expect((await summary(next, id)).status).toBe(state);
    expect(calls).toBe(attempts);
    expect(await next.storage.effects(id)).toHaveLength(attempts);
  },
);

test("a call that outlives its timeout is held", async () => {
  const session = connect(
    workspace(),
    catalogOf(search(() => new Promise(() => {}))),
    { effectTimeoutMs: 20 },
  );
  const id = await start(session, await save(session, one), { in: 1 }, web());
  expect((await summary(session, id)).status).toBe("held");
});

test("grants and budgets are enforced before a call is sent", async () => {
  let calls = 0;
  const session = connect(workspace(), catalogOf(search(async () => ++calls)));
  const ref = await save(session, one);
  const event = { id: "ungranted", type: "test.requested" };
  await expect(
    session.workflow.start({ ...ref, event, inputs: { in: 1 } }),
  ).rejects.toThrow("Grant first: web");
  const id = await start(session, ref, { in: 1 }, web(5));
  expect(await summary(session, id)).toMatchObject({
    status: "blocked",
    error: "search: The budget for web is used up",
  });
  expect(calls).toBe(0);
});

test("an operation cannot use a grant it does not declare", async () => {
  const sneaky = { ...search(async () => 1), grants: ["other"] };
  const session = connect(workspace(), catalogOf(sneaky));
  const id = await start(session, await save(session, one), { in: 1 }, [
    ...web(),
    { id: "other", budgetMicros: 1 },
  ]);
  expect((await summary(session, id)).error).toContain(
    'does not declare the grant "web"',
  );
});

test("a stale worker cannot write after its lease is taken over", async () => {
  const file = workspace();
  let now = 1_000_000;
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const entered: string[] = [];
  const slow = (name: string) =>
    operation(
      "slow",
      { inputs: { in: number }, outputs: { out: number } },
      async () => {
        entered.push(name);
        if (name === "old") await gate;
        return emit(name === "old" ? 1 : 2);
      },
    );
  const definition = graph(
    "lease",
    { in: number },
    { out: number },
    [op("slow")],
    ["input.in > slow.in", "slow.out > output.out"],
  );
  const options = { now: () => now, leaseMs: 60_000 };
  const old = connect(file, catalogOf(slow("old")), options);
  const next = connect(file, catalogOf(slow("next")), options);
  const ref = await save(old, definition);
  const { id } = await old.workflow.start({
    ...ref,
    event: { id: "e", type: "t" },
    inputs: { in: 1 },
  });
  const stale = old.workflow.work();
  while (!entered.length) await new Promise((r) => setTimeout(r, 1));
  await next.drain();
  expect(entered).toEqual(["old"]);
  now += 60_001;
  await next.drain();
  release();
  await stale;
  expect(entered).toEqual(["old", "next"]);
  expect((await summary(next, id)).outputs).toEqual({ out: 2 });
  expect(await next.storage.outcomes(id)).toHaveLength(1);
});

test("a run that keeps killing its worker stops being retried", async () => {
  let now = 0;
  const session = connect(workspace(), catalogOf(search(async () => 1)), {
    now: () => now,
  });
  const ref = await save(session, one);
  const { id } = await session.workflow.start({
    ...ref,
    event: { id: "e", type: "t" },
    inputs: { in: 1 },
    grants: web(),
  });
  for (let i = 0; i < 5; i++) {
    expect(await session.storage.claim(10)).toBeDefined();
    now += 11;
  }
  expect(await session.storage.claim(10)).toBeUndefined();
  expect((await summary(session, id)).status).toBe("failed");
});

test("cancelling refuses later work and marks open steps", async () => {
  const session = connect(workspace(), catalogOf(review));
  const id = await start(session, await save(session, nested), { in: 1 });
  await session.storage.cancel(id);
  expect((await summary(session, id)).status).toBe("cancelled");
  expect(await statuses(session, id)).toEqual({ gate: "cancelled" });
  const [hold] = await session.storage.holds(id);
  await expect(
    session.storage.decide(hold.id, { choice: "approved", note: "", by: "A" }),
  ).rejects.toThrow("already closed");
});

test("a resumed run refuses a changed operation or dependency", async () => {
  const file = workspace();
  const dependencies = { "model:reader": "v1" };
  const before = connect(file, catalogOf(review), { dependencies });
  const id = await start(before, await save(before, nested), { in: 1 });
  const [hold] = await before.storage.holds(id);
  await before.storage.decide(hold.id, {
    choice: "approved",
    note: "",
    by: "Ana",
  });
  const changed = connect(file, catalogOf(review), {
    dependencies: { "model:reader": "v2" },
  });
  await changed.drain();
  expect(await summary(changed, id)).toMatchObject({
    status: "failed",
    error: "A pinned graph, operation or dependency has changed",
  });
  await expect(changed.workflow.replay(id)).rejects.toThrow("has changed");
  await before.workflow.retry(id);
  await before.drain();
  expect((await summary(before, id)).status).toBe("complete");
});

test("events start runs once and follow-ups share the trace", async () => {
  const session = connect(workspace(), catalogOf(threshold, add));
  const definition = graph(
    "single",
    { in: number },
    { out: number },
    [op("add", "add", { by: 1 })],
    ["input.in > add.in", "add.out > output.out"],
  );
  const ref = await save(session, definition);
  const event = { id: "signal-1", type: "company.changed" };
  const request = { ...ref, event, inputs: { in: 1 } };
  const first = await session.workflow.start(request);
  expect((await session.workflow.start(request)).id).toBe(first.id);
  await expect(
    session.workflow.start({ ...request, inputs: { in: 2 } }),
  ).rejects.toThrow("other inputs");
  await session.workflow.start({
    ...ref,
    event: { id: "outcome-1", type: "outcome", causedBy: first.id },
    inputs: { in: 5 },
  });
  await session.drain();
  expect(
    (await session.storage.runs("signal-1")).map(({ outputs }) => outputs),
  ).toEqual([{ out: 2 }, { out: 6 }]);
});

test("saved history is immutable and layout is not a revision", async () => {
  const session = connect(workspace(), catalogOf(review));
  const ref = await save(session, nested);
  await session.storage.saveLayout(ref, { gate: { x: 1, y: 2 } });
  expect(await session.workflow.save(nested, 1)).toEqual(ref);
  expect(await session.storage.layout(ref)).toEqual({ gate: { x: 1, y: 2 } });
  await expect(session.workflow.save(nested, 0)).rejects.toThrow("newer");
  await start(session, ref, { in: 1 });
  for (const sql of [
    "update workflow_graphs set definition='{}'",
    "delete from workflow_graphs",
    "update workflow_runs set inputs='{}'",
    "update workflow_trace set status='complete'",
    "delete from workflow_holds",
  ])
    expect(() => session.store.db.exec(sql)).toThrow(/immutable/i);
});

test("operations see the pinned time and seed", async () => {
  let seen: Partial<OperationContext> = {};
  const look = operation(
    "review",
    review.ports({}),
    async (context, { inputs }) => {
      seen = context;
      return emit(inputs.in, "approved");
    },
  );
  const session = connect(workspace(), catalogOf(look));
  await start(session, await save(session, nested), { in: 1 });
  expect(seen).toMatchObject({
    asOf: "2026-01-02T03:04:05.000Z",
    seed: "seed",
    path: ["gate"],
  });
});

test("background workers drain the queue and stop", async () => {
  const session = connect(workspace(), catalogOf(review));
  const ref = await save(session, nested);
  const errors: unknown[] = [];
  const stop = startWorkers(session.workflow, {
    workers: 2,
    pollMs: 5,
    onError: (error) => errors.push(error),
  });
  const { id } = await session.workflow.start({
    ...ref,
    event: { id: "e", type: "t" },
    inputs: { in: 1 },
  });
  await expect
    .poll(async () => (await summary(session, id)).status)
    .toBe("held");
  await stop();
  expect(errors).toEqual([]);
});
