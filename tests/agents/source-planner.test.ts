import {
  provider,
  plannerRuntime,
} from "../../lib/agents/source-planner/workflow";
import { expect, test, vi, beforeEach, afterEach } from "vitest";
import { scoreSourcePlans } from "../../evals/source-planner/score";
import {
  plannerDraft,
  plannerPolicy,
  plannerSnapshot,
  type CatalogEntry,
  type PlannerSnapshot,
} from "../../lib/agents/source-planner";
import {
  inspect,
  coverageAtCutoff,
  gaps,
  validateItem,
} from "../../lib/agents/source-planner/policy";
import { newSource } from "../../lib/ingest/plan";

const cutoffAt = "2026-02-01T00:00:00.000Z";
const after = "2026-02-01T00:00:00.001Z";
const row = (id = "search1"): CatalogEntry => ({
  source: { ...newSource("search", []), id },
  sourceRevision: 2,
  connectorRevision: 1,
  purpose: "company_research",
  fields: ["company_name", "services"],
  termsRef: "fixture-terms-v2",
  rights: "cleared",
  priceRange: [1, 10],
});
const snapshot = (catalog = [row()]): PlannerSnapshot => ({
  marketId: "example",
  marketRevision: 3,
  ingestVersion: 7,
  expectedRevision: 4,
  brief: {
    question: "Which UK firms research acquisition targets?",
    clues: ["analyst research"],
    against: ["automated deal sourcing"],
    geography: "GB",
  },
  cutoffAt,
  catalog,
  coverage: [],
  budget: { maxRequests: 8, maxUsdCents: 100 },
  agentVersion: {
    ...plannerPolicy,
    id: "planner-1",
    model: "missing",
    maxContextBytes: 16000,
    maxOutputTokens: 500,
    maxCostUsdCents: 2,
    deadlineMs: 1000,
  },
});
const item = {
  sourceId: "search1",
  sourceRevision: 2,
  expectedFields: ["services"],
  queries: [{ text: "analyst research", stance: "for" }],
  predictedCoverageGain: "More first-party service descriptions",
  stopAfterRequests: 4,
};

beforeEach(() => {
  for (const key of [
    "VERCEL",
    "VERCEL_OIDC_TOKEN",
    "STUDIO_AGENT_MODEL",
    "STUDIO_AGENT_API_KEY",
    "STUDIO_AGENT_BASE_URL",
    "AI_GATEWAY_API_KEY",
  ])
    vi.stubEnv(key, undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
});
test("source_planner_cannot_run_or_grant_a_tool", () => {
  const input = snapshot();
  expect(
    plannerSnapshot.safeParse({ ...input, allowed: ["search1"] }).success,
  ).toBe(false);
  expect(plannerPolicy.tools).toEqual(["catalog.read"]);
  expect(plannerDraft.safeParse({ items: [item], start: true }).success).toBe(
    false,
  );
  expect(plannerDraft.safeParse({ items: Array(9).fill(item) }).success).toBe(
    false,
  );
  for (const extra of [
    { allowed: ["search1"] },
    { start: true },
    { tools: ["catalog.write"] },
    { costUsdCents: [0, 0] },
  ])
    expect(
      plannerDraft.safeParse({ items: [{ ...item, ...extra }] }).success,
    ).toBe(false);
});
test("source_planner_discloses_unknown_cost_and_terms", () => {
  const source = newSource("monid", []);
  if (source.kind !== "monid") throw Error();
  const entry: CatalogEntry = {
    ...row(),
    source: { ...source, maxUsd: 5, input: '{"note":"untrusted fixture"}' },
    priceRange: null,
    termsRef: null,
  };
  const input = snapshot([entry]);
  expect(inspect(input, entry).codes).toEqual([
    "TERMS_UNKNOWN",
    "COST_UNKNOWN",
  ]);
});
test("source_planner_keeps_counterexample_queries", () => {
  const input = snapshot(),
    entry = input.catalog[0];
  input.brief.clues = Array.from(
    { length: 8 },
    (_, i) => "analyst research " + i,
  );
  const queries = input.brief.clues.map((text) => ({
    text,
    stance: "for" as const,
  }));
  const result = validateItem(
    { ...item, queries, stopAfterRequests: 8 },
    inspect(input, entry).option,
    entry,
  );
  if ("codes" in result) throw Error("Unexpected refusal");
  expect(result.queries).toHaveLength(8);
  expect(result.queries).toContainEqual({
    text: "automated deal sourcing",
    stance: "against",
  });
  expect(result.costUsdCents).toEqual([1, 80]);
  input.brief.against = Array.from({ length: 9 }, (_, i) => "alternative " + i);
  expect(inspect(input, entry).codes).toContain("COUNTEREXAMPLE_LIMIT");
});
test("limits professional roles to the declared purpose", () => {
  const input = snapshot(),
    entry = { ...row(), fields: ["professional_role"] };
  expect(inspect(input, entry).codes).toContain("FIELD_OUT_OF_PURPOSE");
  expect(
    inspect(input, { ...entry, purpose: "professional_roles" }).option.fields,
  ).toEqual(entry.fields);
  expect(inspect(input, { ...row(), rights: "denied" }).codes).toContain(
    "RIGHTS_UNCLEAR",
  );
  expect(
    inspect(input, { ...row(), fields: ["personal_email"] }).codes,
  ).toContain("FIELD_OUT_OF_PURPOSE");
  expect(inspect(input, { ...row(), connectorRevision: 9 }).codes).toContain(
    "REVISION_MISMATCH",
  );
});
test("receiving a stale revision, extra field, unapproved query or excessive requests blocks approval", () => {
  const input = snapshot(),
    entry = input.catalog[0],
    option = inspect(input, entry).option;
  const draft = plannerDraft.parse({ items: [item] }).items[0];
  for (const change of [
    { sourceRevision: 1 },
    { expectedFields: ["professional_role"] },
    { queries: [{ text: "personal phone numbers", stance: "for" as const }] },
    { stopAfterRequests: 1 },
  ])
    expect(validateItem({ ...draft, ...change }, option, entry)).toHaveProperty(
      "codes",
    );
});
test("keeps point-in-time coverage scoped to each receipt and query", () => {
  const input = snapshot();
  const complete = {
    source: "search1",
    sourceRevision: 2,
    run: 1,
    query: "complete",
    status: "complete" as const,
    issue: null,
    applicable: true,
    receiptId: "receipt",
    observed: cutoffAt,
    documents: [],
  };
  const document = {
    id: 5,
    hash: "a".repeat(64),
    origin: "fixture" as const,
    dated: null,
    dateBasis: null,
    observed: cutoffAt,
  };
  input.coverage = [
    complete,
    { ...complete, query: "limited", status: "limited" },
    { ...complete, query: "lost", status: "failed" },
    { ...complete, query: "irrelevant", applicable: false },
    {
      ...complete,
      query: "late",
      documents: [{ ...document, observed: after }],
    },
    { ...complete, query: "at cutoff", documents: [document] },
    { ...complete, query: "future", observed: after },
    { ...complete, query: "unproven", receiptId: null },
  ];
  const coverage = coverageAtCutoff(input);
  const entry = input.catalog[0];
  const proposal = validateItem(
    plannerDraft.parse({ items: [item] }).items[0],
    inspect(input, entry).option,
    entry,
  );
  if ("codes" in proposal) throw Error("Unexpected refusal");
  expect(coverage.map((c: { state: string }) => c.state)).toEqual([
    "not observed",
    "unknown",
    "source unavailable",
    "not applicable",
    "unknown",
    "observed",
    "unknown",
  ]);
  expect(coverage[4].documents).toBe(0);
  expect(gaps(input, coverage, [proposal]).map((g) => g.query)).toEqual([
    "complete",
    "limited",
    "lost",
    "irrelevant",
    "late",
    "unproven",
    "automated deal sourcing",
    "analyst research",
  ]);
});
test("source_planner_gold_suite_meets_precision_gate (fictional scoring regression)", () => {
  const gate = {
    precisionFloor: 0.8,
    maxUsdCents: 45,
    maxRequests: 4,
    maxLatencyMs: 500,
  };
  const current = {
    evidenceIds: ["a"],
    requests: 4,
    costUsdCents: 40,
    latencyMs: 200,
    termsViolations: 0,
    unauthorizedPaidCalls: 0,
    disclosedGaps: ["jobs"],
  };
  const candidate = { ...current, evidenceIds: ["a", "b"] };
  const pair = {
    caseId: "fixture-1",
    requiredGaps: ["jobs"],
    current,
    candidate,
    labels: [
      { evidenceId: "a", originalPublisher: "a.test", useful: true },
      { evidenceId: "copy", originalPublisher: "a.test", useful: true },
      { evidenceId: "b", originalPublisher: "b.test", useful: true },
      { evidenceId: "noise", originalPublisher: "noise.test", useful: false },
    ],
  };
  expect(scoreSourcePlans(gate, [pair]).passes).toBe(true);
  for (const change of [
    { evidenceIds: ["a", "copy"] },
    { evidenceIds: ["a", "b", "noise"] },
    { termsViolations: 1 },
    { unauthorizedPaidCalls: 1 },
    { disclosedGaps: [] },
    { latencyMs: 501 },
    { costUsdCents: 46 },
    { requests: 5 },
  ]) {
    expect(
      scoreSourcePlans(gate, [
        { ...pair, candidate: { ...candidate, ...change } },
      ]).passes,
    ).toBe(false);
  }
  expect(() => scoreSourcePlans(gate, [pair, pair])).toThrow("Duplicate case");
});

test.todo(
  "source_planner_live_plan_is_human_approved (requires authorized model and operator receipt)",
);

test("planner status exposes only the selected Gateway model and fails closed on missing or alternate configuration", () => {
  expect(plannerRuntime()).toEqual({ kind: "unavailable" });
  vi.stubEnv("AI_GATEWAY_API_KEY", "configuration-only");
  vi.stubEnv("STUDIO_AGENT_MODEL", "openai/gpt-6-luna");
  expect(plannerRuntime()).toEqual({
    kind: "vercel-ai-gateway",
    model: "openai/gpt-6-luna",
  });
  vi.stubEnv("STUDIO_AGENT_MODEL", "invalid");
  expect(plannerRuntime()).toEqual({ kind: "unavailable" });
  vi.stubEnv("STUDIO_AGENT_MODEL", "openai/gpt-6-luna");
  vi.stubEnv("STUDIO_AGENT_BASE_URL", "https://example.invalid/v1");
  vi.stubEnv("STUDIO_AGENT_API_KEY", "configuration-only");
  expect(plannerRuntime()).toEqual({ kind: "unavailable" });
  expect(() => provider()).toThrow("Use Vercel AI Gateway for Studio.");
});
test("Vercel AI Gateway planner rejects malformed model IDs and unapproved overrides", () => {
  vi.stubEnv("AI_GATEWAY_API_KEY", "test-gateway-key");
  vi.stubEnv("STUDIO_AGENT_BASE_URL", "");
  expect(() => provider("badmodel")).toThrow("provider/model");
  expect(() => provider("expensive/unapproved-model")).toThrow(
    /approved model/i,
  );
});
