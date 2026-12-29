import { mockModel } from "eve/evals";
import { expect, test, vi } from "vitest";
import { cardActivity } from "../../lib/workflow/run-activity";
import {
  inspectionContext,
  runHistory,
} from "../../lib/workflow/run-inspection";
import { dataDefinition } from "../../lib/workflow/data";
import {
  createOperationCatalog,
  type AgentModel,
} from "../../lib/workflow-operations";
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

const secret = "private-activity-sentinel";

test("activity retains unresolved attempts and retries but never counts a resumed card twice", async () => {
  const call = vi
    .fn()
    .mockRejectedValueOnce(Error(secret))
    .mockResolvedValue({ value: 1, costMicros: 21, receipt: { key: secret } });
  const record = operation(
    "record",
    { inputs: {}, outputs: { out: number } },
    async (context) => {
      await context.effect(
        {
          key: "lookup",
          grant: "source.read",
          input: secret,
          maxCostMicros: 40,
        },
        call,
      );
      await context.effect(
        { key: "model", grant: "model.call", input: secret, maxCostMicros: 50 },
        async () => ({ value: 1, costMicros: null, receipt: secret }),
      );
      return emit(1);
    },
    { effect: "model", grants: ["source.read", "model.call"] },
  );
  const s = connect(workspace(), catalogOf(record), {
    dependencies: { data: "test" },
  });
  const ref = await save(
    s,
    graph(
      "attempts",
      {},
      { value: number },
      [op("record")],
      ["record.out > output.value"],
    ),
  );
  const run = await start(s, ref, {}, [
    { id: "source.read", budgetMicros: 3000 },
    { id: "model.call", budgetMicros: 5000 },
  ]);
  const held = await runHistory(s.storage, run);
  expect(held).toMatchObject({
    status: "held",
    activity: {
      cards: [
        {
          path: ["record"],
          invocations: 1,
          skipped: 0,
          effects: {
            sourceReads: 1,
            modelCalls: 0,
            unknown: 1,
            unpriced: 1,
            reportedCostMicros: 0,
          },
        },
      ],
    },
  });
  const [hold] = await s.storage.holds(run);
  await s.storage.decide(hold.id, {
    choice: "retry",
    by: "operator",
    note: secret,
  });
  await s.drain();
  const result = (await inspectionContext(s.storage, run))!.report;
  expect(result.status).toBe("complete");
  expect(result.effects).toMatchObject({
    sourceReads: 2,
    modelCalls: 1,
    unknown: 1,
    done: 2,
    unpriced: 2,
    reportedCostMicros: 21,
  });
  expect(result.activity.cards).toMatchObject([
    {
      invocations: 1,
      maxAttempt: 2,
      retries: 1,
      effects: {
        sourceReads: 2,
        modelCalls: 1,
        unknown: 1,
        done: 2,
        unpriced: 2,
        reportedCostMicros: 21,
      },
    },
  ]);
  expect(JSON.stringify(result.activity)).not.toMatch(
    /private-|budget|reservedMicros|source\.read|model\.call/,
  );
  expect(call).toHaveBeenCalledTimes(2);
});

test("an interrupted journal entry remains started and unpriced when recovery asks for a decision", async () => {
  const s = connect(
    workspace(),
    catalogOf(
      operation(
        "reader",
        { inputs: {}, outputs: { out: number } },
        async () => emit(1),
        { effect: "read", grants: ["source.read"] },
      ),
    ),
  );
  const ref = await save(
    s,
    graph(
      "interrupted",
      {},
      { value: number },
      [op("reader")],
      ["reader.out > output.value"],
    ),
  );
  const { id } = await s.workflow.start({
    ...ref,
    event: { id: "test", type: "test" },
    inputs: {},
    grants: [{ id: "source.read", budgetMicros: 20 }],
  });
  const { lease } = (await s.storage.claim(60000))!;
  const path = ["reader"];
  await s.storage.note(lease, { path, status: "running", summary: secret });
  await s.storage.startEffect(lease, {
    path,
    key: secret,
    grant: "source.read",
    inputHash: secret,
    maxCostMicros: 20,
    attempt: 1,
  });
  await s.storage.hold(lease, {
    run: id,
    path,
    kind: "effect",
    id: "wait",
    subject: secret,
    reason: secret,
    payload: secret,
    choices: ["retry", "stop"],
  });
  await s.storage.finish(lease, "held", {});
  const report = (await inspectionContext(s.storage, id))!.report;
  expect(report.activity.cards).toMatchObject([
    { path, effects: { started: 1, unknown: 0, sourceReads: 1, unpriced: 1 } },
  ]);
  expect(report.effects).toMatchObject({ started: 1, unknown: 0, done: 0 });
  expect(JSON.stringify(report)).not.toContain(secret);
});

test("a blocked reservation has no recorded attempt and no unknown outcome", async () => {
  const call = vi.fn();
  const record = operation(
    "read",
    { inputs: {}, outputs: { out: number } },
    async (ctx) => {
      await ctx.effect(
        { key: secret, grant: "source.read", input: secret, maxCostMicros: 1 },
        call,
      );
      return emit(1);
    },
    { effect: "read", grants: ["source.read"] },
  );
  const s = connect(workspace(), catalogOf(record));
  const ref = await save(
    s,
    graph(
      "cap",
      {},
      { value: number },
      [op("read")],
      ["read.out > output.value"],
    ),
  );
  const id = await start(s, ref, {}, [{ id: "source.read", budgetMicros: 0 }]);
  expect(await runHistory(s.storage, id)).toMatchObject({
    status: "blocked",
    effects: { sourceReads: 0, unknown: 0 },
    activity: {
      cards: [
        { invocations: 1, skipped: 0, effects: { sourceReads: 0, unknown: 0 } },
      ],
    },
  });
  expect(call).not.toHaveBeenCalled();
});

test("an Eve spending limit before dispatch records an unanswered exit with zero attempts", async () => {
  const data = dataDefinition.parse({
    id: "note",
    name: "Note",
    fields: [{ name: "rule", kind: "text" }],
  });
  const model = "synthetic/expensive";
  const called = vi.fn();
  const adapter: AgentModel = {
    version: {
      model,
      revision: 1,
      maxInputBytes: 120000,
      maxOutputTokens: 1000,
      timeoutMs: 10000,
      price: { input: 0, output: 20 },
    },
    worstCost: () => 0,
    complete: async () => {
      throw Error("Legacy call");
    },
    languageModel: () =>
      mockModel(() => {
        called();
        return "unexpected";
      }),
  };
  const catalog = createOperationCatalog({
    findData: () => data,
    agentModels: new Map([[model, adapter]]),
  });
  const s = connect(workspace(), catalog, { dependencies: { data: "test" } });
  const type = "data:note@1";
  const node = op("reader", "agent", {
    ...catalog.get("agent@3")!.defaultConfig,
    model,
    inputs: [{ name: "note", type, required: true }],
    outputs: [{ name: "finding", type }],
    spendingLimitCents: 1,
  });
  if (node.kind !== "operation") throw Error();
  const ref = await save(
    s,
    graph(
      "limit",
      { note: port(type) },
      { finding: port(type, false), stop: port("unanswered", false) },
      [{ ...node, revision: 3 }],
      [
        "input.note > reader.note",
        "reader.finding > output.finding",
        "reader.unanswered > output.stop",
      ],
    ),
  );
  const run = await start(
    s,
    ref,
    { note: { rule: { value: "Check badge", evidence: [] } } },
    [{ id: "model.call", budgetMicros: 100000 }],
  );
  const result = (await inspectionContext(s.storage, run))!.report;
  expect(result.routes).toMatchObject([
    { status: "complete", port: "unanswered" },
  ]);
  expect(result.activity.cards).toMatchObject([
    {
      invocations: 1,
      skipped: 0,
      effects: { modelCalls: 0, unknown: 0, unpriced: 0 },
    },
  ]);
  expect(result.effects.modelCalls).toBe(0);
  expect((await s.storage.outcome(run, ["reader"]))?.value).toMatchObject({
    reason: expect.stringContaining("spending limit"),
  });
  expect(called).not.toHaveBeenCalled();
});

test("activity uses the exact invocation before grouping repeated item keys and passes under reused bodies", () => {
  const leaf = graph("leaf", {}, {}, [op("read")], []);
  const loop = graph(
    "loop",
    {},
    {},
    [body("repeat", "loop", "leaf", { maxIterations: 3 })],
    [],
  );
  const root = graph(
    "root",
    {},
    {},
    ["left", "right"].map((id) => body(id, "foreach", "loop")),
    [],
  );
  const pins = {
    root,
    revision: 3,
    library: [
      { definition: loop, revision: 1 },
      { definition: leaf, revision: 1 },
    ],
    manifest: {
      graphs: {},
      operations: { "leaf@1/read": "a".repeat(64) },
      dependencies: {},
    },
  };
  const path = (parent: string, pass: number, key = secret) => [
    parent,
    "item:" + key,
    "repeat",
    "pass:" + pass,
    "read",
  ];
  const events = [
    path("left", 1),
    path("left", 2),
    path("right", 1),
    path("left", 1, "skipped"),
    path("right", 2),
  ].map((path, i) => ({
    path,
    status: i === 3 ? ("skipped" as const) : ("complete" as const),
    sequence: i + 1,
    attempt: 1,
  }));
  const row = (path: string[]) => ({
    path: JSON.stringify(path),
    category: "modelCalls" as const,
    state: "done" as const,
    calls: 1,
    retries: 0,
    unpriced: 0,
    reported: 2,
    reserved: 0,
  });
  const groups = [
    ...events.map((e) => row(e.path)),
    row(path("left", 1, "missing")),
    row(["right"]),
    { ...row([]), path: "invalid" },
  ];
  const result = cardActivity(
    pins,
    [...events, { ...events[4], status: "failed" }],
    groups,
  );
  expect(result.cards).toMatchObject([
    {
      graph: "leaf",
      revision: 1,
      path: ["left", "item:*", "repeat", "pass:*", "read"],
      invocations: 3,
      skipped: 1,
      effects: { modelCalls: 2 },
    },
    {
      graph: "leaf",
      revision: 1,
      path: ["right", "item:*", "repeat", "pass:*", "read"],
      invocations: 1,
      effects: { modelCalls: 1 },
    },
  ]);
  expect(result.unattributed.modelCalls).toBe(5);
  expect(result.ambiguousInvocations).toBe(1);
  expect(JSON.stringify(result)).not.toContain(secret);
  for (const invalid of [
    { ...pins, library: [...pins.library, ...pins.library] },
    { ...pins, manifest: { ...pins.manifest, operations: {} } },
    { ...pins, root: { ...root, nodes: [...root.nodes, ...root.nodes] } },
  ]) {
    const ambiguous = cardActivity(invalid, events, groups);
    expect(ambiguous.cards).toEqual([]);
    expect(ambiguous.unattributed.modelCalls).toBe(groups.length);
  }
});

test("incoming routes join the exact item and pass before counting exits and leave ambiguous observations unresolved", () => {
  const leaf = graph(
    "leaf",
    {},
    {},
    [op("source"), op("review")],
    ["source.found > review.record", "source.gap > output.missing"],
  );
  const loop = graph(
    "loop",
    {},
    {},
    [body("repeat", "loop", "leaf", { maxIterations: 2 })],
    [],
  );
  const root = graph("root", {}, {}, [body("each", "foreach", "loop")], []);
  const pins = {
    root,
    revision: 1,
    library: [loop, leaf].map((definition) => ({ definition, revision: 1 })),
    manifest: {
      graphs: {},
      operations: {
        "leaf@1/source": "a".repeat(64),
        "leaf@1/review": "b".repeat(64),
      },
      dependencies: {},
    },
  };
  const event = (
    item: number,
    pass: number,
    node: string,
    port: string | null,
    sequence: number,
  ) => ({
    sequence,
    path: ["each", "item:" + secret + item, "repeat", "pass:" + pass, node],
    port,
    status: port === null ? ("skipped" as const) : ("complete" as const),
    attempt: 1,
  });
  const events = [
    event(1, 1, "source", "gap", 1),
    event(1, 1, "source", "found", 2),
    event(1, 1, "review", "out", 3),
    event(1, 2, "source", "gap", 4),
    event(1, 2, "review", null, 5),
    event(2, 1, "source", null, 6),
    event(2, 1, "review", null, 7),
    event(2, 2, "review", null, 8),
    event(3, 1, "source", "found", 9),
    event(3, 1, "source", "gap", 9),
    event(3, 1, "review", "out", 10),
    event(4, 1, "review", "out", 11),
    event(4, 1, "source", "found", 12),
    event(5, 1, "source", secret, 13),
    event(5, 1, "review", null, 14),
  ];
  const read = () =>
    cardActivity(
      pins,
      events,
      [],
      ["each", "item:*", "repeat", "pass:*", "review"],
    );
  const result = read();
  expect(result.cards[0]).toMatchObject({
    invocations: 7,
    omittedIncoming: 0,
    incoming: [
      {
        from: "source",
        port: "found",
        input: "record",
        emitted: 1,
        otherExit: 1,
        sourceSkipped: 1,
        unresolved: 4,
      },
    ],
  });
  expect(JSON.stringify(result)).not.toContain(secret);
  events.reverse();
  expect(read()).toEqual(result);
  pins.manifest.operations["leaf@1/source"] = "";
  expect(read().cards[0].incoming[0]).toMatchObject({
    unresolved: 7,
    emitted: 0,
  });
});

test("a wide receiving card discloses omitted connections and does not equate source emission with consumption", () => {
  const ids = Array.from({ length: 12 }, (_, i) => "reader-" + i);
  const root = graph(
    "wide",
    {},
    {},
    [...ids.map((id) => op(id)), op("review")],
    ids.map((id, i) => id + ".found > review.record" + i),
  );
  const operations = Object.fromEntries(
    root.nodes.map((n) => ["wide@1/" + n.id, "a".repeat(64)]),
  );
  const activity = cardActivity(
    {
      root,
      revision: 1,
      library: [],
      manifest: { graphs: {}, operations, dependencies: {} },
    },
    root.nodes.map(({ id }, i) => ({
      sequence: i + 1,
      path: [id],
      port: id === "review" ? null : "found",
      attempt: 1,
      status: id === "review" ? ("skipped" as const) : ("complete" as const),
    })),
    [],
    ["review"],
  );
  const [card] = activity.cards;
  expect(card.skipped).toBe(1);
  expect(card.incoming).toHaveLength(8);
  expect(card.omittedIncoming).toBe(4);
  expect(card.incoming.every((edge) => edge.emitted === 1)).toBe(true);
  expect(Buffer.byteLength(JSON.stringify(activity))).toBeLessThanOrEqual(
    12288,
  );
});

test("a bounded activity view keeps selected cards and whole-run cost totals even when trace routes are truncated", async () => {
  const operationId = "large";
  const fn = operation(
    operationId,
    { inputs: {}, outputs: { out: number } },
    async (ctx) => {
      await ctx.effect(
        { key: secret, grant: secret, input: {}, maxCostMicros: 2 },
        async () => ({ value: 1, costMicros: 2, receipt: secret }),
      );
      return emit(1);
    },
    { effect: "read", grants: [secret] },
  );
  const s = connect(workspace(), catalogOf(fn));
  const ids = Array.from(
    { length: 110 },
    (_, i) => "node-" + String(i).padStart(3, "0") + "-large-card-id",
  );
  const ref = await save(
    s,
    graph(
      "many",
      {},
      Object.fromEntries(ids.map((_, i) => ["result" + i, number])),
      ids.map((id) => op(id, operationId)),
      ids.map((id, i) => id + ".out > output.result" + i),
    ),
  );
  const run = await start(s, ref, {}, [{ id: secret, budgetMicros: 1000 }]);
  const report = (await inspectionContext(
    s.storage,
    run,
    undefined,
    ids.at(-1),
  ))!.report;
  expect(report.status).toBe("complete");
  expect(report.omittedGroups).toBeGreaterThan(0);
  const { cards, omitted, omittedCards, unattributed } = report.activity;
  expect(cards[0].path).toEqual([ids.at(-1)]);
  expect(omittedCards).toBe(110 - cards.length);
  expect(omittedCards).toBeGreaterThan(0);
  expect(omitted.other).toBe(omittedCards);
  expect(unattributed.other).toBe(0);
  expect(report.effects).toMatchObject({ other: 110, reportedCostMicros: 220 });
  for (const key of Object.keys(omitted) as (keyof typeof omitted)[])
    expect(
      cards.reduce(
        (n, c) => n + c.effects[key],
        omitted[key] + unattributed[key],
      ),
    ).toBe(report.effects[key]);
  expect(
    Buffer.byteLength(JSON.stringify(report.activity)),
  ).toBeLessThanOrEqual(12288);
  expect(Buffer.byteLength(JSON.stringify(report))).toBeLessThanOrEqual(40960);
  expect(JSON.stringify(report)).not.toContain(secret);
});
