import { expect, test } from "vitest";
import {
  addSourceStep,
  dryRunFlow,
  nodeContract,
  removeSourceStep,
  stepHandoff,
} from "../../lib/ingest/ops";
import { initialPlan } from "../../lib/ingest/plan";

test("workflow operations add and remove bounded source steps and compute handoffs", () => {
  const base = initialPlan();
  const added = addSourceStep(base, "website");
  expect(added.nodeId).toBe("website1");
  expect(added.plan.sources.map((s) => s.id)).toEqual(["search1", "website1"]);
  expect(stepHandoff(added.plan, "market").passesTo).toBe("search1, website1");
  expect(stepHandoff(added.plan, "website1")).toMatchObject({
    receivesFrom: "Define market",
    outputName: "Saved pages",
    passesTo: "Check passages",
  });
  expect(stepHandoff(added.plan, "criteria").receivesFrom).toBe(
    "search1, website1",
  );
  expect(nodeContract(added.plan, "search1")).toMatchObject({
    permission: "Explicit one-run approval",
    inputSchema: "MarketScope/v1",
    outputSchema: "SearchResult[]/v1",
  });
  expect(nodeContract(added.plan, "search1").failureRoutes).toContain(
    "Rate limit → partial coverage",
  );

  const removed = removeSourceStep(added.plan, "website1");
  expect(removed.sources.map((s) => s.id)).toEqual(["search1"]);
  expect(() => removeSourceStep(removed, "search1")).toThrow(/at least one/i);
});

test("dryRunFlow checks supporting, contrary and missing clues without network calls", () => {
  const config = {
    ...initialPlan(),
    brief: {
      question: "Find UK customs brokers checking declarations",
      geography: "GB" as const,
      clues: ["checks customs declarations", "manual filing"],
      against: ["automated clearance"],
      reviewQuestion: "Which steps still require manual review?",
    },
  };
  const result = dryRunFlow(
    config,
    "Our brokerage team checks customs declarations daily. Larger shipments use automated clearance.",
  );
  expect(result.supporting.map((m) => m.clue)).toEqual([
    "checks customs declarations",
  ]);
  expect(result.contrary.map((m) => m.clue)).toEqual(["automated clearance"]);
  expect(result.missingClues).toEqual(["manual filing"]);
  expect(result.reviewQuestion).toBe(
    "Which steps still require manual review?",
  );
});
