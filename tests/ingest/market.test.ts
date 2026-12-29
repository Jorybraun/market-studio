import { initialPlan } from "./plans";
import { expect, it, vi } from "vitest";
import { collect, open } from "../../lib/ingest/collect";
import { newSource, type IngestRun } from "../../lib/ingest/plan";
import {
  coverageAt,
  evaluateMarket,
  marketDefinition,
  marketFromPlan,
  marketObservation,
  summarizeCoverage,
  ukBuySideMarket,
  type CoverageSnapshot,
  type MarketObservation,
} from "../../lib/ingest/market";

const created = "2026-05-15T00:00:00.000Z";
const eventAt = "2026-06-01T00:00:00.000Z";
const observedAt = "2026-06-30T15:00:00.000Z";
const cutoffAt = "2026-07-01T00:00:00.000Z";
const later = "2026-07-01T00:00:00.001Z";
const market = ukBuySideMarket(created);
const accountKey = "GB:00123456";

const register = {
  id: "sector",
  source: "registry1",
  kind: "registry",
  scope: "SIC 70229",
  sourceRevision: 2,
  connectorRevision: 1,
} as const;
const website = {
  ...register,
  id: "pages",
  source: "website1",
  kind: "website",
  scope: "fixture.example",
} as const;
const search = {
  ...register,
  id: "query",
  source: "search1",
  kind: "search",
  scope: "UK target search",
} as const;
const rows: CoverageSnapshot["receipts"][number] = {
  id: "r1",
  checkId: register.id,
  runId: 7,
  observedAt,
  status: "complete",
  exhausted: true,
  reason: null,
  requests: 1,
  usd: null,
  returned: 1,
  total: 1,
  cursor: null,
};
const pages = { ...rows, id: "r2", checkId: website.id };
const failed = {
  ...rows,
  id: "r3",
  checkId: search.id,
  status: "failed",
  exhausted: false,
  returned: 0,
  total: null,
  reason: "timeout",
} as const;
const coverage: CoverageSnapshot = {
  marketId: market.id,
  revision: 1,
  runId: 7,
  planVersion: 3,
  origin: "fixture",
  cutoffAt,
  scheduled: [register, website, search],
  receipts: [rows, pages, failed],
};
const active: MarketObservation = {
  id: "status",
  accountKey,
  field: "status",
  value: "active",
  basis: "register",
  runId: 7,
  origin: "fixture",
  checkId: register.id,
  receiptId: rows.id,
  document: 1,
  hash: "a".repeat(64),
  locator: "row 1",
  eventAt: null,
  observedAt,
  verifiedAt: cutoffAt,
  supersededAt: null,
};
const buyer: MarketObservation = {
  ...active,
  id: "buyers",
  field: "service_offering",
  basis: "first_party",
  value: "buy_side_acquisition_search",
  excerpt: "We identify targets for buyers.",
  document: 2,
  hash: "b".repeat(64),
  locator: "paragraph 3",
  eventAt,
  checkId: website.id,
  receiptId: pages.id,
};
const seller = {
  ...buyer,
  id: "sellers",
  value: "sell_side_only",
  excerpt: "We only represent sellers.",
  locator: "paragraph 4",
} as const;
const example = { market, coverage, accountKey, observations: [active, buyer] };

it("defines a market independently of sources and keeps legacy plans unbound", () => {
  expect(marketDefinition.parse(JSON.parse(JSON.stringify(market)))).toEqual(
    market,
  );
  expect(market.annualTamGBP).toBeNull();
  const plan = initialPlan();
  plan.brief.geography = "any";
  const draft = marketFromPlan(plan);
  expect(draft).toMatchObject({
    jurisdiction: "any",
    researchQuestion: plan.brief.question,
    eligibility: [],
    exclusions: [],
    requiresReview: true,
    annualTamGBP: null,
  });
  plan.brief.clues = ["sell_side_only"];
  plan.brief.against = ["buy_side_acquisition_search"];
  expect(marketFromPlan(plan)).toEqual(draft);
  expect(marketDefinition.safeParse(draft).success).toBe(false);
});

it("rejects ambiguous rules, unsourced TAM, SIC and clue predicates", () => {
  const estimate = {
    low: 1,
    high: 2,
    asOf: "2026-05-01",
    assumptions: "Fixture range",
    sourceRefs: ["ref"],
  };
  expect(
    marketDefinition.parse({ ...market, annualTamGBP: estimate }).annualTamGBP,
  ).toEqual(estimate);
  for (const changes of [
    { eligibility: [] },
    { thesis: " " },
    { revision: 0 },
    { sources: [] },
    { exclusions: [{ ...market.exclusions[0], id: "buyers" }] },
    { exclusions: [{ ...market.eligibility[1], id: "opposite" }] },
    { eligibility: [{ id: "sic", field: "sic", equals: "70229" }] },
    { eligibility: [{ id: "clue", field: "clue", equals: "Excel" }] },
    { annualTamGBP: { ...estimate, low: 3 } },
    { annualTamGBP: { ...estimate, sourceRefs: [] } },
  ])
    expect(marketDefinition.safeParse({ ...market, ...changes }).success).toBe(
      false,
    );
});

it("market_exclusion_wins with citations on both sides", () => {
  const result = evaluateMarket({
    ...example,
    market: {
      ...market,
      eligibility: [market.eligibility[1]],
      exclusions: [{ id: "closed", field: "status", equals: "dissolved" }],
    },
    observations: [{ ...active, value: "dissolved" }, buyer],
  });
  expect(result.decision).toBe("excluded");
  expect(result.eligibility[0]).toMatchObject({
    result: "match",
    facts: [{ document: 2, eventAt }],
  });
  expect(result.exclusions[0]).toMatchObject({
    result: "match",
    facts: [{ document: 1, eventAt: null }],
  });
});

it("sell_side_only_excluded and conflicting reviewed services require review until corrected", () => {
  expect(
    evaluateMarket({ ...example, observations: [active, seller] }).decision,
  ).toBe("excluded");
  const conflicting = {
    ...example,
    observations: [active, buyer, { ...seller, supersededAt: later }],
  };
  const before = evaluateMarket(conflicting);
  expect(before.decision).toBe("review");
  expect(before.eligibility[1].result).toBe("conflict");
  expect(before.eligibility[1].facts).toHaveLength(2);
  expect(
    evaluateMarket({
      ...conflicting,
      coverage: { ...coverage, cutoffAt: later },
    }).decision,
  ).toBe("eligible");
  expect(evaluateMarket(conflicting)).toEqual(before);
});

it("cohort_excludes_late_observations and preserves evidence across unrelated source failures", () => {
  const input = {
    ...example,
    observations: [active, { ...buyer, verifiedAt: later }],
  };
  const before = evaluateMarket(input);
  expect(before.decision).toBe("review");
  expect(before.eligibility[1]).toMatchObject({ result: "unknown", facts: [] });
  const after = evaluateMarket({
    ...input,
    coverage: { ...coverage, cutoffAt: later },
  });
  expect(after.decision).toBe("eligible");
  expect(after.coverage.checks[2]).toMatchObject({
    coverage: "failed",
    receipt: failed,
  });
  expect(after.coverage.ratio).toBe(2 / 3);
  expect(evaluateMarket(input)).toEqual(before);
});

it("registry_retry_preserves_cutoff", () => {
  const disconnected = {
    ...rows,
    id: "unavailable",
    status: "disconnected",
    requests: 0,
    total: null,
    returned: 0,
    exhausted: false,
    reason: "Disconnected",
  } as const;
  const initial = {
    ...example,
    coverage: { ...coverage, receipts: [disconnected, pages, failed] },
    observations: [buyer],
  };
  const before = evaluateMarket(initial);
  expect(before).toMatchObject({ identity: "unresolved", decision: "review" });
  expect(before.coverage.checks[0].coverage).toBe("disconnected");
  const retried = {
    ...initial,
    observations: [buyer, { ...active, observedAt: later, verifiedAt: later }],
    coverage: {
      ...coverage,
      receipts: [...initial.coverage.receipts, { ...rows, observedAt: later }],
    },
  };
  expect(evaluateMarket(retried)).toEqual(before);
  expect(
    evaluateMarket({
      ...retried,
      coverage: { ...retried.coverage, cutoffAt: later },
    }).decision,
  ).toBe("eligible");
});

it("market_cutoff excludes a June event first observed on July 2", () => {
  const july2 = "2026-07-02T00:00:00.000Z";
  const input = {
    ...example,
    observations: [active, { ...buyer, observedAt: july2, verifiedAt: july2 }],
    coverage: {
      ...coverage,
      receipts: [rows, failed, { ...pages, observedAt: july2 }],
    },
  };
  const before = evaluateMarket(input);
  expect(before.decision).toBe("review");
  expect(before.coverage.checks[1].coverage).toBe("unknown");
  expect(
    evaluateMarket({
      ...input,
      coverage: { ...input.coverage, cutoffAt: july2 },
    }).decision,
  ).toBe("eligible");
  expect(evaluateMarket(input)).toEqual(before);
});

it("requires exact registration, attributable verification and matching revisions", () => {
  for (const observations of [
    [buyer],
    [active],
    [active, { ...buyer, eventAt: later }],
    [active, { ...buyer, verifiedAt: null }],
    [active, { ...buyer, accountKey: "GB:SC123456" }],
  ])
    expect(evaluateMarket({ ...example, observations }).decision).toBe(
      "review",
    );
  expect(evaluateMarket({ ...example, accountKey: "GB:123456" }).identity).toBe(
    "unresolved",
  );
  expect(marketObservation.safeParse({ ...buyer, basis: "clue" }).success).toBe(
    false,
  );
  expect(() =>
    evaluateMarket({ ...example, coverage: { ...coverage, revision: 2 } }),
  ).toThrow(/revision/);
  expect(() =>
    evaluateMarket({ ...example, coverage: { ...coverage, origin: "live" } }),
  ).toThrow(/receipt/);
});

it("cohort_reports_uncovered_sources until both scheduled checks exhaust", () => {
  const empty = { ...rows, total: 0, returned: 0 };
  const input = {
    ...coverage,
    scheduled: [register, website],
    receipts: [
      { ...empty, id: "later", checkId: website.id, observedAt: later },
      empty,
    ],
  };
  const before = coverageAt(input);
  expect(before).toMatchObject({
    complete: 1,
    applicable: 2,
    ratio: 0.5,
    result: "unknown",
  });
  expect(before.checks[1].receipt).toBeNull();
  expect(coverageAt({ ...input, cutoffAt: later })).toMatchObject({
    ratio: 1,
    result: "not_observed",
  });
  expect(coverageAt(input)).toEqual(before);
});

it("coverage_truth distinguishes caps, pending pages, unavailable and inapplicable scopes", () => {
  const measure = (changes: Partial<typeof rows>) =>
    coverageAt({
      ...coverage,
      scheduled: [register],
      receipts: [{ ...rows, returned: 0, total: null, ...changes }],
    });
  expect(measure({ returned: 5, exhausted: false })).toMatchObject({
    result: "observed",
    complete: 0,
  });
  expect(measure({ cursor: "100" }).result).toBe("unknown");
  expect(measure({ status: "limited" }).result).toBe("unknown");
  expect(measure({ status: "disconnected" }).result).toBe("source_unavailable");
  expect(measure({ status: "not_applicable" })).toMatchObject({
    ratio: null,
    result: "not_applicable",
  });
  expect(
    coverageAt({ ...coverage, scheduled: [], receipts: [] }),
  ).toMatchObject({ ratio: null, result: "unknown" });
});

it("coverage_drift keeps shifting totals partial even after apparent exhaustion", () => {
  const check = coverageAt({
    ...coverage,
    scheduled: [register],
    receipts: [
      { ...rows, id: "last", observedAt: cutoffAt, returned: 100, total: 100 },
      { ...rows, returned: 100, total: 101, cursor: "100", exhausted: false },
    ],
  }).checks[0];
  expect(check).toMatchObject({
    drift: true,
    coverage: "partial",
    receipt: { id: "last" },
  });
  expect(() =>
    coverageAt({ ...coverage, receipts: [{ ...rows, runId: 8 }] }),
  ).toThrow(/run/);
});

it("keeps registry coverage partial when a new match shifts the next page", async ({
  onTestFinished,
}) => {
  const first = { company_number: "00000001" };
  const second = { company_number: "00000002" };
  // A new match before the first row pushes it onto the next page at offset 1.
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ hits: 2, items: [first] }))
      .mockResolvedValueOnce(
        Response.json({ hits: 3, items: [first, second] }),
      ),
  );
  vi.stubEnv("COMPANIES_HOUSE_KEY", "fictional");
  onTestFinished(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  const source = newSource("registry", []);
  const context = {
    plan: { ...initialPlan(), sources: [source] },
    signal: new AbortController().signal,
    reserve: vi.fn(),
    checkpoint: vi.fn(),
  };
  const page1 = await collect(source, open(source), context);
  const page2 = await collect(source, page1.state, context);
  expect(page1.state).toMatchObject({ cursor: 1, total: 2 });
  expect(page2.state).toMatchObject({
    status: "complete",
    sector: 1,
    cursor: 0,
    fetched: 3,
    total: 3,
  });
  const summary = summarizeCoverage({
    id: 7,
    version: 3,
    revision: 1,
    status: "complete",
    created,
    name: "fixture",
    documents: 3,
    epoch: 1,
    branches: [
      {
        run: 7,
        source: source.id,
        requests: context.reserve.mock.calls.length,
        state: page2.state,
      },
    ],
  });
  expect(summary).toMatchObject({
    complete: 0,
    ratio: 0,
    sources: [{ requests: 2, reportedStatus: "complete", coverage: "partial" }],
  });
});

it("summarizes existing branch states without treating documents as TAM or drained searches as exhaustive", () => {
  const run: IngestRun = {
    id: 7,
    version: 3,
    revision: 1,
    status: "partial",
    created,
    name: "fixture",
    documents: 10,
    epoch: 2,
    branches: (["registry", "search", "website", "monid"] as const).map(
      (kind) => ({
        run: 7,
        source: kind,
        requests: 1,
        state: open(newSource(kind, [])),
      }),
    ),
  };
  const [registry, web, site, tool] = run.branches;
  Object.assign(registry.state, {
    status: "complete",
    sector: 1,
    total: 5,
    fetched: 5,
  });
  Object.assign(web.state, {
    status: "complete",
    results: [],
    sector: 1,
    cursor: 1,
    fetched: 5,
  });
  Object.assign(site.state, {
    status: "complete",
    missed: [{ url: "https://fixture.example/", depth: 0 }],
  });
  tool.state.status = "not allowed";
  const summary = summarizeCoverage(run);
  expect(summary.sources.map((s) => s.coverage)).toEqual([
    "complete",
    "partial",
    "partial",
    "not allowed",
  ]);
  expect(summary.sources[3].usd).toBeNull();
  expect(summary).toMatchObject({ documents: 10, applicable: 4, complete: 1 });
  expect(summary).not.toHaveProperty("annualTamGBP");
  expect(summarizeCoverage(run)).toEqual(summary);
});
