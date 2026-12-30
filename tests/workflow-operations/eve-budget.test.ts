import { expect, it } from "vitest";
import { modelBudgetSummary } from "../../lib/workflow-operations/eve-budget";

it.each([
  [0, "$0.00"],
  [1, "$0.000001"],
  [125_000, "$0.125"],
  [1_230_000, "$1.23"],
] as const)(
  "Eve labels %i micros as model budget including possible unpriced reservations",
  (micros, amount) => {
    expect(modelBudgetSummary(micros)).toBe(
      `${amount} counted against the model budget, including any unpriced reservations`,
    );
  },
);
