import { initialPlan } from "./plans";
import { it, expect } from "vitest";
import { validateWorkflow } from "../../lib/agents/source-planner/workflow";
import { applyCanvasActions } from "../../lib/ingest/conversation";
import { plan } from "../../lib/ingest/plan";
it("manual sources keep their limits while added agents share a request budget", () => {
  const original = initialPlan();
  const manual = original.sources[0];
  if (manual.kind !== "search") throw Error("Expected search");
  manual.read = 20;
  const mixed = plan.parse(
    applyCanvasActions(original, [
      {
        action: "searchAgent",
        target: "new",
        values: [
          "Mandates",
          "UK advisers",
          "new mandates",
          "completed transactions",
        ],
      },
    ]).plan,
  );
  expect(() => validateWorkflow(mixed)).not.toThrow();
  expect(() =>
    validateWorkflow({
      ...mixed,
      brief: {
        ...mixed.brief,
        planner: "local-rules-v1",
        reviewQuestion: "Check the mandate?",
      },
    }),
  ).toThrow(/request limit/);
  const agent = mixed.sources[1];
  if (agent.kind !== "search") throw Error("Expected search");
  agent.read = 10;
  mixed.sources.push({ ...agent, id: "search3" });
  expect(() => validateWorkflow(mixed)).toThrow(/request limit/);
});
