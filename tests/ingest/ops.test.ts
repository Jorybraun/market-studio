import { expect, test } from "vitest";
import {
  activeStages,
  addGtmStage,
  addSourceStep,
  compareSiteRules,
  dryRunFlow,
  nodeContract,
  removeGtmStage,
  removeSourceStep,
  stepHandoff,
  updateGtmStage,
} from "../../lib/ingest/ops";
import { initialPlan } from "../../lib/ingest/plan";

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

test("GTM specialist cards compose in scientific order with visible Vercel AI Gateway models", () => {
  let config = initialPlan();
  config = addGtmStage(config, "enrichment").plan;
  config = addGtmStage(config, "source-planner").plan;
  config = addGtmStage(config, "identity").plan;
  config = addGtmStage(config, "qualification").plan;
  config = addGtmStage(config, "outcome").plan;

  expect(activeStages(config).map((s) => s.id)).toEqual([
    "source-planner",
    "identity",
    "enrichment",
    "qualification",
    "outcome",
  ]);
  const withoutIdentity = addGtmStage(initialPlan(), "enrichment").plan;
  expect(nodeContract(withoutIdentity, "enrichment").inputSchema).toBe(
    stepHandoff(withoutIdentity, "enrichment").inputName,
  );
  expect(nodeContract(config, "enrichment").inputSchema).toBe(
    "FrozenCohort/v1",
  );
  expect(nodeContract(config, "enrichment").runtime).toContain(
    "Workspace default",
  );
  config = updateGtmStage(config, "enrichment", {
    model: "openai/gpt-6.3-astra",
  });
  expect(nodeContract(config, "enrichment").runtime).toBe(
    "Planned · Vercel AI Gateway · openai/gpt-6.3-astra",
  );
  expect(stepHandoff(config, "identity")).toMatchObject({
    inputName: "SavedPages/v1",
    outputName: "FrozenCohort/v1",
    passesTo: "Enrich cohort",
  });
  expect(stepHandoff(config, "qualification")).toMatchObject({
    inputName: "VerifiedFacts/v1",
    outputName: "RuleComparison/v1",
    passesTo: "Research packet",
  });
  config = removeGtmStage(config, "outcome");
  expect(activeStages(config).map((s) => s.id)).not.toContain("outcome");
});

test("source planner shows the next model without changing the recorded author or deterministic checks", () => {
  const plan = addGtmStage(initialPlan(), "source-planner").plan;
  plan.brief.planner = "vercel-ai-gateway";
  plan.brief.plannerModel = "openai/gpt-6.3-astra";
  const runtime = {
    kind: "vercel-ai-gateway",
    model: "openai/gpt-6-luna",
  } as const;
  expect(nodeContract(plan, "market", runtime).runtime).toContain(
    "gpt-6.3-astra",
  );
  expect(nodeContract(plan, "criteria", runtime).runtime).toContain(
    "Deterministic",
  );
  expect(nodeContract(plan, "source-planner", runtime).runtime).toContain(
    "gpt-6-luna",
  );
  expect(dryRunFlow(plan, "", runtime).stages[0].runtime).toContain(
    "gpt-6-luna",
  );
  const changed = updateGtmStage(plan, "source-planner", {
    model: "openai/gpt-6.2-sol",
  });
  expect(nodeContract(changed, "source-planner", runtime).runtime).toContain(
    "gpt-6.2-sol",
  );
  expect(
    nodeContract(changed, "source-planner", { kind: "local-rules-v1" }).runtime,
  ).toBe("Local rules · no model");
  expect(
    nodeContract(changed, "source-planner", {
      kind: "managed-agent-v1",
      model: "custom",
    }).runtime,
  ).toBe("Managed agent · custom");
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
