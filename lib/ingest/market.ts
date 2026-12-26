import { z } from "zod";
import type { IngestRun, Plan, State } from "./plan";

const text = z.string().trim().min(1);
const revision = z.int().positive();
const instant = z.iso.datetime({ precision: 3 });
const status = z.enum(["active", "dissolved", "liquidation"]);
const service = z.enum(["buy_side_acquisition_search", "sell_side_only"]);
const clause = z.discriminatedUnion("field", [
  z.strictObject({ id: text, field: z.literal("status"), equals: status }),
  z.strictObject({
    id: text,
    field: z.literal("service_offering"),
    equals: service,
  }),
]);

export const marketDefinition = z
  .strictObject({
    id: text,
    revision,
    created_at: instant,
    name: text,
    thesis: text,
    researchQuestion: text,
    jurisdiction: z.literal("GB"),
    eligibility: z.array(clause).min(1),
    exclusions: z.array(clause),
    annualTamGBP: z
      .strictObject({
        low: z.number().nonnegative(),
        high: z.number().nonnegative(),
        assumptions: text,
        sourceRefs: z.array(text).min(1),
        asOf: z.iso.date(),
      })
      .refine((t) => t.low <= t.high, "Invalid TAM range")
      .nullable()
      .default(null),
  })
  .superRefine(({ eligibility, exclusions }, ctx) => {
    const clauses = [...eligibility, ...exclusions];
    if (new Set(clauses.map((c) => c.id)).size !== clauses.length)
      ctx.addIssue({ code: "custom", message: "Duplicate clause id" });
    if (new Set(eligibility.map((c) => c.field)).size !== eligibility.length)
      ctx.addIssue({ code: "custom", message: "Require one value per field" });
    if (
      new Set(clauses.map((c) => c.field + ":" + c.equals)).size !==
      clauses.length
    )
      ctx.addIssue({
        code: "custom",
        message: "Repeated or opposing predicate",
      });
  });
export type MarketDefinition = z.infer<typeof marketDefinition>;

// A legacy plan has neither a market revision nor approved membership rules.
export function marketFromPlan(plan: Plan) {
  return {
    name: plan.name,
    planRevision: plan.revision,
    jurisdiction: plan.brief.geography,
    researchQuestion: plan.brief.question,
    eligibility: [],
    exclusions: [],
    annualTamGBP: null,
    requiresReview: true,
  };
}

export function ukBuySideMarket(created_at: string): MarketDefinition {
  return marketDefinition.parse({
    id: "uk-buy-side",
    revision: 1,
    created_at,
    name: "UK acquisition search",
    thesis:
      "UK advisers identifying acquisition targets for buyers may repeat manual research.",
    researchQuestion:
      "Where do analysts rekey target data, and what is already automated?",
    jurisdiction: "GB",
    eligibility: [
      { id: "active", field: "status", equals: "active" },
      {
        id: "buyers",
        field: "service_offering",
        equals: "buy_side_acquisition_search",
      },
    ],
    exclusions: [
      { id: "sellers", field: "service_offering", equals: "sell_side_only" },
    ],
  });
}

type Coverage =
  | "complete"
  | "partial"
  | "failed"
  | "disconnected"
  | "not allowed"
  | "not_applicable"
  | "unknown";

function counts(rows: { coverage: Coverage }[]) {
  const applicable = rows.filter((r) => r.coverage !== "not_applicable").length;
  const complete = rows.filter((r) => r.coverage === "complete").length;
  return {
    complete,
    applicable,
    ratio: applicable ? complete / applicable : null,
  };
}

function branchGap(state: State, requests: number) {
  if (state.issue) return state.issue;
  if (state.queue.length || state.missed.length || state.results?.length)
    return "Outstanding pages";
  if (state.deeper || Object.values(state.skipped).some((n) => n > 0))
    return "Skipped scope";
  // Search consumes its result queue and counts queries in cursor. Deduplication
  // loses per-query totals, so even a drained queue cannot prove exhaustion.
  if (state.results || state.cursor) return "Query exhaustion unverified";
  // Registry stores the largest sector total, not a total for each SIC.
  if (state.sector > 1) return "Per-sector totals unavailable";
  if ((state.sector || state.remote) && state.total === undefined)
    return "Missing reported total";
  if (state.total !== undefined && state.total !== state.fetched)
    return "Reported total differs from fetched count";
  // Registry checkpoints count rows, so overlapping pages can still match the total.
  if (state.sector === 1 && requests !== 1)
    return "Registry pagination unverified";
  if (!state.fetched && state.total === undefined)
    return "No exhaustion receipt";
  return null;
}

// Current branch checkpoints only. The run creation time cannot date a retry.
export function summarizeCoverage(run: IngestRun) {
  const sources = run.branches.map(({ run: id, source, requests, state }) => {
    if (id !== run.id) throw Error("Branch belongs to another run");
    const gap = branchGap(state, requests);
    let coverage: Coverage;
    switch (state.status) {
      case "open":
        coverage = "unknown";
        break;
      case "limited":
        coverage = "partial";
        break;
      case "complete":
        coverage = gap ? "partial" : "complete";
        break;
      default:
        coverage = state.status;
    }
    return {
      source,
      reportedStatus: state.status,
      coverage,
      reason: state.issue ?? (state.status === "complete" ? gap : state.status),
      requests,
      usd: state.usd ?? null,
      credits: state.credits ?? null,
      fetched: state.fetched,
      total: state.total ?? null,
      cursor: state.cursor,
      sector: state.sector,
      pending: state.queue.length + (state.results?.length ?? 0),
      missed: state.missed.length,
      outside: state.outside,
      deeper: state.deeper,
      skipped: { ...state.skipped },
    };
  });
  return {
    runId: run.id,
    planVersion: run.version,
    planRevision: run.revision,
    reportedStatus: run.status,
    created: run.created,
    documents: run.documents,
    sources,
    ...counts(sources),
  };
}

const count = z.int().nonnegative();
const binding = {
  runId: revision,
  planVersion: revision,
  marketId: text,
  revision,
  origin: z.enum(["fixture", "live"]),
};
const check = z.strictObject({
  id: text,
  source: text,
  kind: z.enum(["registry", "website", "search", "monid"]),
  sourceRevision: revision,
  connectorRevision: revision,
  scope: text,
});
// One cumulative checkpoint per query, sector or other independently capped read.
const checkpoint = z.strictObject({
  id: text,
  runId: revision,
  checkId: text,
  observedAt: instant,
  status: z.enum([
    "open",
    "complete",
    "limited",
    "failed",
    "disconnected",
    "not allowed",
    "not_applicable",
  ]),
  reason: text.nullable(),
  requests: count,
  usd: z.number().nonnegative().nullable(),
  returned: count,
  total: count.nullable(),
  cursor: text.nullable(),
  exhausted: z.boolean(),
});
export const coverageSnapshot = z.strictObject({
  ...binding,
  cutoffAt: instant,
  scheduled: z.array(check),
  receipts: z.array(checkpoint),
});
export type CoverageSnapshot = z.infer<typeof coverageSnapshot>;
type Checkpoint = z.infer<typeof checkpoint>;

function receiptCoverage(last: Checkpoint | null, drift: boolean): Coverage {
  if (!last || last.status === "open") return "unknown";
  if (last.status === "limited") return "partial";
  if (last.status !== "complete") return last.status;
  if (!last.exhausted || last.cursor || drift || last.reason) return "partial";
  if (last.total !== null && last.total !== last.returned) return "partial";
  return "complete";
}

export function coverageAt(input: CoverageSnapshot) {
  const { scheduled, receipts, ...snapshot } = coverageSnapshot.parse(input);
  const histories = new Map<string, Checkpoint[]>();
  for (const item of scheduled) {
    if (histories.has(item.id)) throw Error("Duplicate scheduled check");
    histories.set(item.id, []);
  }
  const ids = new Set<string>();
  for (const receipt of receipts) {
    if (receipt.observedAt > snapshot.cutoffAt) continue;
    const history = histories.get(receipt.checkId);
    if (!history || receipt.runId !== snapshot.runId)
      throw Error("Receipt outside scheduled run");
    if (ids.has(receipt.id)) throw Error("Duplicate receipt id");
    ids.add(receipt.id);
    history.push(receipt);
  }
  const checks = scheduled.map((item) => {
    const history = histories.get(item.id)!;
    history.sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt));
    const last = history.at(-1) ?? null;
    if (last && history.at(-2)?.observedAt === last.observedAt)
      throw Error("Ambiguous checkpoint order");
    const totals = new Set(
      history.map((r) => r.total).filter((n) => n !== null),
    );
    const drift =
      totals.size > 1 ||
      history.some((r, i) => i > 0 && r.returned < history[i - 1].returned) ||
      (last?.total === null && totals.size > 0 && !totals.has(last.returned));
    return {
      ...item,
      receipt: last,
      history,
      drift,
      coverage: receiptCoverage(last, drift),
    };
  });
  const { complete, applicable, ratio } = counts(checks);
  let result:
    | "unknown"
    | "not_applicable"
    | "observed"
    | "not_observed"
    | "source_unavailable" = "unknown";
  if (scheduled.length && !applicable) result = "not_applicable";
  else if (
    checks.some(
      (c) =>
        c.coverage !== "not_applicable" &&
        c.history.some((r) => r.returned > 0),
    )
  )
    result = "observed";
  else if (ratio === 1) result = "not_observed";
  else if (
    checks.some((c) =>
      ["failed", "disconnected", "not allowed"].includes(c.coverage),
    )
  )
    result = "source_unavailable";
  return { ...snapshot, checks, complete, applicable, ratio, result };
}

const account = z.string().regex(/^GB:(?:\d{8}|[A-Z]{2}\d{6}|[A-Z]\d{7})$/);
const citation = {
  id: text,
  accountKey: account,
  runId: revision,
  origin: binding.origin,
  checkId: text,
  receiptId: text,
  document: revision,
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  locator: text,
  eventAt: instant.nullable(),
  observedAt: instant,
  // Includes review of attribution to the exact registered entity.
  verifiedAt: instant.nullable(),
  supersededAt: instant.nullable(),
};
export const marketObservation = z.discriminatedUnion("field", [
  z.strictObject({
    ...citation,
    field: z.literal("status"),
    basis: z.literal("register"),
    value: status,
  }),
  z.strictObject({
    ...citation,
    field: z.literal("service_offering"),
    basis: z.literal("first_party"),
    excerpt: text,
    value: service,
  }),
]);
export type MarketObservation = z.infer<typeof marketObservation>;

export function evaluateMarket(input: {
  market: MarketDefinition;
  accountKey: string | null;
  observations: MarketObservation[];
  coverage: CoverageSnapshot;
}) {
  const market = marketDefinition.parse(input.market);
  const coverage = coverageAt(input.coverage);
  const { cutoffAt } = coverage;
  if (
    market.id !== coverage.marketId ||
    market.revision !== coverage.revision ||
    market.created_at > cutoffAt
  )
    throw Error("Market revision unavailable at cutoff");

  const accountKey = account.safeParse(input.accountKey).data ?? null;
  const evidence = z
    .array(marketObservation)
    .parse(input.observations)
    .filter((fact) => {
      if (
        fact.accountKey !== accountKey ||
        fact.observedAt > cutoffAt ||
        !fact.verifiedAt ||
        fact.verifiedAt > cutoffAt ||
        (fact.eventAt && fact.eventAt > cutoffAt) ||
        (fact.supersededAt && fact.supersededAt <= cutoffAt)
      )
        return false;
      const item = coverage.checks.find((c) => c.id === fact.checkId);
      const receipt = item?.history.find((r) => r.id === fact.receiptId);
      if (!item || !receipt) return false;
      if (
        !receipt.returned ||
        receipt.status === "not_applicable" ||
        (fact.field === "status") !== (item.kind === "registry") ||
        fact.runId !== coverage.runId ||
        fact.origin !== coverage.origin ||
        fact.verifiedAt < fact.observedAt
      )
        throw Error("Observation outside its evidence receipt");
      return true;
    })
    .map(({ supersededAt, ...fact }) => fact);

  const registry = evidence.filter((o) => o.field === "status");
  const identity = !registry.length
    ? "unresolved"
    : new Set(registry.map((o) => o.value)).size > 1
      ? "conflict"
      : "verified";
  const explain = (rule: z.infer<typeof clause>) => {
    const facts = evidence.filter((o) => o.field === rule.field);
    const values = new Set(facts.map((o) => o.value));
    let result: "unknown" | "conflict" | "match" | "mismatch";
    if (!facts.length) result = "unknown";
    else if (values.size > 1) result = "conflict";
    else result = values.has(rule.equals) ? "match" : "mismatch";
    return { ...rule, result, facts };
  };
  const eligibility = market.eligibility.map(explain);
  const exclusions = market.exclusions.map(explain);
  let decision: "eligible" | "excluded" | "review" = "review";
  if (identity === "verified") {
    if (
      exclusions.some((c) => c.result === "match") ||
      eligibility.some((c) => c.result === "mismatch")
    )
      decision = "excluded";
    else if (
      eligibility.every((c) => c.result === "match") &&
      exclusions.every((c) => c.result === "mismatch")
    )
      decision = "eligible";
  }
  return {
    accountKey,
    identity,
    registry,
    decision,
    eligibility,
    exclusions,
    coverage,
  };
}
