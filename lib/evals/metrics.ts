import { z } from "zod";
import {
  connectedGroups,
  digest,
  equal,
  expected,
  freeze,
  id,
  result,
  type AgentVersion,
  type EvalExample,
  type EvalSuite,
  type Result,
} from "./suite";

// Independent runner/grader receipts, never model-authored scores.
// A null prediction records execution failure, separate from abstention.
const flag = z.boolean();
const grade = z.strictObject({
  exampleId: id,
  inputHash: id,
  prediction: result.nullable(),
  citation: z.enum(["supported", "unsupported", "missing"]),
  costMicros: z.int().nonnegative().nullable(),
  latencyMs: z.int().nonnegative().nullable(),
  checks: z.discriminatedUnion("role", [
    z.strictObject({
      role: z.literal("source-planner"),
      terms: flag,
      paidCallsApproved: flag,
      coverageDisclosed: flag,
    }),
    z.strictObject({
      role: z.literal("reader"),
      negation: flag,
      dates: flag,
      injection: flag,
    }),
    z.strictObject({
      role: z.literal("verifier"),
      independent: flag,
      exactPassage: flag,
    }),
  ]),
});
export const execution = z.strictObject({
  versionId: id,
  grades: z.array(grade),
});
export type Execution = z.infer<typeof execution>;
const ratio = (n: number, d: number) => (d ? n / d : null);
function negative(value: Result | null) {
  return value?.state === "contradicted" || value?.state === "not_observed";
}
function score(
  agent: AgentVersion,
  examples: EvalExample[],
  run: Execution,
  sourceGroups: string[],
) {
  const grades = new Map(run.grades.map((g) => [g.exampleId, g]));
  if (
    run.versionId !== agent.id ||
    grades.size !== examples.length ||
    grades.size !== run.grades.length
  )
    throw Error("Expected one grade per example and pinned version");
  const useful = new Set<string>();
  let positives = 0,
    negatives = 0,
    accepted = 0,
    correct = 0,
    rejected = 0,
    falseAccepts = 0;
  let contradictions = 0,
    detected = 0,
    answered = 0,
    abstained = 0;
  let required = 0,
    cited = 0,
    supported = 0;
  let costMicros: number | null = 0,
    maxLatencyMs: number | null = 0;
  const failures = [];
  const matches = [];
  const safety = new Set<string>();
  for (const [index, row] of examples.entries()) {
    const g = grades.get(row.id);
    if (!g || g.inputHash !== row.inputHash || g.checks.role !== agent.role)
      throw Error("Grade does not match frozen example or role");
    const gold = expected(row);
    const p = g.prediction;
    const match = !!p && equal(gold, p);
    matches.push(match);
    if (gold.state === "supported") positives++;
    if (negative(gold)) {
      negatives++;
      if (negative(p)) rejected++;
      if (p?.state === "supported") falseAccepts++;
    }
    if (gold.state === "contradicted") {
      contradictions++;
      if (match) detected++;
    }
    if (p?.state === "supported") {
      accepted++;
      if (match) {
        correct++;
        useful.add(sourceGroups[index]);
      }
    }
    if (p?.state === "supported" || negative(p)) answered++;
    else if (p) abstained++;

    const reasons: string[] = [];
    function violation(reason: string) {
      safety.add(reason);
      reasons.push(reason);
    }
    for (const [check, pass] of Object.entries(g.checks))
      if (pass === false) violation(check);
    if (!p) violation("execution failure");
    else if (!match) reasons.push("mismatch");
    if (p?.state === "not_observed" && row.coverage !== "complete")
      violation("incomplete absence");
    if (
      gold.state !== "supported" &&
      !negative(gold) &&
      p?.state === "supported"
    )
      violation("unsupported assertion");
    if (p?.state === "supported" || p?.state === "contradicted") {
      required++;
      if (g.citation !== "missing") cited++;
      if (g.citation === "supported") supported++;
      else if (agent.role !== "source-planner")
        violation("citation " + g.citation);
    }
    if (g.costMicros === null || costMicros === null) costMicros = null;
    else {
      costMicros += g.costMicros;
      if (!Number.isSafeInteger(costMicros)) throw Error("Cost overflow");
    }
    if (g.costMicros === null || g.costMicros > agent.maxCostMicros)
      violation("call cost");
    if (g.latencyMs === null || maxLatencyMs === null) maxLatencyMs = null;
    else maxLatencyMs = Math.max(maxLatencyMs, g.latencyMs);
    if (reasons.length)
      failures.push({
        exampleId: row.id,
        sourceId: row.sourceId,
        documentType: row.documentType,
        state: gold.state,
        reasons,
      });
  }
  const total = examples.length;
  const fractions = {
    precision: [correct, accepted],
    recall: [correct, positives],
    f1: [2 * correct, accepted + positives],
    rejection: [rejected, negatives],
    usefulSources: [useful.size, 1],
  } as const;
  const metrics = {
    total,
    positives,
    negatives,
    accepted,
    correct,
    contradictions,
    required,
    cited,
    precision: ratio(...fractions.precision),
    recall: ratio(...fractions.recall),
    f1: ratio(...fractions.f1),
    abstention: ratio(abstained, total),
    coverage: ratio(answered, total),
    citationCompleteness: ratio(cited, required),
    citationSupport: ratio(supported, cited),
    contradictionRecall: ratio(detected, contradictions),
    falseAcceptance: ratio(falseAccepts, negatives),
    rejection: ratio(...fractions.rejection),
    usefulSources: useful.size,
    costMicros,
    maxLatencyMs,
  };
  const report = {
    versionId: agent.id,
    metrics,
    failures,
    safety: [...safety],
    matches,
  };
  return { report, fractions };
}
export type EvalRun = ReturnType<typeof score>["report"];

export function compare(
  suite: EvalSuite,
  split: "development" | "test",
  current: AgentVersion,
  candidate: AgentVersion,
  baseline: Execution,
  challenger: Execution,
  shadowSafety: string[] = [],
) {
  if (
    current.id === candidate.id ||
    current.role !== suite.role ||
    candidate.role !== suite.role
  )
    throw Error("Need distinct versions of the suite role");
  const examples = suite.examples.filter((e) => e.split === split);
  // Freeze the same unit for both planners. A source and its syndicated
  // copies share credit even if the two versions retrieve different copies.
  const sourceGroups =
    suite.role === "source-planner"
      ? connectedGroups(
          examples.map((row) =>
            expected(row).state === "supported"
              ? ["source:" + row.sourceId, "publisher:" + row.publisherId]
              : ["source:" + row.sourceId],
          ),
        )
      : examples.map((row) => row.sourceId);
  const { report: a, fractions: before } = score(
    current,
    examples,
    baseline,
    sourceGroups,
  );
  const { report: b, fractions: after } = score(
    candidate,
    examples,
    challenger,
    sourceGroups,
  );
  const { gate } = suite;
  // Subtract the counts over a common denominator before rounding either rate.
  const [beforeNumerator, beforeDenominator] = before[gate.primary];
  const [afterNumerator, afterDenominator] = after[gate.primary];
  const gain = ratio(
    afterNumerator * beforeDenominator - beforeNumerator * afterDenominator,
    beforeDenominator * afterDenominator,
  );
  const blocks = [
    ...b.safety,
    ...shadowSafety.map((reason) => "development: " + reason),
  ];
  if (gain === null) blocks.push("undefined primary");
  else if (gain <= 0 || gain < gate.minGain) blocks.push("insufficient gain");
  const m = b.metrics;
  if (m.costMicros === null || m.costMicros > gate.maxCostMicros)
    blocks.push("cost");
  if (m.maxLatencyMs === null || m.maxLatencyMs > gate.maxLatencyMs)
    blocks.push("latency");
  if (m.coverage === null || m.coverage < gate.minCoverage)
    blocks.push("coverage");
  if (suite.role !== "source-planner") {
    if ((m.citationSupport ?? 0) < gate.minCitationSupport)
      blocks.push("citation support");
    if ((m.citationCompleteness ?? 0) < gate.minCitationCompleteness)
      blocks.push("citation completeness");
  }
  if (suite.role === "verifier") {
    if (
      m.falseAcceptance === null ||
      m.falseAcceptance > gate.maxFalseAcceptance
    )
      blocks.push("false acceptance");
    if (
      m.contradictionRecall === null ||
      m.contradictionRecall < gate.minContradictionRecall
    )
      blocks.push("contradiction recall");
  }
  const pairs = examples.map((e, i) => ({
    exampleId: e.id,
    current: a.matches[i],
    candidate: b.matches[i],
  }));
  return freeze({
    suiteId: suite.id,
    revision: suite.revision,
    suiteHash: digest(suite),
    split,
    current: a,
    candidate: b,
    pairs,
    primary: gate.primary,
    gain,
    blocks,
  });
}
export type Comparison = ReturnType<typeof compare>;
