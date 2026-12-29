import { initialPlan } from "./plans";
import { expect, test } from "vitest";
import {
  activeStages,
  addGtmStage,
  addSourceStep,
  compareSiteRules,
  dryRunFlow,
  draftOrigin,
  nodeContract,
  removeGtmStage,
  removeSourceStep,
  stepHandoff,
  updateGtmStage,
} from "../../lib/ingest/ops";

test("site comparison counts keyword sets once and preserves unknowns and contrary evidence", () => {
  const finding = {
    document: 1,
    url: "https://oak.example/intake",
    title: "Intake",
    clue: "check documents",
    stance: "for" as const,
    count: 4,
    excerpt: "We check documents.",
  };
  const contrary = {
    ...finding,
    clue: "automatic",
    stance: "against" as const,
  };
  const firm = {
    site: "oak.example",
    documents: 2,
    numbers: [],
    support: [finding, { ...finding, document: 2 }],
    against: [contrary],
  };
  const sites = [firm, { ...firm, site: "elm.example", support: [] }];
  const clues = ["check documents", "Documents CHECK", "paper forms"];
  const stricter = compareSiteRules(sites, clues, 1, 2);
  expect(stricter.counts).toEqual({
    Joined: 0,
    Left: 1,
    Retained: 0,
    Outside: 1,
  });
  expect(stricter.rows[0].result).toMatchObject({
    matches: 1,
    change: "Left",
    missing: ["paper forms"],
  });
  expect(stricter.rows[0].firm.against).toEqual([contrary]);
  expect(stricter.rows[1].result.matches).toBe(0);
  expect(compareSiteRules(sites, clues, 2, 1).counts.Joined).toBe(1);
  expect(compareSiteRules(sites, clues, 0, 0).counts.Retained).toBe(2);
});

test("workflow operations add and remove bounded source steps and compute handoffs", () => {
  const base = initialPlan();
  const added = addSourceStep(base, "website");
  expect(added.nodeId).toBe("website1");
  expect(added.plan.sources.map((s) => s.id)).toEqual(["search1", "website1"]);
  expect(stepHandoff(added.plan, "market").passesTo).toBe("search1, website1");
  expect(stepHandoff(added.plan, "website1")).toMatchObject({
    receivesFrom: "Define market",
    outputName: "SavedPages/v1",
    passesTo: "Check passages",
  });
  expect(stepHandoff(added.plan, "criteria").receivesFrom).toBe(
    "search1, website1",
  );
  expect(nodeContract(added.plan, "search1")).toMatchObject({
    permission: "Explicit one-run approval",
    inputSchema: "MarketSpec/v1",
    outputSchema: "SavedPages/v1",
  });
  expect(nodeContract(added.plan, "search1").failureRoutes).toContain(
    "Rate limit → partial coverage",
  );

  const removed = removeSourceStep(added.plan, "website1");
  expect(removed.sources.map((s) => s.id)).toEqual(["search1"]);
  expect(() => removeSourceStep(removed, "search1")).toThrow(/at least one/i);
});

test("historical stage notes preserve their order and never change the source map", () => {
  const base = initialPlan();
  let config = addGtmStage(base, "enrichment").plan;
  for (const id of [
    "source-planner",
    "identity",
    "qualification",
    "outcome",
  ] as const)
    config = addGtmStage(config, id).plan;
  const ids = activeStages(config).map((stage) => stage.id);
  expect(ids).toEqual([
    "source-planner",
    "identity",
    "enrichment",
    "qualification",
    "outcome",
  ]);
  for (const card of ["market", "search1", "criteria", "packet"]) {
    expect(stepHandoff(config, card)).toEqual(stepHandoff(base, card));
    expect(nodeContract(config, card)).toEqual(nodeContract(base, card));
  }
  for (const id of ids) {
    expect(nodeContract(config, id)).toMatchObject({
      runtime: "Historical note · no execution",
      permission: "Read-only note",
      outputSchema: "None",
    });
  }
  expect(stepHandoff(config, "criteria").outputName).toBe("Cited passages");
  expect(nodeContract(config, "packet").identityRule).toContain(
    "identity is unverified",
  );
  expect(nodeContract(config, "criteria").runtime).toBe(
    "Local keyword matching",
  );
  expect(removeGtmStage(config, "outcome").stages).toHaveLength(4);
});

test("saved planner notes never substitute a workspace model for historical settings", () => {
  const plan = addGtmStage(initialPlan(), "source-planner").plan;
  plan.brief.planner = "vercel-ai-gateway";
  plan.brief.plannerModel = "openai/gpt-6.3-astra";
  const changed = updateGtmStage(plan, "source-planner", {
    model: "openai/gpt-6.2-sol",
  });
  for (const runtime of [
    { kind: "vercel-ai-gateway", model: "openai/gpt-6-luna" },
    { kind: "local-rules-v1" },
    { kind: "managed-agent-v1", model: "custom" },
    { kind: "unavailable" },
  ] as const) {
    expect(nodeContract(plan, "source-planner", runtime).runtime).toBe(
      "Historical note · no execution",
    );
    expect(nodeContract(changed, "source-planner", runtime).runtime).toBe(
      "Historical note · no execution · recorded model openai/gpt-6.2-sol",
    );
    expect(dryRunFlow(changed, "", runtime).stages[0].runtime).toBe(
      nodeContract(changed, "source-planner", runtime).runtime,
    );
    expect(draftOrigin(changed.brief)).toContain("openai/gpt-6.3-astra");
  }
});

test("dryRunFlow checks supporting, contrary and missing clues without network calls", () => {
  const config = addGtmStage(
    {
      ...initialPlan(),
      brief: {
        question: "Find UK customs brokers checking declarations",
        geography: "GB" as const,
        clues: ["checks customs declarations", "manual filing"],
        against: ["automated clearance"],
        reviewQuestion: "Which steps still require manual review?",
      },
    },
    "identity",
  ).plan;
  const result = dryRunFlow(
    config,
    "Our brokerage team checks customs declarations daily. Larger shipments use automated clearance.",
  );
  expect(result.stages.map((s) => s.id)).toEqual(["identity"]);
  expect(result.supporting.map((m) => m.clue)).toEqual([
    "checks customs declarations",
  ]);
  expect(result.contrary.map((m) => m.clue)).toEqual(["automated clearance"]);
  expect(result.missingClues).toEqual(["manual filing"]);
  expect(result.reviewQuestion).toBe(
    "Which steps still require manual review?",
  );
});
