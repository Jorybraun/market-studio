import { it, expect } from "vitest";
import {
  converse,
  validateWorkflow,
} from "../../lib/agents/source-planner/workflow";
import {
  applyCanvasActions,
  canvasAction,
  canvasContext,
} from "../../lib/ingest/conversation";
import { GTM_STAGE_TEMPLATES, initialPlan } from "../../lib/ingest/plan";
const request = {
  history: [],
  message: "Find freight operators",
  fresh: true,
  canvas: "{}",
};
it("accepts public email workflow topics but blocks contact details before generation", async () => {
  const input = (query: string) => ({
    ...request,
    canvas: JSON.stringify({ sources: [{ queries: [query] }] }),
  });
  const reply = async () => ({
    reply: "Review email automation.",
    actions: [],
    draft: null,
  });
  await expect(
    converse(input("email automation"), reply),
  ).resolves.toMatchObject({ actions: [] });
  for (const query of [
    "private emails",
    "email addresses",
    "email automation a@example.org",
  ])
    await expect(converse(input(query), reply)).rejects.toThrow(/contact data/);
});

it("shares selected card settings and routes without sending website paths or blocking safe chat", async () => {
  const stages = Object.values(GTM_STAGE_TEMPLATES);
  const config = {
    ...initialPlan(),
    stages,
    sources: [
      {
        kind: "website" as const,
        id: "website1",
        seeds: ["https://freight.example/internal?test=1"],
        path: "/internal",
        pages: 1,
        depth: 0,
      },
    ],
  };
  for (const id of [
    "market",
    "criteria",
    "packet",
    "website1",
    ...stages.map((s) => s.id),
  ]) {
    const context = canvasContext(config, id);
    expect(
      context.selectedCard?.contract?.failureRoutes.length,
    ).toBeGreaterThan(0);
    const canvas = JSON.stringify(context);
    expect(canvas).not.toContain("internal?");
    expect(canvas).not.toContain("/internal");
    await expect(
      converse({ ...request, canvas }, async () => ({
        reply: "Ready",
        draft: null,
        actions: [],
      })),
    ).resolves.toMatchObject({ reply: "Ready" });
  }
});

it("supports clarification and a validated research draft from an answer", async () => {
  const ask = await converse(request, async () => ({
    reply: "What region?",
    draft: null,
    actions: [],
  }));
  expect(ask.draft).toBeUndefined();
  const turn = await converse(
    {
      ...request,
      message: "UK",
      history: [{ role: "assistant", text: ask.reply }],
    },
    async (context) => {
      expect(context).toContain("What region?");
      return {
        reply: "Check their customs workflows.",
        actions: [],
        draft: {
          name: "Freight",
          goal: "Find UK freight operators",
          source: "services",
          query: "UK freight customs checks",
          counterQuery: "automated freight customs",
          clues: ["customs review", "import documents"],
          against: "automated customs",
          check: "Which freight steps need people?",
        },
      };
    },
  );
  expect(turn.draft?.brief.geography).toBe("GB");
  expect(turn.draft?.sources).toHaveLength(1);
  const { plan } = applyCanvasActions(turn.draft!, [
    { action: "add", target: "website", values: [] },
    {
      action: "websites",
      target: "website1",
      values: ["https://freight.example"],
    },
  ]);
  expect(plan.sources[1]).toMatchObject({ pages: 1, depth: 0 });
  expect(() => validateWorkflow(plan)).not.toThrow();
  const empty = applyCanvasActions(turn.draft!, [
    { action: "add", target: "website", values: [] },
  ]).plan;
  const reply = applyCanvasActions(empty, [
    {
      action: "websites",
      target: "website1",
      values: ["https://freight.example"],
    },
  ]);
  expect(reply.plan).toEqual(plan);
  expect(() => validateWorkflow(reply.plan)).not.toThrow();
});
it("only needs the new address to extend a website card without losing existing URLs", async () => {
  const first = "https://first.example/services";
  const second = "https://second.example";
  const target = "website1";
  const { plan } = applyCanvasActions({ ...initialPlan(), sources: [] }, [
    { action: "add", target: "website", values: [] },
    { action: "websites", target, values: [first] },
  ]);
  const turn = await converse(
    { ...request, fresh: false, message: second },
    async () => ({
      reply: "Added",
      draft: null,
      actions: [{ action: "websites", target, values: [second, second] }],
    }),
  );
  expect(applyCanvasActions(plan, turn.actions).plan.sources[0]).toMatchObject({
    seeds: [first, second],
    pages: 2,
    depth: 0,
  });
  expect(plan.sources[0]).toMatchObject({ seeds: [first] });
});

it("rejects an out-of-scope website reply even alongside a valid address", () => {
  const original = {
    ...initialPlan(),
    sources: [
      {
        id: "website1",
        kind: "website" as const,
        seeds: ["https://freight.example/services"],
        path: "/services/",
        pages: 2,
        depth: 1,
      },
    ],
  };
  const append = (suffix: string) =>
    applyCanvasActions(original, [
      {
        action: "websites",
        target: "website1",
        values: ["https://other.example/" + suffix],
      },
    ]);
  expect(() => append("services-old")).toThrow(/within/);
  expect(append("services").plan.sources[0]).toMatchObject({
    pages: 2,
    depth: 1,
  });
  expect(append("services/public").plan.sources[0]).toMatchObject({
    pages: 2,
    depth: 1,
  });
  expect(original.sources[0].seeds).toHaveLength(1);
});

it("rejects authority changes, invented URLs and invalid batches without mutating the draft", async () => {
  for (const action of [
    "start",
    "grant",
    "save",
    "approve",
    "fetch",
    "run",
    "model",
  ])
    expect(
      canvasAction.safeParse({ action, target: "search1", values: [] }).success,
    ).toBe(false);
  await expect(
    converse(request, async () => ({
      reply: "Website",
      draft: null,
      actions: [
        {
          action: "websites",
          target: "website1",
          values: ["https://fictional.example"],
        },
      ],
    })),
  ).rejects.toThrow(/Include each/);
  const original = initialPlan();
  const copy = structuredClone(original);
  expect(() =>
    applyCanvasActions(original, [
      { action: "add", target: "identity", values: [] },
      { action: "remove", target: "market", values: [] },
    ]),
  ).toThrow();
  expect(original).toEqual(copy);
});
