import { isDeepStrictEqual } from "node:util";
import { connectors, type Plan } from "./plan";

// A known refusal before dispatch is different from an uncertain read.
export class ApprovalConflict extends Error {
  constructor() {
    super(
      "The saved source plan or original permissions do not match this request. Review the plan before starting a new run.",
    );
  }
}

export function checkReviewedPlan(saved: Plan, reviewed?: Plan) {
  if (reviewed && !isDeepStrictEqual(saved, reviewed))
    throw new ApprovalConflict();
}

export function startApproval(
  plan: Plan,
  version: number,
  allowed: string[],
  step: boolean,
) {
  return {
    version,
    step,
    connectors: Object.fromEntries(
      plan.sources.map((s) => [s.id, connectors[s.kind].revision]),
    ),
    problem: plan.brief.question,
    // A permission set has no ordering. Store it in immutable source order.
    allowed: plan.sources
      .filter((s) => allowed.includes(s.id))
      .map((s) => s.id),
  };
}

// Never infer an original grant or start mode from mutable branch progress.
// Historical runs without an unambiguous start stay readable and replayable.
export function checkRetry(
  prior: { id: number; version: number },
  events: { source: string | null; detail: string }[],
  approval: ReturnType<typeof startApproval>,
) {
  if (
    prior.version !== approval.version ||
    events.length !== 1 ||
    events[0].source !== null
  )
    throw new ApprovalConflict();
  let saved: unknown;
  try {
    saved = JSON.parse(events[0].detail);
  } catch {
    throw new ApprovalConflict();
  }
  if (!isDeepStrictEqual(saved, approval)) throw new ApprovalConflict();
  return prior.id;
}
