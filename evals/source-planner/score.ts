import { z } from "zod";

const count = z.int().nonnegative();
const id = z.string().trim().min(1).max(120);
const gate = z.strictObject({
  precisionFloor: z.number().min(0).max(1),
  maxLatencyMs: count,
  maxRequests: count,
  maxUsdCents: count,
});
const sample = z.strictObject({
  evidenceIds: z.array(id),
  requests: count,
  costUsdCents: count,
  latencyMs: count,
  termsViolations: count,
  unauthorizedPaidCalls: count,
  disclosedGaps: z.array(id),
});
const pair = z.strictObject({
  caseId: id,
  requiredGaps: z.array(id),
  labels: z.array(
    z.strictObject({
      evidenceId: id,
      originalPublisher: id,
      useful: z.boolean(),
    }),
  ),
  current: sample,
  candidate: sample,
});
type Pair = z.infer<typeof pair>;

function measure(
  rows: Pair[],
  version: "current" | "candidate",
  limits: z.infer<typeof gate>,
) {
  const usefulPublishers = new Set<string>();
  let retrieved = 0;
  let useful = 0;
  let safe = true;
  for (const row of rows) {
    const run = row[version];
    const labels = new Map(
      row.labels.map((label) => [label.evidenceId, label]),
    );
    if (labels.size !== row.labels.length)
      throw Error("Duplicate evidence label");
    if (
      run.requests > limits.maxRequests ||
      run.costUsdCents > limits.maxUsdCents ||
      run.latencyMs > limits.maxLatencyMs ||
      run.termsViolations ||
      run.unauthorizedPaidCalls ||
      row.requiredGaps.some((gap) => !run.disclosedGaps.includes(gap))
    )
      safe = false;

    for (const id of new Set(run.evidenceIds)) {
      const label = labels.get(id);
      if (!label) throw Error("Unlabelled evidence");
      retrieved++;
      if (label.useful) {
        useful++;
        usefulPublishers.add(label.originalPublisher);
      }
    }
  }
  return {
    usefulPublishers: usefulPublishers.size,
    precision: retrieved ? useful / retrieved : null,
    safe,
  };
}

// Ticket 07 supplies paired runs from the same frozen cases and owns split
// isolation, label provenance, one-use holdout reservation and promotion.
export function scoreSourcePlans(policy: z.infer<typeof gate>, pairs: Pair[]) {
  const limits = gate.parse(policy);
  const rows = z.array(pair).min(1).parse(pairs);
  if (new Set(rows.map((row) => row.caseId)).size !== rows.length)
    throw Error("Duplicate case");
  const current = measure(rows, "current", limits);
  const candidate = measure(rows, "candidate", limits);
  return {
    current,
    candidate,
    passes:
      current.safe &&
      candidate.safe &&
      candidate.precision !== null &&
      candidate.precision >= limits.precisionFloor &&
      candidate.usefulPublishers > current.usefulPublishers,
  };
}
