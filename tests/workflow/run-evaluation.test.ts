import { mockModel } from "eve/evals";
import { expect, test, vi } from "vitest";
import { dataDefinition } from "../../lib/workflow/data";
import {
  createOperationCatalog,
  type AgentModel,
} from "../../lib/workflow-operations";
import {
  evaluateRunRoutes,
  runHistory,
} from "../../lib/workflow/run-inspection";
import type { Grant } from "../../lib/workflow/storage";
import {
  add,
  body,
  catalogOf,
  climb,
  graph,
  maybe,
  number,
  op,
  port,
  threshold,
} from "./fixture";
import { connect, save, workspace } from "./workspace";

const exit = (port: string | null, invocations = 1, status = "complete") => ({
  status,
  port,
  invocations,
});
const expected = (path: string[], ...states: ReturnType<typeof exit>[]) => ({
  path,
  expected: states,
});
const checks = [expected(["check"], exit("high"))];
const runCase = (run: string) => ({ run, checks });

async function setup() {
  const file = workspace();
  const catalog = catalogOf(add, threshold);
  const s = connect(file, catalog, { dependencies: { data: "test" } });
  const ref = await save(s, climb);
  async function record(grants: Grant[] = [], session = s, revision = 1) {
    const { id } = await session.workflow.start({
      ...ref,
      revision,
      event: { id: crypto.randomUUID(), type: "test" },
      inputs: { state: 7 },
      grants,
    });
    await session.drain();
    return id;
  }
  return { ...s, record, file, catalog, ref };
}

test("route_eval_refuses_changed_authority_and_runtime_pins", async () => {
  const s = await setup();
  const unused = { id: "unused", budgetMicros: 20000 };
  const other = { id: "other", budgetMicros: 0 };
  const base = runCase(await s.record([unused, other]));
  const pair = (run: string) =>
    evaluateRunRoutes(s.storage, { cases: [base, runCase(run)] });
  expect((await pair(await s.record([other, unused]))).totals.matched).toBe(2);
  const model = connect(s.file, s.catalog, {
    dependencies: { data: "test", model: "private-model" },
  });
  const unknown = connect(s.file, s.catalog);
  const live = connect(s.file, s.catalog, { dependencies: { data: "live" } });
  await s.workflow.save({ ...climb, name: "Later revision" }, 1);
  const pending = await s.workflow.start({
    ...s.ref,
    event: { id: "pending", type: "test" },
    inputs: { state: 7 },
    grants: [unused, other],
  });
  for (const id of [
    await s.record([unused]),
    await s.record([unused, other, { id: "source.read", budgetMicros: 0 }]),
    await s.record([{ ...unused, budgetMicros: 21000 }, other]),
    await s.record([unused, other], model),
    await s.record([unused, other], unknown),
    await s.record([unused, other], live),
    await s.record([unused, other], s, 2),
  ])
    await expect(pair(id)).rejects.toThrow(/grants/);
  const missing = "run-" + crypto.randomUUID();
  await expect(pair(missing)).rejects.toThrow(/complete runs/);
  const saved = (await s.storage.runStructure(pending.id))!;
  for (const status of [
    "queued",
    "cancelled",
    "held",
    "failed",
    "blocked",
    "running",
  ] as const) {
    vi.spyOn(s.storage, "runStructure").mockResolvedValueOnce({
      ...saved,
      status,
    });
    await expect(pair(pending.id)).rejects.toThrow(/complete runs/);
  }
  const broken = structuredClone(saved);
  broken.manifest.operations = {};
  vi.spyOn(s.storage, "runStructure").mockResolvedValueOnce(broken);
  await expect(pair(pending.id)).rejects.toThrow(/complete runs/);
});

test("route_eval_rejects_duplicate_runs_and_overlapping_expectations", async () => {
  const s = await setup();
  const row = runCase(await s.record());
  const evaluate = (cases: unknown[]) =>
    evaluateRunRoutes(s.storage, { cases });
  await expect(evaluate([row, row])).rejects.toThrow("Duplicate run");
  await expect(
    evaluate([{ ...row, checks: [...checks, ...checks] }]),
  ).rejects.toThrow("Duplicate card");
  await expect(
    evaluate([
      { ...row, checks: [expected(["check"], exit("high"), exit("high", 2))] },
    ]),
  ).rejects.toThrow("Duplicate exit");
  for (const check of [
    expected(["check"], exit("high", 0)),
    expected(["check"], exit("missing")),
    expected(["unknown"], exit(null, 1, "skipped")),
    expected(["check"], exit("high", 1, "abstained")),
    expected(["check"], exit("low", 1, "skipped")),
    expected(["check"], exit(null)),
    expected(["item:private-key"], exit("high")),
  ])
    await expect(evaluate([{ ...row, checks: [check] }])).rejects.toThrow();
  for (const extra of [
    { quality: "verified" },
    { observed: [] },
    { grants: [] },
    { labeler: "independent" },
    { promote: true },
  ])
    await expect(evaluate([{ ...row, ...extra }])).rejects.toThrow();
});

test("route_eval_distinguishes_skipped_missing_and_truncated_paths", async () => {
  const s = await setup();
  const run = await s.record();
  const { trace, ...saved } = (await s.storage.runStructure(run))!;
  const evaluate = (routes: typeof trace.routes, omittedGroups = 0) => {
    vi.spyOn(s.storage, "runStructure").mockResolvedValueOnce({
      ...saved,
      trace: { ...trace, routes, omittedGroups },
    });
    return evaluateRunRoutes(s.storage, {
      cases: [
        {
          run,
          checks: [
            expected(["check"], exit(null, 1, "skipped")),
            expected(["add"], exit("out")),
          ],
        },
      ],
    });
  };
  expect((await evaluate(trace.routes)).totals).toEqual({
    total: 2,
    matched: 1,
    mismatched: 1,
    unscorable: 0,
  });
  const missing = await evaluate(
    trace.routes.filter((r) => r.path[0] !== "check"),
  );
  expect(missing.cases[0].checks[0]).toMatchObject({
    outcome: "unscorable",
    observed: [],
  });
  expect(missing.totals).toMatchObject({ total: 2, matched: 1, unscorable: 1 });
  const partial = await evaluate(trace.routes, 1);
  expect(partial.totals).toEqual({
    total: 2,
    matched: 0,
    mismatched: 0,
    unscorable: 2,
  });
  for (const row of partial.cases[0].checks) expect(row.observed).toEqual([]);
});

test("route_eval_scores_the_pinned_graph_and_exact_invocation_counts", async () => {
  const catalog = catalogOf(add, threshold);
  const s = connect(workspace(), catalog, { dependencies: { data: "test" } });
  const child = graph(
    "child",
    { item: number },
    { result: maybe },
    [op("check", "threshold", { min: 10 }), op("extra", "add", { by: 2 })],
    [
      "input.item > check.in",
      "check.low > extra.in",
      "check.high > output.result",
      "extra.out > output.result",
    ],
  );
  const root = graph(
    "root",
    { items: port("Item<number>[]") },
    { results: port("ItemResult<number>[]") },
    [
      body("each", "foreach", "child", {
        maxItems: 10,
        concurrency: 2,
        onItemFailure: "collect",
      }),
    ],
    ["input.items > each.items", "each.results > output.results"],
  );
  const ref = await save(s, child, root);
  const record = async (values: number[]) => {
    const { id } = await s.workflow.start({
      ...ref,
      event: { id: crypto.randomUUID(), type: "test" },
      inputs: {
        items: values.map((value, i) => ({ key: "private-key-" + i, value })),
      },
    });
    await s.drain();
    return id;
  };
  const run = await record([10, 12, 1]),
    empty = await record([]);
  await s.workflow.save({ ...child, name: "new child", nodes: [] }, 1);
  const paths = (name: string) => ["each", "item:*", name];
  const history = await runHistory(s.storage, run);
  expect(history?.routeChoices?.cards.map((c) => c.path)).toEqual([
    ["each"],
    paths("check"),
    paths("extra"),
  ]);
  const evaluate = (run: string, checks: unknown[]) =>
    evaluateRunRoutes(s.storage, { cases: [{ run, checks }] });
  const report = await evaluate(run, [
    expected(paths("check"), exit("low"), exit("high", 2)),
    expected(paths("extra"), exit(null, 2, "skipped"), exit("out")),
  ]);
  expect(report.totals).toMatchObject({ total: 2, matched: 2 });
  expect(JSON.stringify(report)).not.toContain("private-key");
  for (const wanted of [[exit("high", 2)], [exit("high"), exit("low")]]) {
    const mismatch = await evaluate(run, [expected(paths("check"), ...wanted)]);
    expect(mismatch.totals.mismatched).toBe(1);
    expect(mismatch.cases[0].checks[0].observed).toEqual([
      exit("high", 2),
      exit("low"),
    ]);
  }
  expect(
    (
      await evaluate(empty, [
        expected(paths("extra"), exit(null, 1, "skipped")),
      ])
    ).totals.unscorable,
  ).toBe(1);
  await expect(
    evaluate(run, [expected(["each", "extra"], exit("out"))]),
  ).rejects.toThrow("card path");
});

async function card(expensive = false) {
  const data = dataDefinition.parse({
    id: "note",
    name: "Note",
    fields: [{ name: "route", kind: "text" }],
  });
  const called = vi.fn();
  const model = "synthetic/route";
  const adapter: AgentModel = {
    version: {
      model,
      revision: 1,
      maxInputBytes: 120000,
      maxOutputTokens: 1000,
      timeoutMs: 10000,
      price: { input: 0, output: expensive ? 20 : 0 },
    },
    worstCost: () => 0,
    complete: async () => {
      throw Error("Legacy call");
    },
    languageModel: () =>
      mockModel(({ lastUserMessage }) => {
        called();
        const { note } = JSON.parse(lastUserMessage!).inputs;
        const text = note.route.value;
        const output = [
          "An escort is required.",
          "An escort is mandatory.",
        ].includes(text)
          ? "escort"
          : text === "No escort is required."
            ? "direct"
            : undefined;
        return {
          toolCalls: [
            output
              ? { name: "answer", input: { output, value: note } }
              : {
                  name: "unanswered",
                  input: { reason: "Check the access policy." },
                },
          ],
        };
      }),
  };
  const catalog = createOperationCatalog({
    agentModels: new Map([[model, adapter]]),
    findData: () => data,
  });
  const s = connect(workspace(), catalog, { dependencies: { data: "test" } });
  const type = "data:note@1";
  const config = {
    prompt: "Read the cited access rule.",
    goal: "Check access requirements.",
    model,
    inputs: [{ name: "note", type, required: true }],
    outputs: [
      { name: "direct", type },
      { name: "escort", type },
    ],
    tools: [],
    sites: [],
    maxSteps: 2,
    spendingLimitCents: 1,
    stopConditions: ["Stop without a cited rule."],
  };
  const ref = await save(
    s,
    graph(
      "access",
      { note: port(type) },
      {
        direct: port(type, false),
        escort: port(type, false),
        gap: port("unanswered", false),
      },
      [
        { ...op("reader", "agent", config), revision: 3 } as ReturnType<
          typeof op
        >,
      ],
      [
        "input.note > reader.note",
        "reader.direct > output.direct",
        "reader.escort > output.escort",
        "reader.unanswered > output.gap",
      ],
    ),
  );
  const record = async (quote: string) => {
    const note = {
      route: {
        value: quote,
        evidence: [
          {
            quote,
            observedAt: "2026-02-01",
            url: "https://fixture.example/notes",
            source: "Fictional access policy",
          },
        ],
      },
    };
    const { id } = await s.workflow.start({
      ...ref,
      event: { id: crypto.randomUUID(), type: "test" },
      inputs: { note },
      grants: [{ id: "model.call", budgetMicros: 100000 }],
    });
    await s.drain();
    expect((await s.storage.run(id))?.status).toBe("complete");
    return id;
  };
  return { ...s, record, called };
}
const access = (run: string, port: string, status = "complete") => ({
  run,
  checks: [expected(["reader"], exit(port, 1, status))],
});

test("route_eval_does_not_credit_budget_stops_as_deliberate_abstention", async () => {
  const s = await card(true);
  const run = await s.record("An escort is required.");
  expect((await s.storage.outcome(run, ["reader"]))?.value).toMatchObject({
    reason: expect.stringContaining("spending limit"),
  });
  expect(await s.storage.effects(run)).toEqual([]);
  expect(
    (await evaluateRunRoutes(s.storage, { cases: [access(run, "unanswered")] }))
      .totals.matched,
  ).toBe(1);
  const result = await evaluateRunRoutes(s.storage, {
    cases: [access(run, "unanswered", "abstained")],
  });
  expect(result.totals).toMatchObject({ matched: 0, unscorable: 1 });
  expect(s.called).not.toHaveBeenCalled();
});

test("route_eval_changes_credit_only_when_the_required_route_changes", async () => {
  const s = await card();
  const first = await s.record("An escort is required.");
  const similar = await s.record("An escort is mandatory.");
  const second = await s.record("No escort is required.");
  const gap = await s.record("Opening hours only.");
  const cases = [
    access(first, "escort"),
    access(similar, "escort"),
    access(second, "direct"),
    access(gap, "unanswered"),
  ];
  expect((await evaluateRunRoutes(s.storage, { cases })).totals).toEqual({
    matched: 4,
    mismatched: 0,
    unscorable: 0,
    total: 4,
  });
  const counterexample = await evaluateRunRoutes(s.storage, {
    cases: [access(second, "escort"), access(gap, "unanswered", "abstained")],
  });
  expect(counterexample.totals).toEqual({
    matched: 0,
    mismatched: 1,
    unscorable: 1,
    total: 2,
  });
  expect(JSON.stringify(counterexample)).not.toContain("escort is required");
  for (const item of cases)
    expect((await s.workflow.replay(item.run)).status).toBe("same");
  expect(s.called).toHaveBeenCalledTimes(4);
});
