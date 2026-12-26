import { it, expect } from "vitest";
import {
  converse,
  validateWorkflow,
} from "../../lib/agents/source-planner/workflow";
import {
  applyCanvasActions,
  canvasAction,
} from "../../lib/ingest/conversation";
import { initialPlan } from "../../lib/ingest/plan";
const request = {
  history: [],
  message: "Find freight operators",
  fresh: true,
  canvas: "{}",
};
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
