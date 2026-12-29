import { mockModel } from "eve/evals";
import { expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";
import { planEnrichment } from "../../lib/agents/graph-builder/research";
import { Ingest } from "../../lib/ingest/store";
import { evaluatePlanning } from "../../lib/mcp/evaluate-planning";
import { Store } from "../../lib/store";
import { reviewTools } from "../../lib/workflow/study-tools";
import {
  createOperationCatalog,
  type AgentModel,
} from "../../lib/workflow-operations";
import { researchModelRefs } from "../../lib/workflow-operations/models";
import { testDependencies } from "../../lib/workflow-test-data";
import { harness } from "../workflow-operations/harness";
import { connect, save, start, workspace } from "./workspace";

const request = {
  prefix: "kilns",
  market: "Ceramic studios",
  goal: "What would distinguish a manual from an automated firing log?",
  rounds: 2,
  lessons: [],
};
const designer = "design-enrichment-test";
const critic = "challenge-enrichment-test";
const native = { revision: 2 };
const study = {
  market: request.market,
  rounds: request.rounds,
  lessons: request.lessons,
  goal: request.goal,
  question: request.goal,
  cohort: null,
  companies: 0,
  held: 0,
  history: [],
  stop: null,
  coverage: [],
};
const inspect = { name: "inspect_coverage", input: { kind: "workflow_step" } };

function setup(replace?: (adapter: AgentModel) => AgentModel) {
  const file = workspace();
  const store = new Store(file);
  onTestFinished(() => store.db.close());
  const deps = testDependencies(store, new Ingest(store));
  const models = new Map(deps.agentModels);
  const { reader } = researchModelRefs;
  if (replace) models.set(reader, replace(models.get(reader)!));
  const catalog = createOperationCatalog({ ...deps, agentModels: models });
  return { catalog, file, studio: harness(catalog) };
}

it("new enrichment loops use two native Eve cards, critique a weak join and preserve the study evaluator and restart replay", async () => {
  const { catalog, file } = setup();
  const session = connect(file, catalog, { dependencies: { data: "test" } });
  const plan = planEnrichment(request, catalog, []);
  expect(
    plan.definitions[0].nodes.map(
      (n) => n.kind === "operation" && [n.operation, n.revision],
    ),
  ).toEqual([
    [designer, 2],
    [critic, 2],
  ]);
  expect(plan.requiredGrants).toEqual(["model.call"]);
  const ref = await save(session, ...plan.definitions);
  const run = await start(session, ref, {}, [
    { id: "model.call", budgetMicros: 1000000 },
  ]);
  const { storage } = session;
  expect((await storage.run(run))?.outputs?.experiments).toMatchObject({
    stop: "finished",
    history: [
      { review: { verdict: "revise" } },
      {
        proposal: {
          identityCheck: expect.stringContaining("registration number"),
        },
        review: { verdict: "shortlist" },
      },
    ],
  });
  const effects = await storage.effects(run);
  expect(effects).toHaveLength(8);
  for (const effect of effects) {
    expect(effect.receipt).toMatchObject({
      framework: "eve@1.30.0",
      id: expect.stringMatching(/^fixture-eve-/),
    });
    expect(effect.value).toMatchObject({
      response: {
        content: expect.arrayContaining([
          expect.objectContaining({ type: "tool-call" }),
        ]),
      },
      text: expect.any(String),
      costMicros: 0,
    });
  }
  expect(
    await evaluatePlanning(storage, {
      labeler: "synthetic-kilns",
      cases: [
        {
          run,
          first: ["staffing_role"],
          priority: ["staffing_role"],
          stops: ["finished"],
        },
      ],
    }),
  ).toMatchObject({
    calls: 8,
    dataMode: "test",
    accuracy: { value: 1 },
    unknownCostCalls: 0,
  });
  session.store.db.close();
  const blocked = vi.fn(() => {
    throw Error("Dispatched on replay");
  });
  const offline = setup((a) => ({
    ...a,
    languageModel: () => mockModel(blocked),
  }));
  const reopened = connect(file, offline.catalog, {
    dependencies: { data: "test" },
  });
  expect(await reopened.workflow.replay(run)).toMatchObject({ status: "same" });
  expect(blocked).not.toHaveBeenCalled();
  expect(await reopened.storage.effects(run)).toHaveLength(8);
});

it("native planning rejects a changed raw verdict even if the normalized answer still matches", async () => {
  const { catalog, file } = setup();
  const session = connect(file, catalog, { dependencies: { data: "test" } });
  const ref = await save(
    session,
    ...planEnrichment(request, catalog, []).definitions,
  );
  const run = await start(session, ref, {}, [
    { id: "model.call", budgetMicros: 1000000 },
  ]);
  const { storage } = session;
  const effects = await storage.effects(run);
  const review = effects.find((e) =>
    JSON.stringify(e.value).includes("review_test"),
  )!;
  const value = review.value as {
    response: { content: { type: string; input: string }[] };
  };
  const call = value.response.content.find(
    (part) => part.type === "tool-call",
  )!;
  call.input = JSON.stringify({
    verdict: "discard",
    reason: "Edited after review",
  });
  await expect(
    evaluatePlanning(
      {
        run: (id) => storage.run(id),
        outcomes: (id) => storage.outcomes(id),
        effects: async () => effects,
      },
      {
        labeler: "synthetic-kilns",
        cases: [
          {
            run,
            first: ["staffing_role"],
            priority: ["staffing_role"],
            stops: ["finished"],
          },
        ],
      },
    ),
  ).rejects.toThrow("Invalid recorded study model reply");
});

it("a workspace cap leaves a replayable refusal without counting a model dispatch", async () => {
  vi.stubEnv("STUDIO_SPEND_CAP_USD", "0");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const dispatch = vi.fn(() => {
    throw Error("Unexpected dispatch");
  });
  const { catalog, file } = setup((a) => ({
    ...a,
    version: { ...a.version, price: { input: 0.1, output: 0.1 } },
    languageModel: () => mockModel(dispatch),
  }));
  const session = connect(file, catalog, { dependencies: { data: "test" } });
  const ref = await save(
    session,
    ...planEnrichment(request, catalog, []).definitions,
  );
  const run = await start(session, ref, {}, [
    { id: "model.call", budgetMicros: 1000000 },
  ]);
  expect(await session.storage.effects(run)).toMatchObject([
    { receipt: { id: "spend-cap" } },
  ]);
  expect(
    await evaluatePlanning(session.storage, {
      labeler: "synthetic-budget",
      cases: [{ run, first: [], priority: [], stops: ["budget"] }],
    }),
  ).toMatchObject({ calls: 0, unknownCostCalls: 0, accuracy: { value: 1 } });
  vi.stubEnv("STUDIO_SPEND_CAP_USD", "5");
  expect(await session.workflow.replay(run)).toMatchObject({ status: "same" });
  expect(dispatch).not.toHaveBeenCalled();
});

it("a changed native review schema blocks queued work before either model is called", async () => {
  const { catalog, file } = setup();
  const session = connect(file, catalog, { dependencies: { data: "test" } });
  const ref = await save(
    session,
    ...planEnrichment(request, catalog, []).definitions,
  );
  const { id } = await session.workflow.start({
    ...ref,
    inputs: {},
    grants: [{ id: "model.call", budgetMicros: 1000000 }],
    event: { id: "version-change", type: "test.requested" },
  });
  const review = reviewTools.review_test;
  const original = review.inputSchema;
  try {
    review.inputSchema = original.extend({ reason: z.string().min(60) });
    const restarted = connect(file, setup().catalog, {
      dependencies: { data: "test" },
    });
    await restarted.drain();
    expect(await restarted.storage.run(id)).toMatchObject({
      status: "failed",
      error: "A pinned graph, operation or dependency has changed",
    });
    expect(await restarted.storage.effects(id)).toEqual([]);
  } finally {
    review.inputSchema = original;
  }
});

it("a controlled coverage change switches the selected field and source, and cannot reuse the first action", async () => {
  const { studio } = setup();
  const inspectGap = (contrary: number, node: string) =>
    studio.emit(
      designer,
      {
        study: {
          ...study,
          companies: 1,
          coverage: [
            {
              kind: "workflow_step",
              supported: 1 - contrary,
              contrary,
              both: 0,
              unresolved: 0,
            },
          ],
        },
      },
      {},
      { ...native, node },
    );
  const before = await inspectGap(0, "before");
  expect(before.value.proposal).toMatchObject({
    kind: "staffing_role",
    source: "job posting",
    field: "Team responsible for exceptions",
  });
  await expect(inspectGap(1, "before")).rejects.toThrow("Changed effect input");
  const after = await inspectGap(1, "after");
  expect(after.value.proposal).toMatchObject({
    kind: "existing_solution",
    source: "company publication",
    field: "Named integration and rollout date",
  });
  await expect(
    studio.emit(
      critic,
      { proposal: before.value },
      { model: researchModelRefs.reader },
      native,
    ),
  ).rejects.toThrow("different model");
  expect(studio.calls).toHaveLength(6);
});

it.each([
  ["abstained", [{ name: "stop", input: {} }], 1],
  ["duplicate", [inspect], 2],
  ["invalid reply", [{ name: "propose_test", input: {} }], 1],
  ["invalid reply", [inspect, { name: "stop", input: {} }], 1],
] as const)(
  "the native designer stops with %s and never delegates an invalid proposal",
  async (stop, calls, count) => {
    const reply = vi.fn(() => ({ toolCalls: [...calls] }));
    const { studio } = setup((a) => ({
      ...a,
      languageModel: () => mockModel(reply),
    }));
    const run = () => studio.emit(designer, { study }, {}, native);
    expect(await run()).toMatchObject({
      port: "complete",
      value: { stop, history: [] },
    });
    expect(await run()).toMatchObject({
      port: "complete",
      value: { stop, history: [] },
    });
    expect(reply).toHaveBeenCalledTimes(count);
  },
);

it("a designer out of budget makes no calls and a step limit never produces an unchecked proposal", async () => {
  const { studio } = setup((a) => ({
    ...a,
    version: { ...a.version, price: { input: 100, output: 100 } },
  }));
  expect(
    await studio.emit(designer, { study }, { spendingLimitCents: 1 }, native),
  ).toMatchObject({ port: "complete", value: { stop: "budget" } });
  expect(studio.calls).toHaveLength(0);
  const bounded = setup().studio;
  expect(
    await bounded.emit(designer, { study }, { maxSteps: 2 }, native),
  ).toMatchObject({ port: "complete", value: { stop: "limit" } });
  expect(bounded.calls).toHaveLength(2);
});
