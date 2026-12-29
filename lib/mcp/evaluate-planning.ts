import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { runDataMode } from "../../app/components/graph-studio/model";
import {
  dimensions,
  lens,
  studyState,
  type StudyState,
} from "../workflow/enrichment-study";
import { digest } from "../workflow/json";
import type { Outcome, WorkflowStorage } from "../workflow/storage";
import {
  digest as cohortDigest,
  portTypes,
} from "../workflow-operations/values";

const id = z.string().trim().min(1).max(100);
const unique = (values: string[]) => new Set(values).size === values.length;
const choices = z
  .array(lens)
  .max(dimensions.length)
  .refine(unique, "Duplicate dimension");
const stop = studyState.shape.stop.unwrap();
const label = z
  .strictObject({
    run: id,
    first: choices.describe(
      "Acceptable first reviewed dimensions. Empty requires no proposal.",
    ),
    stops: z
      .array(stop)
      .min(1)
      .max(stop.options.length)
      .refine(unique, "Duplicate stop"),
    priority: choices.describe(
      "Acceptable first shortlisted dimensions. Empty requires no shortlist.",
    ),
  })
  .refine(
    (l) => l.first.length > 0 || !l.priority.length,
    "Cannot shortlist without a proposal",
  );

export const evaluatePlanningInput = z.strictObject({
  labeler: id.describe(
    "Independent reviewer's reference for these predeclared development labels",
  ),
  cases: z.array(label).min(1).max(20),
  pairs: z
    .array(z.strictObject({ before: id, after: id }))
    .max(20)
    .default([]),
});

type Storage = Pick<WorkflowStorage, "run" | "outcomes" | "effects">;
const accepts = (
  allowed: z.infer<typeof lens>[],
  value: z.infer<typeof lens> | null,
) => (value === null ? !allowed.length : allowed.includes(value));

// Compare the coverage the planner could inspect. A new cohort digest alone
// can reflect a changed timestamp or receipt without a change in evidence.
function snapshot(study: StudyState, outcomes: Outcome[]) {
  const { cohort, companies, held, coverage, history, stop, ...brief } = study;
  const empty = cohort !== null && !companies;
  const initial = {
    ...study,
    history: [],
    stop: empty ? "empty cohort" : null,
  };
  if (
    !stop ||
    history.length > study.rounds ||
    (stop === "finished") !== (history.length === study.rounds) ||
    (stop === "empty cohort") !== empty ||
    (empty && history.length) ||
    !outcomes.some(
      (o) => o.port === "study" && isDeepStrictEqual(o.value, initial),
    ) ||
    !outcomes.some(
      (o) => o.port === "complete" && isDeepStrictEqual(o.value, study),
    )
  )
    throw Error("Incomplete or inconsistent recorded study");
  if (!cohort) {
    if (coverage.length || companies || held)
      throw Error("Unexpected standalone coverage");
    return null;
  }
  const matches = outcomes.flatMap(({ value }) => {
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      value.id !== cohort
    )
      return [];
    const parsed = portTypes.cohort.safeParse(value);
    if (!parsed.success) return [];
    const { id, ...body } = value;
    if (cohortDigest(body) !== id) throw Error("Invalid frozen cohort digest");
    return [parsed.data];
  });
  const sample = matches[0];
  if (
    !sample ||
    matches.some((m) => !isDeepStrictEqual(m, sample)) ||
    sample.members.length !== companies ||
    sample.held.length !== held ||
    sample.market.name !== brief.market ||
    sample.market.question !== brief.question
  )
    throw Error("Missing or inconsistent frozen cohort");
  const members = sample.members.sort((a, b) =>
    a.accountId.localeCompare(b.accountId),
  );
  const accounts = members.map((c) => c.accountId);
  if (accounts.some((a) => !a.trim()) || !unique(accounts))
    throw Error("Invalid cohort account IDs");
  const cells = dimensions.map((kind) => {
    const counts = { kind, supported: 0, contrary: 0, both: 0, unresolved: 0 };
    const states = members.map((company) => {
      const statuses = new Set(
        company.claims.filter((c) => c.kind === kind).map((c) => c.status),
      );
      const state = statuses.has("supported")
        ? statuses.has("contradicted")
          ? "both"
          : "supported"
        : statuses.has("contradicted")
          ? "contrary"
          : "unresolved";
      counts[state]++;
      return state;
    });
    if (
      !isDeepStrictEqual(
        counts,
        coverage.find((row) => row.kind === kind),
      )
    )
      throw Error("Study coverage disagrees with the frozen cohort");
    return states;
  });
  return {
    population: digest([
      brief,
      sample.market,
      sample.rules,
      accounts,
      sample.held.map((h) => h.accountId).sort(),
    ]),
    cells,
  };
}

async function score(storage: Storage, expected: z.infer<typeof label>) {
  const run = await storage.run(expected.run);
  if (!run || run.id !== expected.run || run.status !== "complete")
    throw Error("Expected a known, complete study run");
  const mode = runDataMode(run.manifest?.dependencies?.data);
  if (mode === "unknown") throw Error("Missing run provenance");
  const result = studyState.safeParse(run.outputs?.experiments);
  if (!result.success || !result.data.stop)
    throw Error("Missing complete experiments output");
  const { history, cohort, companies, held, stop } = result.data;
  const sample = snapshot(result.data, await storage.outcomes(run.id));
  const effects = (await storage.effects(run.id)).filter(
    (e) => e.grant === "model.call" && e.key.startsWith("study:"),
  );
  const observed = {
    first: history[0]?.proposal.kind ?? null,
    priority:
      history.find((h) => h.review.verdict === "shortlist")?.proposal.kind ??
      null,
    stop,
  };
  const checks = {
    first: accepts(expected.first, observed.first),
    priority: accepts(expected.priority, observed.priority),
    stop: stop !== "invalid reply" && expected.stops.includes(stop),
  };
  return {
    mode,
    sample,
    pins: digest([run.graph, run.revision, run.manifest, run.grants]),
    row: {
      run: run.id,
      graph: run.graph,
      revision: run.revision,
      asOf: run.asOf,
      cohort,
      companies,
      held,
      expected,
      observed,
      checks,
      pass: Object.values(checks).every(Boolean),
      calls: effects.length,
      reportedCostMicros: effects.reduce(
        (sum, e) => sum + (e.costMicros ?? 0),
        0,
      ),
      unknownCostCalls: effects.filter((e) => e.costMicros === null).length,
    },
  };
}

const rate = (numerator: number, denominator: number) => ({
  numerator,
  denominator,
  value: denominator ? numerator / denominator : null,
});

export async function evaluatePlanning(storage: Storage, input: unknown) {
  const args = evaluatePlanningInput.parse(input);
  if (!unique(args.cases.map((c) => c.run))) throw Error("Duplicate case run");
  if (!unique(args.pairs.map((p) => digest([p.before, p.after].sort()))))
    throw Error("Duplicate pair");
  const index = new Map<string, Awaited<ReturnType<typeof score>>>();
  for (const label of args.cases)
    index.set(label.run, await score(storage, label));
  const records = [...index.values()];
  const dataMode = records[0].mode;
  if (records.some((r) => r.mode !== dataMode))
    throw Error("Mixed run provenance");
  const pairs = args.pairs.map(({ before, after }) => {
    const a = index.get(before),
      b = index.get(after);
    if (!a || !b || a === b)
      throw Error("Each pair needs two distinct labelled runs");
    if (a.pins !== b.pins)
      throw Error(
        "Pair needs identical graph revision, dependencies and grants",
      );
    if (!a.sample || !b.sample || a.sample.population !== b.sample.population)
      throw Error("Pair needs the same brief and frozen company identities");
    const changed = a.sample.cells.flatMap((states, i) =>
      states.flatMap((state, j) =>
        state === b.sample!.cells[i][j] ? [] : [dimensions[i]],
      ),
    );
    if (changed.length !== 1)
      throw Error("Change exactly one company and evidence dimension per pair");
    const actionChanged =
      a.row.observed.first !== b.row.observed.first ||
      a.row.observed.priority !== b.row.observed.priority;
    // Switching between two still-acceptable options does not demonstrate adaptation.
    const changeRequired =
      !accepts(b.row.expected.first, a.row.observed.first) ||
      !accepts(b.row.expected.priority, a.row.observed.priority);
    return {
      before,
      after,
      dimension: changed[0],
      actionChanged,
      changeRequired,
      pass: changeRequired && actionChanged && a.row.pass && b.row.pass,
    };
  });
  const cases = records.map((r) => r.row);
  const count = (test: (row: (typeof cases)[number]) => boolean) =>
    cases.filter(test).length;
  return {
    dataMode,
    labeler: args.labeler,
    suiteId: digest(args),
    cases,
    pairs,
    accuracy: rate(
      count((c) => c.pass),
      cases.length,
    ),
    firstAccuracy: rate(
      count((c) => c.checks.first),
      cases.length,
    ),
    priorityAccuracy: rate(
      count((c) => c.checks.priority),
      cases.length,
    ),
    stopAccuracy: rate(
      count((c) => c.checks.stop),
      cases.length,
    ),
    adaptation: rate(pairs.filter((p) => p.pass).length, pairs.length),
    proposalCoverage: rate(
      count((c) => c.observed.first !== null),
      cases.length,
    ),
    abstention: rate(
      count((c) => c.observed.stop === "abstained"),
      cases.length,
    ),
    falseStops: count((c) => c.expected.first.length > 0 && !c.observed.first),
    failedAbstentions: count(
      (c) => !c.expected.first.length && !!c.observed.first,
    ),
    calls: cases.reduce((sum, c) => sum + c.calls, 0),
    reportedCostMicros: cases.reduce((sum, c) => sum + c.reportedCostMicros, 0),
    unknownCostCalls: cases.reduce((sum, c) => sum + c.unknownCostCalls, 0),
    limits:
      "Development comparison of recorded planning decisions. Check label independence, evidence cutoffs, citations and replay separately. Costs cover reported study calls only. These results cannot establish live performance, business impact or promotion approval.",
  };
}
