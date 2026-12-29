import { z } from "zod";
import { defineOperation } from "./define";

// A trigger can enqueue a study. It cannot decide that the model may run.
const choices = ["plan", "dismiss"];
export const reviewStudy = defineOperation({
  id: "review-study-change",
  title: "Review changed coverage",
  description:
    "Hold a follow-up for a person to approve or dismiss before any model call.",
  config: z.strictObject({}),
  defaultConfig: {},
  inputs: { change: { type: "coverage-change" } },
  outputs: { study: "enrichment-study" },
  effect: "pure",
  choices: () => choices,
  policy: {
    authority: "person",
    budget: "No calls. The next cards require a separate model grant.",
    retry: { automatic: true, reason: "Reuse the recorded review decision." },
    sideEffect: "None. Planning never carries out an experiment.",
    trace: "Study scope, aggregate coverage change and decision.",
  },
  run({
    inputs: {
      change: { study, review },
    },
    decision,
    context,
  }) {
    const cap = context.modelBudgetMicros;
    if (
      context.event.type !== "reviewed.coverage.changed" ||
      cap === undefined ||
      cap !== review.budgetCents * 10000
    )
      throw Error("The review does not match the run grant.");
    if (!decision)
      return {
        reason: [
          study.goal,
          ...study.lessons,
          "Plan with the designer and critic for up to " +
            cap / 10000 +
            " US cents, or dismiss without making a model call.",
        ].join(" "),
        choices,
        payload: review,
      };
    const plan = decision.choice === "plan";
    return {
      port: "study",
      value: plan ? study : { ...study, stop: "abstained" as const },
      summary: plan ? "Study approved" : "Dismissed before planning",
    };
  },
});
