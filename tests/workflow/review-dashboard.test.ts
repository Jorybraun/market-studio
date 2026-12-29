import { mockModel } from "eve/evals";
import { it, expect } from "vitest";
import { buildGraph } from "../../lib/agents/graph-builder";
import { graphPatch } from "../../lib/agents/graph-builder/patch";
import {
  dashboard,
  defaultDashboard,
  type Dashboard,
} from "../../lib/workflow/dashboard";
import {
  reviewedDashboard,
  type ReviewedList,
} from "../../app/components/graph-studio/review-dashboard";
import type { ResearchRow } from "../../app/components/graph-studio/research-list";
import { changes } from "../../app/components/graph-studio/model";
import { save, connect, workspace } from "./workspace";
import { graph, op, port } from "./fixture";
import { createOperationCatalog } from "../../lib/workflow-operations";
import { checkGraph } from "../../lib/workflow/graph";

const first: ResearchRow = {
  accountId: "GB:00000123",
  key: "one",
  name: "Sample Kilns",
  status: "supported",
  gaps: [],
  claims: [
    {
      kind: "workflow_step",
      verdict: "supported",
      quote: "Record every load.",
      url: "https://kilns.example/load",
      observedAt: "2026-01-01T12:00:00.000Z",
      dated: null,
      fixture: true,
      proposition: "Load",
    },
  ],
};
const unknown: ResearchRow = {
  ...first,
  accountId: "GB:00000124",
  key: "two",
  status: "unknown",
  claims: [],
  gaps: ["No dated evidence."],
};
const firstList: ReviewedList = {
  review: "a".repeat(64),
  listName: "Kiln observations",
  run: "run-" + crypto.randomUUID(),
  number: 1,
  revision: 1,
  graph: "kilns",
  question: "How are kilns loaded?",
  dataMode: "test",
  rows: [first, unknown, { ...unknown, status: "held", accountId: null }],
};
const later: ReviewedList = {
  ...firstList,
  review: "b".repeat(64),
  run: "run-" + crypto.randomUUID(),
  number: 2,
  revision: 2,
  rows: [
    {
      ...first,
      status: "contradicted",
      claims: [
        {
          ...first.claims[0],
          verdict: "contradicted",
          observedAt: "2026-02-01T11:12:00.000Z",
          quote: "The conveyor loads automatically.",
        },
      ],
    },
  ],
};
function result(spec: Partial<Dashboard> = {}, rows = [firstList, later]) {
  const view = reviewedDashboard(
    { ...defaultDashboard, ...spec },
    "kilns",
    "test",
    rows,
  );
  if ("error" in view) throw Error(view.error);
  return view;
}
it("counts an identity once across lists, keeps contradictions and unknowns and reconciles every drill-down", () => {
  const view = result({ grouping: "by list" });
  expect(view.total.members).toHaveLength(2);
  expect(view.total.separate).toHaveLength(1);
  expect(view.groups.map((g) => g.members.length)).toEqual([2, 1]);
  expect(view.total.buckets.map((b) => b.label)).toEqual(["Mixed", "Unknown"]);
  expect(view.total.buckets[0].companies[0].evidence.map((c) => c.run)).toEqual(
    [later.run, firstList.run],
  );
  for (const group of [view.total, ...view.groups]) {
    expect(group.buckets.flatMap((b) => b.companies)).toHaveLength(
      group.members.length,
    );
    expect(new Set(group.members.map((c) => c.record.key)).size).toBe(
      group.members.length,
    );
  }
  expect(result({ metric: "recency" }).total.buckets[0].label).toBe("2026-02");
  expect(result({ metric: "contradictions" }).total.buckets[0].label).toBe(
    "Contrary evidence",
  );
  expect(result({ observedThrough: "2026-01-31" }).total.buckets[0].label).toBe(
    "Supported",
  );
  expect(result({ field: "staffing_role" }).total.buckets).toMatchObject([
    { label: "Unknown", companies: [{}, {}] },
  ]);
});
it("a refresh sees a new run while a pin reproduces the original selection and rejects missing or mixed modes", () => {
  const initial = result({}, [firstList]);
  const pinned = { ...defaultDashboard, snapshot: initial.snapshot };
  expect(result(pinned)).toEqual(initial);
  expect(result().total.buckets[0].label).toBe("Mixed");
  expect(() => result(pinned, [later])).toThrow("unavailable");
  expect(
    reviewedDashboard(pinned, "kilns", "live", [firstList]),
  ).toHaveProperty("error");
  const live = reviewedDashboard(defaultDashboard, "kilns", "live", [
    firstList,
    { ...later, dataMode: "live" },
  ]);
  expect(live).toMatchObject({
    total: {
      members: [],
      separate: [{ separate: "Includes fixture evidence" }],
    },
  });
  expect(
    result({}, [firstList, { ...later, graph: "another" }]).snapshot.runs,
  ).toEqual([firstList.run]);
  expect(
    result({ population: "workspace" }, [
      firstList,
      { ...later, graph: "another" },
    ]).lists,
  ).toBe(2);
});
it("keeps identically named approvals distinct across refresh and company drill-down", () => {
  const second = { ...firstList, review: "b".repeat(64) };
  const byList = { grouping: "by list" as const };
  const initial = result(byList, [firstList, second]);
  const refresh = result({ ...byList, snapshot: initial.snapshot }, [
    second,
    firstList,
  ]);
  const names = initial.groups.map((g) => g.title);
  expect(names[0]).toContain("Approval 1");
  expect(names[1]).toContain("Approval 2");
  expect(refresh.groups.map((g) => g.title)).toEqual([...names].reverse());
  for (const g of refresh.groups) {
    const origin = g.members[0].record.history[0];
    expect(g.title).toContain(origin.listName);
  }
  expect(firstList.listName).toBe("Kiln observations");
});

it("pins both approvals within a run and refuses missing, duplicate or substituted lists", () => {
  const second = {
    ...later,
    run: firstList.run,
    number: 1,
    revision: 1,
    listName: "Other kilns",
  };
  const initial = result({ grouping: "by list" }, [firstList, second]);
  expect(initial.snapshot).toEqual({
    mode: "test",
    runs: [firstList.run],
    reviews: [firstList.review, second.review],
  });
  expect(initial.groups).toHaveLength(2);
  const pinned = { grouping: "by list" as const, snapshot: initial.snapshot };
  const third = { ...second, review: "c".repeat(64) };
  expect(result(pinned, [firstList, second, third])).toEqual(initial);
  expect(() => result(pinned, [firstList])).toThrow("unavailable");
  expect(() => result(pinned, [firstList, third])).toThrow("unavailable");
  expect(() => result(pinned, [second, second])).toThrow("ambiguous");
  expect(() =>
    result({ snapshot: { mode: "test", runs: [firstList.run] } }, [firstList]),
  ).toThrow("unavailable");
  expect(
    dashboard.safeParse({
      ...defaultDashboard,
      snapshot: {
        ...initial.snapshot,
        reviews: [firstList.review, firstList.review],
      },
    }).success,
  ).toBe(false);
  const [known, missing] = initial.groups[0].members;
  expect(known.evidence[0]).toMatchObject({
    question: firstList.question,
    listName: firstList.listName,
    run: firstList.run,
    proposition: "Load",
  });
  expect(missing.label).toBe("Unknown");
  expect(missing.record.history[0]).toMatchObject({
    question: firstList.question,
    listName: firstList.listName,
    run: firstList.run,
  });
});
it("Eve proposes a bounded dashboard and a graph revision persists it without editing research steps", async () => {
  const catalog = createOperationCatalog();
  const market = catalog.get("define-market@1")!;
  const definition = graph(
    "kilns",
    {},
    { market: port("market") },
    [op("market", market.id, market.defaultConfig)],
    ["market.market > output.market"],
  );
  const proposal = {
    ...defaultDashboard,
    metric: "contradictions" as const,
    title: "Which leads have counterevidence?",
  };
  const response = await buildGraph(
    {
      goal: proposal.title,
      signal: new AbortController().signal,
      current: { definition, revision: 1 },
      catalog,
      data: [],
      library: [],
      validate: (d, lib) => checkGraph(d, lib, catalog),
    },
    () =>
      mockModel(({ toolResults }) => {
        const call = (name: string, input: Record<string, unknown>) => ({
          toolCalls: [{ name, input }],
        });
        if (!toolResults.length) return call("inspect_workflow", {});
        if (toolResults.length === 1)
          return call("validate_workflow", {
            summary: "Compare contrary evidence",
            assumptions: [],
            subgraphs: [],
            changes: [{ type: "setDashboard", view: proposal }],
          });
        const { draft } = toolResults[1].output as { draft: string };
        return call("propose_workflow", { draft });
      }),
  );
  if (response.status !== "proposed") throw Error(response.problems.join(", "));
  expect(response.preview).toEqual({ ...definition, dashboard: proposal });
  const session = connect(workspace(), catalog);
  await save(session, definition);
  const next = {
    ...response.preview,
    dashboard: { ...proposal, snapshot: result().snapshot },
  };
  expect(
    changes({ definition, layout: {} }, { definition: next, layout: {} })
      .program,
  ).toContain("dashboard edited");
  expect(await session.workflow.save(next, 1)).toMatchObject({ revision: 2 });
  expect(
    (await session.storage.graph({ graph: "kilns", revision: 2 }))?.dashboard,
  ).toEqual(next.dashboard);
  expect(
    (await session.storage.graph({ graph: "kilns", revision: 1 }))?.dashboard,
  ).toBeUndefined();
});
it("a dashboard cannot supply records, executable queries, arbitrary selectors or reversed dates", () => {
  for (const fields of [
    { sql: "find things" },
    { rows: [] },
    { metric: "score" },
    { observedFrom: "2026-02-01", observedThrough: "2026-01-01" },
  ])
    expect(
      dashboard.safeParse({ ...defaultDashboard, ...fields }).success,
    ).toBe(false);
  expect(
    graphPatch.safeParse([
      {
        type: "setDashboard",
        view: { ...defaultDashboard, snapshot: result().snapshot },
      },
    ]).success,
  ).toBe(false);
});

it("a native Eve turn never sees dashboard run IDs and cannot insert a pinned nested view", async () => {
  const catalog = createOperationCatalog();
  const market = catalog.get("define-market@1")!;
  const saved = {
    ...graph(
      "kilns",
      {},
      { market: port("market") },
      [op("market", market.id, market.defaultConfig)],
      ["market.market > output.market"],
    ),
    dashboard: { ...defaultDashboard, snapshot: result().snapshot },
  };
  const current = { ...saved, id: "overview" };
  const captured: string[] = [];
  const response = await buildGraph(
    {
      goal: "Add a comparison graph.",
      signal: new AbortController().signal,
      current: { definition: current, revision: 4 },
      catalog,
      data: [],
      library: [{ definition: saved, revision: 1 }],
      validate: (d, lib) => checkGraph(d, lib, catalog),
    },
    () =>
      mockModel(({ lastUserMessage, toolResults }) => {
        const call = (name: string, input: Record<string, unknown>) => ({
          toolCalls: [{ name, input }],
        });
        captured.push(JSON.stringify([lastUserMessage, toolResults]));
        if (!toolResults.length) return call("inspect_workflow", {});
        if (toolResults.length === 1)
          return call("inspect_workflow", {
            saved: { graph: "kilns", revision: 1 },
          });
        if (toolResults.length === 2) return call("list_capabilities", {});
        if (toolResults.length === 3)
          return call("validate_workflow", {
            summary: "Insert a pinned body",
            assumptions: [],
            subgraphs: [
              {
                ...saved,
                id: "unknown",
                dashboard: {
                  ...defaultDashboard,
                  snapshot: {
                    mode: "test",
                    runs: ["run-" + crypto.randomUUID()],
                  },
                },
              },
            ],
            changes: [{ type: "rename", name: "Rejected preview" }],
          });
        const checked = toolResults.at(-1)?.output as
          | { draft?: string }
          | undefined;
        if (checked?.draft)
          return call("propose_workflow", { draft: checked.draft });
        return call("abstain", { reason: "No such selection." });
      }),
  );
  expect(response.status).toBe("rejected");
  expect(captured.length).toBeGreaterThanOrEqual(4);
  expect(captured[3]).toContain(defaultDashboard.title);
  for (const ref of [
    ...saved.dashboard.snapshot.runs,
    ...saved.dashboard.snapshot.reviews,
  ])
    expect(captured.join("")).not.toContain(ref);
  expect(saved.dashboard.snapshot.runs).toHaveLength(2);
  expect(current.dashboard.snapshot.runs).toHaveLength(2);
});
