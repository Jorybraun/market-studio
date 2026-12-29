import { mockModel } from "eve/evals";
import { expect, test, vi } from "vitest";
import { buildGraph, type BuildRequest } from "../../lib/agents/graph-builder";
import { createOperationCatalog } from "../../lib/workflow-operations";
import { summarizeTrace } from "../../lib/workflow/run-inspection";
import type { TraceEvent } from "../../lib/workflow/contract";
import { body, graph, op, port } from "./fixture";
import { connect, workspace, save, start } from "./workspace";
import { handle } from "../../lib/workflow-api";

const secret = "SYNTHETIC_RECEIPT_NEVER_INCLUDE";

test("Eve sees only transitive run pins and cannot read the workspace catalogue, newer children or payloads", async () => {
  const catalog = createOperationCatalog();
  const s = connect(workspace(), catalog);
  const outputs = { scope: port("market") };
  const child = graph(
    "child",
    {},
    outputs,
    [
      op("target", "define-market", {
        name: "Learning",
        question: "Who works at the museum?",
        industries: ["91020"],
        jurisdiction: "GB",
      }),
    ],
    ["target.market > output.scope"],
  );
  const wrap = (id: string, child: string) =>
    graph(
      id,
      {},
      outputs,
      [body("inner", "subgraph", child)],
      ["inner.scope > output.scope"],
    );
  const parent = wrap("parent", "child");
  const root = wrap("root", "parent");
  const ref = await save(s, child, parent, root);
  const queued = await s.workflow.start({
    ...ref,
    event: { id: "not-started", type: "test.requested" },
    inputs: {},
  });
  const planner = vi.fn(() => mockModel(() => "No model call expected"));
  await expect(
    handle(
      {
        ...s,
        catalog,
        dependencies: {},
        models: { missing: [], graphBuilderModel: planner },
      },
      {
        op: "propose",
        workspace: crypto.randomUUID(),
        layout: {},
        goal: "Review a step before its first event",
        definition: root,
        reviewRun: queued.id,
        selected: "inner",
      },
      new AbortController().signal,
    ),
  ).rejects.toThrow("Wait for the selected card");
  expect(planner).not.toHaveBeenCalled();
  const reviewRun = await start(s, ref, {});
  await s.workflow.save({ ...child, name: secret }, 1);
  await s.workflow.save({ ...child, id: "other", name: secret }, 0);
  const effects = vi.spyOn(s.storage, "effects");
  const full = vi.spyOn(s.storage, "run");
  const data = vi.spyOn(s.storage, "allData");
  const views: string[] = [];
  const model = vi.fn(() =>
    mockModel(({ tools, toolResults, lastUserMessage }) => {
      expect(tools.map((t) => t.name).sort()).toEqual([
        "abstain",
        "inspect_run",
        "inspect_workflow",
        "propose_workflow",
        "validate_workflow",
      ]);
      views.push(JSON.stringify({ toolResults, lastUserMessage }));
      if (!toolResults.length)
        return {
          toolCalls: [
            { name: "inspect_run", input: {} },
            ...[
              { graph: "child", revision: 1 },
              { graph: "child", revision: 2 },
              { graph: "other", revision: 1 },
            ].map((saved) => ({ name: "inspect_workflow", input: { saved } })),
          ],
        };
      return {
        toolCalls: [
          { name: "abstain", input: { reason: "No change needed." } },
        ],
      };
    }),
  );
  const ask = () =>
    handle(
      {
        ...s,
        catalog,
        dependencies: {},
        models: { missing: [], graphBuilderModel: model },
      },
      {
        op: "propose",
        workspace: crypto.randomUUID(),
        layout: {},
        goal: "Inspect the recorded path",
        definition: root,
        reviewRun,
      },
      new AbortController().signal,
    );
  await expect(ask()).rejects.toThrow(/No change needed/);
  expect(views.at(-1)).toContain("Who works at the museum?");
  expect(views.at(-1)?.match(/Unknown saved graph revision/g)).toHaveLength(2);
  expect(views.join("")).not.toContain(secret);
  expect(views.join("")).not.toContain(reviewRun);
  for (const spy of [effects, full, data]) expect(spy).not.toHaveBeenCalled();
  const load = s.storage.graph.bind(s.storage);
  vi.spyOn(s.storage, "graph").mockImplementation(async (ref) =>
    ref.graph === "child" ? { ...child, name: secret } : load(ref),
  );
  await expect(ask()).rejects.toThrow(/unchanged current/);
  expect(model).toHaveBeenCalledTimes(1);
});
const event: TraceEvent = {
  runId: secret,
  sequence: 1,
  path: ["batch", "item:" + secret, "check"],
  status: "running",
  attempt: 1,
  port: null,
  summary: secret,
  at: secret,
};
test("inspection counts the last status per item and withholds trace content and keys", () => {
  const report = summarizeTrace([
    event,
    { ...event, sequence: 2, status: "failed", attempt: 2 },
    {
      ...event,
      path: ["batch", "item:other", "check"],
      sequence: 3,
      status: "failed",
    },
  ]);
  expect(report).toMatchObject({
    routes: [
      {
        path: ["batch", "item:*", "check"],
        status: "failed",
        maxAttempt: 2,
        invocations: 2,
      },
    ],
  });
  expect(JSON.stringify(report)).not.toContain(secret);
  const bounded = summarizeTrace(
    Array.from({ length: 140 }, (_, i) => ({
      ...event,
      sequence: i,
      path: ["node-" + i],
    })),
  );
  expect(bounded.omittedGroups).toBe(40);
});

test("a requested card and its nested steps stay visible in a truncated inspection", () => {
  const rows = Array.from({ length: 120 }, (_, i) => ({
    ...event,
    path: ["sibling-" + i],
    status: "failed" as const,
  }));
  const result = summarizeTrace(
    [...rows, event, { ...event, path: ["batch"] }],
    "batch",
  );
  expect(result.routes.slice(0, 2).map((r) => r.path)).toEqual([
    ["batch"],
    ["batch", "item:*", "check"],
  ]);
  expect(result.omittedGroups).toBe(22);
  expect(JSON.stringify(result)).not.toContain(secret);
});

test.each(["batch", "authority", "ordinary", "other-card"] as const)(
  "Eve enforces the selected run boundary in %s mode",
  async (mode) => {
    const card = {
      ...op("reader", "agent", { goal: "Read terms", tools: [] }),
      revision: 4,
    };
    const current = graph("terms", {}, {}, [card, { ...card, id: "peer" }], []);
    const request: BuildRequest = {
      goal: "Check the failed reader",
      selected: mode === "other-card" ? "peer" : undefined,
      current: { revision: 1, definition: current },
      library: [],
      data: [],
      catalog: createOperationCatalog(),
      validate: () => [],
      signal: new AbortController().signal,
      runInspection:
        mode === "ordinary"
          ? undefined
          : {
              graph: "terms",
              revision: 1,
              mode: "test",
              status: "failed",
              ...summarizeTrace([
                { ...event, status: "failed", path: ["reader"] },
                { ...event, status: "skipped", path: ["peer"] },
              ]),
              effects: {
                modelCalls: 1,
                sourceReads: 0,
                other: 0,
                started: 0,
                unknown: 1,
                reportedCostMicros: 0,
                unpriced: 1,
                reservedMicros: 200,
              },
            },
    };
    const next = structuredClone(card);
    if (next.kind === "operation") {
      next.config.goal = "Check the cited terms";
      if (mode === "authority") {
        next.config.tools = ["read-page"];
        next.config.sites = ["terms.example"];
      }
    }
    const edit = {
      name: "validate_workflow",
      input: {
        summary: "Limit the question",
        assumptions: [],
        subgraphs: [],
        changes: [{ type: "replaceNode", node: next }],
      },
    };
    const result = await buildGraph(request, () =>
      mockModel(({ tools, toolResults, lastUserMessage }) => {
        expect(JSON.stringify({ toolResults, lastUserMessage })).not.toContain(
          secret,
        );
        expect(tools.some((t) => t.name === "inspect_run")).toBe(
          mode !== "ordinary",
        );
        if (mode === "ordinary")
          return {
            toolCalls: [
              { name: "abstain", input: { reason: "No selected run." } },
            ],
          };
        if (!toolResults.length)
          return {
            toolCalls: [
              { name: "inspect_run", input: {} },
              ...(mode === "batch" ? [edit] : []),
            ],
          };
        if (toolResults.at(-1)?.name === "inspect_run")
          return { toolCalls: [edit] };
        return "Stop";
      }),
    );
    expect(result).toMatchObject({
      status: "rejected",
      problems: [
        expect.stringMatching(
          mode === "ordinary"
            ? /No selected run/
            : mode === "batch"
              ? /Read inspect_run/
              : /observed card/,
        ),
      ],
    });
  },
);
