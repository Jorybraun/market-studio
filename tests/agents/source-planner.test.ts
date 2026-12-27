import {
  buildWorkflow,
  converse,
  planIndustry,
  plannerRuntime,
  suggestIndustries,
  validateWorkflow,
} from "../../lib/agents/source-planner/workflow";
import { expect, test, vi } from "vitest";
import { scoreSourcePlans } from "../../evals/source-planner/score";
import {
  bindReviewedPlan,
  plannerPolicy,
  proposeSources,
  replayProposal,
  type CatalogEntry,
  type PlannerModel,
  type PlannerSnapshot,
} from "../../lib/agents/source-planner";
import { marketPreset } from "../../lib/agents/source-planner/markets";
import { newSource, requestLimit } from "../../lib/ingest/plan";
import { mentions } from "../../lib/ingest/extract";
import { assessVacancy } from "../../lib/ingest/employers";
import { publishedJobs } from "../../lib/ingest/vacancies";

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
    model: "local-test",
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
const answer = (draft: unknown) => ({
  model: "local-test",
  receiptId: "fixture-1",
  costUsdCents: 1,
  json: JSON.stringify(draft),
});
const provider = (...items: unknown[]) =>
  vi.fn<PlannerModel>(async () => answer({ items }));

test("source_planner_cannot_run_or_grant_a_tool", async () => {
  const input = snapshot();
  for (const payload of [
    { allowed: ["search1"] },
    { start: true },
    { tools: ["catalog.write"] },
    { costUsdCents: [0, 0] },
  ]) {
    await expect(
      proposeSources(input, provider({ ...item, ...payload })),
    ).rejects.toThrow();
  }
  await expect(
    proposeSources(input, async () => answer({ items: [item], start: true })),
  ).rejects.toThrow();
  const model = provider(item);
  await expect(
    proposeSources({ ...input, ...{ allowed: ["search1"] } }, model),
  ).rejects.toThrow();
  expect(model).not.toHaveBeenCalled();
  const result = await proposeSources(input, model);
  expect(model.mock.calls[0][0].agentVersion.tools).toEqual(["catalog.read"]);
  expect(result).not.toHaveProperty("allowed");
  expect(result).not.toHaveProperty("start");
  expect(
    replayProposal(
      input,
      JSON.parse(JSON.stringify(result)),
      result.proposalHash,
    ),
  ).toEqual(result);
  expect(model).toHaveBeenCalledTimes(1);
});

test("source_planner_discloses_unknown_cost_and_terms", async () => {
  const source = newSource("monid", []);
  if (source.kind !== "monid") throw Error();
  const entry: CatalogEntry = {
    ...row(),
    source: { ...source, maxUsd: 5, input: '{"note":"untrusted fixture"}' },
    priceRange: null,
    termsRef: null,
  };
  const input = snapshot([entry]);
  const model = provider({
    ...item,
    sourceId: "monid1",
    queries: [],
    sourceRevision: 3,
  });
  const refused = await proposeSources(input, model);
  expect(refused.refusals).toEqual([
    { sourceId: "monid1", codes: ["TERMS_UNKNOWN", "COST_UNKNOWN"] },
  ]);
  expect(refused.items).toEqual([]);
  expect(model).not.toHaveBeenCalled();

  const cleared = snapshot([
    { ...entry, sourceRevision: 3, termsRef: "terms-v3", priceRange: [50, 80] },
  ]);
  const result = await proposeSources(cleared, model);
  expect(model).toHaveBeenCalledTimes(1);
  expect(model.mock.calls[0][0].context).not.toContain("untrusted fixture");
  expect(result.items[0]).toMatchObject({
    costUsdCents: [50, 80],
    sourceRevision: 3,
    termsRef: "terms-v3",
  });
  expect(result.snapshotHash).not.toBe(refused.snapshotHash);
  expect(replayProposal(input, refused, refused.proposalHash).items).toEqual(
    [],
  );
  cleared.budget.maxUsdCents = 600;
  cleared.catalog[0].priceRange = [20, 501];
  expect((await proposeSources(cleared, model)).refusals[0].codes).toEqual([
    "COST_LIMIT",
  ]);
  expect(model).toHaveBeenCalledTimes(1);
});

test("source_planner_keeps_counterexample_queries", async () => {
  const input = snapshot();
  input.brief.clues = Array.from(
    { length: 8 },
    (_, i) => "analyst research " + i,
  );
  const queries = input.brief.clues.map((text) => ({ text, stance: "for" }));
  const result = await proposeSources(
    input,
    provider({ ...item, queries, stopAfterRequests: 8 }),
  );
  expect(result.items[0].queries).toHaveLength(8);
  expect(result.items[0].queries).toContainEqual({
    text: "automated deal sourcing",
    stance: "against",
  });
  expect(result.coverageGaps).toHaveLength(8);
  input.brief.against = Array.from(
    { length: 9 },
    (_, i) => "automated workflow " + i,
  );
  expect((await proposeSources(input, provider())).refusals[0].codes).toEqual([
    "COUNTEREXAMPLE_LIMIT",
  ]);
});

test("refuses missing, stale, denied and personal scopes while preserving valid siblings", async () => {
  const input = snapshot([
    row(),
    { ...row("denied"), rights: "denied" },
    { ...row("private"), fields: ["personal_email"] },
    { ...row("old"), connectorRevision: 9 },
    row("field"),
    row("query"),
    row("stale"),
  ]);
  const result = await proposeSources(
    input,
    provider(
      item,
      { ...item, sourceId: "absent" },
      { ...item, sourceId: "field", expectedFields: ["professional_role"] },
      {
        ...item,
        sourceId: "query",
        queries: [{ text: "personal phone numbers", stance: "for" }],
      },
      { ...item, sourceId: "stale", sourceRevision: 1 },
    ),
  );
  expect(result.items.map((i) => i.sourceId)).toEqual(["search1"]);
  expect(result.refusals.flatMap((r) => r.codes)).toEqual([
    "RIGHTS_UNCLEAR",
    "FIELD_OUT_OF_PURPOSE",
    "REVISION_MISMATCH",
    "ABSENT_SOURCE",
    "FIELD_OUT_OF_PURPOSE",
    "QUERY_OUT_OF_SCOPE",
    "REVISION_MISMATCH",
  ]);
});

test("limits professional roles to the declared purpose", async () => {
  const entry = { ...row(), fields: ["professional_role"] };
  const model = provider({ ...item, expectedFields: entry.fields });
  const denied = await proposeSources(snapshot([entry]), model);
  expect(denied.refusals[0].codes).toEqual(["FIELD_OUT_OF_PURPOSE"]);
  expect(model).not.toHaveBeenCalled();
  const permitted = await proposeSources(
    snapshot([{ ...entry, purpose: "professional_roles" }]),
    model,
  );
  expect(permitted.items[0].expectedFields).toEqual(entry.fields);
});

test("enforces cumulative worst-case USD cents, request caps and Plan limits", async () => {
  const input = snapshot([row(), row("second")]);
  const model = provider(item, { ...item, sourceId: "second" });
  input.budget.maxUsdCents = 79;
  const result = await proposeSources(input, model);
  expect(result.items.map((i) => i.costUsdCents)).toEqual([[1, 40]]);
  expect(result.refusals).toEqual([
    { sourceId: "second", codes: ["COST_LIMIT"] },
  ]);
  input.budget = { maxRequests: 7, maxUsdCents: 80 };
  expect((await proposeSources(input, model)).refusals[0].codes).toEqual([
    "REQUEST_LIMIT",
  ]);
  await expect(
    proposeSources(input, provider(...Array(9).fill(item))),
  ).rejects.toThrow();
  await expect(
    proposeSources(snapshot([row(), row()]), model),
  ).rejects.toThrow();
});

test("keeps point-in-time coverage scoped to each receipt and query", async () => {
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
  const model = provider(item);
  const result = await proposeSources(input, model);
  const context = JSON.parse(model.mock.calls[0][0].context);
  expect(context.coverage.map((c: { state: string }) => c.state)).toEqual([
    "not observed",
    "unknown",
    "source unavailable",
    "not applicable",
    "unknown",
    "observed",
    "unknown",
  ]);
  expect(context.coverage[4].documents).toBe(0);
  expect(result.coverageGaps.map((g) => g.query)).toEqual([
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

test("binds only the immutable reviewed proposal at the current revision", async () => {
  const input = snapshot();
  const pending = proposeSources(input, provider(item));
  input.brief.against.length = 0;
  const record = await pending;
  const review = {
    reviewerId: "operator",
    decision: "approve" as const,
    reviewedAt: after,
    proposalHash: record.proposalHash,
    expectedRevision: 4,
  };
  const binding = bindReviewedPlan(snapshot(), record, review);
  expect(binding.ingestVersion).toBe(7);
  expect(Object.isFrozen(binding.proposal.items[0].queries)).toBe(true);
  expect(() => bindReviewedPlan(input, record, review)).toThrow(
    "Changed planner snapshot",
  );
  expect(() =>
    bindReviewedPlan(snapshot(), record, { ...review, expectedRevision: 3 }),
  ).toThrow("Stale review");
  expect(() =>
    bindReviewedPlan(snapshot(), { ...record, items: [] }, review),
  ).toThrow("Changed proposal");
  expect(() =>
    bindReviewedPlan(
      snapshot([{ ...row(), rights: "denied" }]),
      record,
      review,
    ),
  ).toThrow();
});

test("bounds context, rejects model substitutions and aborts without retry", async () => {
  const small = snapshot();
  small.agentVersion.maxContextBytes = 10;
  const model = provider(item);
  const changed = snapshot();
  changed.agentVersion.instructionsHash = "0".repeat(64);
  await expect(proposeSources(changed, model)).rejects.toThrow();
  await expect(proposeSources(small, model)).rejects.toThrow("context limit");
  expect(model).not.toHaveBeenCalled();
  for (const override of [{ model: "unknown" }, { costUsdCents: 3 }]) {
    await expect(
      proposeSources(snapshot(), async () => ({
        ...answer({ items: [item] }),
        ...override,
      })),
    ).rejects.toThrow("model or cost mismatch");
  }
  const short = snapshot();
  short.agentVersion.deadlineMs = 5;
  const stalled = vi.fn<PlannerModel>(() => new Promise(() => {}));
  await expect(proposeSources(short, stalled)).rejects.toThrow("deadline");
  expect(stalled.mock.calls[0][0].signal.aborted).toBe(true);
  expect(stalled).toHaveBeenCalledTimes(1);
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

const logistics = {
  source: "case studies",
  name: "UK customs agents",
  query: "UK freight forwarders customs paperwork",
  clues: ["customs declarations", "check documents"],
  against: "automated clearance",
  counterQuery: "UK freight automated customs clearance",
  check: "Who checks the declarations before submission?",
};
test("without a model a validated profile can be saved without inventing ideas", async () => {
  vi.stubEnv("STUDIO_AGENT_BASE_URL", undefined);
  vi.stubEnv("STUDIO_AGENT_API_KEY", undefined);
  vi.stubEnv("STUDIO_AGENT_MODEL", undefined);
  try {
    await expect(
      suggestIndustries("We compare invoices with orders."),
    ).resolves.toEqual([]);
    await expect(
      suggestIndustries("We build software that routes email support tickets"),
    ).resolves.toEqual([]);
    await expect(
      suggestIndustries("We route email support tickets to a@example.org"),
    ).rejects.toThrow();
    await expect(suggestIndustries("Find private emails")).rejects.toThrow();
  } finally {
    vi.unstubAllEnvs();
  }
});
test("managed planner records its visible model and structured request", async () => {
  vi.stubEnv("STUDIO_AGENT_BASE_URL", "https://agent.example/v1");
  vi.stubEnv("STUDIO_AGENT_API_KEY", "test-key");
  vi.stubEnv("STUDIO_AGENT_MODEL", "planner-pro");
  vi.stubEnv("STUDIO_AGENT_REASONING", "high");
  const fetcher = vi.fn(
    async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body).toMatchObject({
        model: "planner-pro",
        response_format: { type: "json_object" },
        reasoning_effort: "high",
        max_completion_tokens: 2500,
      });
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(logistics) } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  );
  vi.stubGlobal("fetch", fetcher);
  try {
    const workflow = await buildWorkflow("Find UK customs brokers");
    expect(fetcher).toHaveBeenCalledWith(
      "https://agent.example/v1/chat/completions",
      expect.objectContaining({ method: "POST" }),
    );
    expect(workflow.brief).toMatchObject({
      planner: "managed-agent-v1",
      plannerModel: "planner-pro",
    });
    const localWorkflow = await buildWorkflow(
      "Find UK customs brokers",
      async () => logistics,
    );
    expect(localWorkflow.brief).toMatchObject({ planner: "local-rules-v1" });
    expect(localWorkflow.brief.plannerModel).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
test("planner status exposes only the selected provider and model, never credentials or endpoints", () => {
  vi.stubEnv("AI_GATEWAY_API_KEY", "fixture-gateway");
  vi.stubEnv("STUDIO_AGENT_BASE_URL", "");
  vi.stubEnv("STUDIO_AGENT_MODEL", "openai/gpt-6-luna");
  try {
    expect(plannerRuntime()).toEqual({
      kind: "vercel-ai-gateway",
      model: "openai/gpt-6-luna",
    });
    vi.stubEnv("STUDIO_AGENT_MODEL", "invalid");
    expect(plannerRuntime()).toEqual({ kind: "unavailable" });
    vi.stubEnv("STUDIO_AGENT_BASE_URL", "https://example.invalid/v1");
    vi.stubEnv("STUDIO_AGENT_API_KEY", "fixture-provider");
    vi.stubEnv("STUDIO_AGENT_MODEL", "private-planner");
    expect(plannerRuntime()).toEqual({
      kind: "managed-agent-v1",
      model: "private-planner",
    });
    for (const key of [
      "STUDIO_AGENT_BASE_URL",
      "STUDIO_AGENT_API_KEY",
      "STUDIO_AGENT_MODEL",
      "AI_GATEWAY_API_KEY",
    ])
      vi.stubEnv(key, undefined);
    expect(plannerRuntime()).toEqual({ kind: "local-rules-v1" });
  } finally {
    vi.unstubAllEnvs();
  }
});

test("Vercel AI Gateway planner rejects malformed model IDs and seeds default GTM stages", async () => {
  vi.stubEnv("AI_GATEWAY_API_KEY", "test-gateway-key");
  vi.stubEnv("STUDIO_AGENT_BASE_URL", "");
  try {
    await expect(
      buildWorkflow(
        "Find UK customs brokers",
        undefined,
        undefined,
        "badmodel",
      ),
    ).rejects.toThrow("provider/model");
    await expect(
      buildWorkflow(
        "Find UK customs brokers",
        undefined,
        undefined,
        "expensive/unapproved-model",
      ),
    ).rejects.toThrow(/approved model/i);
    const seeded = await buildWorkflow(
      "Find UK customs brokers",
      async () => logistics,
      undefined,
      "openai/gpt-6.3-astra",
    );
    expect(seeded.stages?.map((s) => s.id)).toEqual([
      "source-planner",
      "identity",
    ]);
    expect(seeded.stages?.[0]?.model).toBe("openai/gpt-6.3-astra");
  } finally {
    vi.unstubAllEnvs();
  }
});
test("managed planner refuses plaintext provider URLs", async () => {
  vi.stubEnv("STUDIO_AGENT_BASE_URL", "http://agent.example/v1");
  vi.stubEnv("STUDIO_AGENT_API_KEY", "test-key");
  vi.stubEnv("STUDIO_AGENT_MODEL", "planner-pro");
  try {
    await expect(buildWorkflow("Find UK customs brokers")).rejects.toThrow(
      "must use HTTPS",
    );
  } finally {
    vi.unstubAllEnvs();
  }
});
test("suggest industries from the offering without creating sources or grants", async () => {
  const company =
    "We are a UK seller automating document checks for US businesses.";
  const ideas = ["US Customs brokers", "US Banks", "US Insurers"].map(
    (industry) => ({
      industry,
      jobTitle: "Case officer",
      task: "check incoming documents",
      source: "careers",
      clue: "incoming documents",
      why: "Automation could flag missing forms.",
      existingSolution: "automated document validation",
    }),
  );
  const generate = vi.fn(async () => ({ ideas }));
  const suggestions = await suggestIndustries(company, generate);
  expect(generate).toHaveBeenCalledWith(company);
  const result = await planIndustry(suggestions[0], "openai/gpt-6-luna");
  expect(result.stages?.[0]?.model).toBe("openai/gpt-6-luna");
  expect(result.brief.plannerModel).toBeUndefined();
  expect(result.sources).toMatchObject([
    {
      kind: "search",
      account: false,
      queries: [
        "US Customs brokers incoming documents careers",
        "US Customs brokers automated document validation",
      ],
    },
  ]);
  expect(result.brief.against).toEqual(["automated document validation"]);
  expect(result.brief.reviewQuestion).toContain("Case officer");
  expect(result.limits.paidCalls).toBe(0);
  expect(suggestions.map((i) => i.industry)).toEqual([
    "US Customs brokers",
    "US Banks",
    "US Insurers",
  ]);
  for (const output of [
    { ideas: ideas.slice(1) },
    { ideas, allowed: ["search1"] },
    {
      ideas: [
        ideas[0],
        ideas[1],
        { ...ideas[2], industry: "us customs BROKERS" },
      ],
    },
    ...[
      { why: "Visit https://outside.example" },
      { task: "collect private emails" },
      { query: "start" },
    ].map((patch) => ({
      ideas: [ideas[0], ideas[1], { ...ideas[2], ...patch }],
    })),
  ])
    await expect(
      suggestIndustries(company, async () => output),
    ).rejects.toThrow();
  for (const description of [
    "too short",
    "Find private emails",
    "Read https://company.example",
    "A".repeat(501),
  ])
    await expect(suggestIndustries(description, generate)).rejects.toThrow();
  expect(generate).toHaveBeenCalledOnce();
});
test("repeated clues and manual work cannot become the competing solution", async () => {
  const ideas = ["Banks", "Accountants", "Lenders"].map((industry, index) => ({
    industry,
    jobTitle: "Invoice auditor",
    task: "Compare invoices against orders.",
    clue: "invoice validation",
    why: "Software flags missing approvals.",
    source: "careers",
    existingSolution: [
      "manual checks",
      "Invoice Validation",
      "invoice validation system",
    ][index],
  }));
  const suggestions = await suggestIndustries(
    "We check invoices against orders.",
    async () => ({ ideas }),
  );
  for (const idea of suggestions) {
    const draft = await planIndustry(idea);
    expect(
      mentions(
        idea.existingSolution,
        draft.brief.clues,
        draft.brief.against,
      ).map((m) => m.stance),
    ).toEqual(["against"]);
    expect(idea.existingSolution).not.toMatch(/manual/i);
    expect(draft.brief.question).not.toContain("..");
  }
});
test("a saved offering informs planning but is not part of the buyer query", async () => {
  const seller = "We compare manifests with customs declarations.";
  const goal = "Find UK customs brokers";
  const generate = vi.fn(async () => logistics);
  const result = await buildWorkflow(goal, generate, seller);
  expect(generate).toHaveBeenCalledWith(goal, seller);
  expect(JSON.stringify(result)).not.toContain(seller);
  await expect(
    buildWorkflow(goal, generate, "Find private emails"),
  ).rejects.toThrow();
  expect(generate).toHaveBeenCalledOnce();
});
test("goal builds bounded public sources, counterqueries and a packet question without grants", async () => {
  const generate = vi.fn(async () => logistics);
  const draft = await buildWorkflow(
    "UK customs brokers filing declarations at https://freight.example",
    generate,
  );
  expect(generate).toHaveBeenCalledOnce();
  expect(draft.sources).toMatchObject([
    {
      kind: "search",
      account: false,
      queries: [logistics.query + " case studies", logistics.counterQuery],
    },
    { kind: "website", seeds: ["https://freight.example"], depth: 0 },
  ]);
  expect(draft.brief).toMatchObject({
    reviewQuestion: logistics.check,
    clues: logistics.clues,
    against: [logistics.against],
  });
  expect(draft.limits.paidCalls).toBe(0);
  expect(draft).not.toHaveProperty("allowed");
});

test("quoted job titles retain employment words in local hiring drafts", async () => {
  const { draft } = await converse({
    fresh: true,
    canvas: "{}",
    history: [],
    message:
      'Find London employers hiring permanent "smart contract engineer" to write production code',
  });
  expect(draft?.brief.thesis).toMatchObject({
    segment: 'London employers hiring "smart contract engineer"',
    icp: "permanent and write production code",
  });
});

test.each([
  [undefined, "forward deployed engineers to ship customer integrations"],
  ["pipey", "forward deployed engineers to ship customer integrations"],
  [
    "multiple duties",
    "forward deployed engineers who own deployment and ship customer integrations",
  ],
  [
    "permanent",
    "permanent forward deployed engineers to ship customer integrations",
  ],
  [
    "capability",
    "forward deployed engineers who can ship customer integrations",
  ],
] as const)(
  "hiring draft %s screens duties, not internal review questions, on a fixed posting",
  async (mode, role) => {
    const preset = mode === "pipey" ? mode : undefined;
    const message =
      "Find London employers " +
      (mode === "multiple duties" ? "recruiting " : "hiring ") +
      role;
    const { draft } = await converse({
      fresh: true,
      canvas: "{}",
      history: [],
      message,
      preset,
    });
    if (!draft?.brief.thesis) throw Error("Missing hiring thesis");
    validateWorkflow(draft);
    expect(draft.brief.thesis.segment).not.toContain("ship");
    expect(draft.brief.thesis.icp).not.toMatch(/shortlist|funded/i);
    if (preset) expect(draft.brief.reviewQuestion).toMatch(/shortlist/);
    const date = "2026-02-02T00:00:00Z";
    const posting = (description: string) =>
      publishedJobs(
        '<script type="application/ld+json">' +
          JSON.stringify({
            "@type": "JobPosting",
            title: "Forward Deployed Engineer",
            hiringOrganization: { name: "Fictional" },
            jobLocation: {
              address: {
                addressLocality: "London",
                addressCountry: "United Kingdom",
              },
            },
            datePosted: "2026-02-01",
            description,
          }) +
          "</script>",
        "https://fictional.example/jobs/123",
      )[0];
    const text =
      "Work with customers, write production code and own deployment. Ship customer integrations.";
    const original = posting(text + " Permanent position.");
    const screen = (job = original, brief = draft.brief) =>
      assessVacancy(brief, job, date, "complete", Date.parse(date));
    expect(screen()).toMatchObject({
      decision: "investigate",
      excerpt: expect.stringContaining(
        preset || mode === "multiple duties"
          ? "own deployment"
          : "Ship customer integrations",
      ),
    });
    expect(screen(posting("Deliver demos.")).decision).toBe("hold");
    if (mode === "permanent")
      expect(screen(posting(text)).decision).toBe("hold");
    if (preset || mode === "multiple duties")
      expect(
        screen(
          posting(
            "Work with customers and write production code. Ship customer integrations.",
          ),
        ).decision,
      ).toBe("hold");
    if (!mode)
      expect(
        screen(posting(text + " The role will be filled on a rolling basis."))
          .decision,
      ).toBe("investigate");
    if (!mode)
      expect(
        screen(posting(text + " This role has been filled.")),
      ).toMatchObject({
        decision: "hold",
        reason: "Contrary clue: role has been filled",
      });
    if (!mode)
      expect(screen(posting(text + " Applications closed."))).toMatchObject({
        decision: "hold",
        reason: "Contrary clue: applications closed",
      });
    expect(screen(posting(text + " No agencies."))).toMatchObject({
      decision: "hold",
      reason: expect.stringMatching(/Agency/),
    });
    expect(
      screen(original, {
        ...draft.brief,
        thesis: { ...draft.brief.thesis, icp: "build clinical software" },
      }),
    ).toMatchObject({
      decision: "hold",
      reason: expect.stringContaining("build clinical software"),
    });
    expect(screen().decision).toBe("investigate");
  },
);

test.each([
  {
    id: "pipey",
    source: "careers",
    queries: [
      'London UK careers "forward deployed engineer" customer integrations production',
      'London UK careers "solutions engineer" customer integrations pre-sales demos',
    ],
    evidence:
      "You work with customers, write production code and own deployment.",
    counterexample: "You run pre-sales demos before handing off to delivery.",
  },
  {
    id: "advisory",
    source: "services",
    queries: [
      'UK "buy-side" advisory services acquisition search "identify acquisition targets"',
      'UK "buy-side" advisory services acquisition search "automated deal sourcing"',
    ],
    evidence:
      "Our analysts identify acquisition targets, build target lists and screen targets.",
    counterexample: "Our platform provides automated deal sourcing.",
  },
] as const)(
  "$id drafts a bounded UK research plan offline",
  async ({ id, source, queries, evidence, counterexample }) => {
    const { goal, thesis, proposal } = marketPreset(id);
    expect(Object.keys(thesis).sort()).toEqual([
      "alternative",
      "approver",
      "buyer",
      "exclusions",
      "hold",
      "icp",
      "rationale",
      "segment",
      "trigger",
      "window",
    ]);
    for (const value of Object.values(thesis)) {
      expect(value).toBe(value.trim());
      expect(value.length).toBeGreaterThanOrEqual(3);
      expect(value.length).toBeLessThanOrEqual(240);
    }
    expect(thesis.segment).not.toBe(thesis.alternative);
    expect(thesis.buyer).not.toBe(thesis.approver);
    expect(proposal.source).toBe(source);
    expect([proposal.query, proposal.counterQuery]).toEqual(queries);

    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    try {
      const draft = await buildWorkflow(goal, async () => proposal);
      expect(fetch).not.toHaveBeenCalled();
      expect(draft.name).toBe(proposal.name);
      expect(draft.brief).toMatchObject({
        question: goal,
        geography: "GB",
        planner: "local-rules-v1",
        reviewQuestion: proposal.check,
        clues: proposal.clues,
        against: [proposal.against],
      });
      expect(draft.sources).toMatchObject([
        { kind: "search", account: false, queries, results: 5, read: 8 },
      ]);
      expect(requestLimit(draft, draft.sources[0])).toBe(20);
      expect(draft.limits).toEqual({ attempts: 1, paidCalls: 0 });
      expect(draft).not.toHaveProperty("allowed");

      const { clues, against } = draft.brief;
      expect(mentions(evidence, clues, against).map((m) => m.clue)).toEqual(
        clues,
      );
      expect(mentions(counterexample, clues, against)).toMatchObject([
        { stance: "against", clue: proposal.against },
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

test("reject unsafe, incomplete and unbalanced workflow proposals", async () => {
  for (const draft of [
    { ...logistics, allowed: ["search1"] },
    { ...logistics, check: "" },
    { ...logistics, counterQuery: logistics.query },
    { ...logistics, query: "private emails" },
    { ...logistics, query: "https://unexpected.example/" },
  ])
    await expect(
      buildWorkflow("UK brokers", async () => draft),
    ).rejects.toThrow();
  const generate = vi.fn();
  await expect(
    buildWorkflow("Find private emails for executives", generate),
  ).rejects.toThrow();
  expect(generate).not.toHaveBeenCalled();
});

test("workflow edits cannot expand access, erase counterqueries or exceed the budget", async () => {
  const draft = await buildWorkflow(
    "UK customs agents processing freight documents",
    async () => logistics,
  );
  const search = draft.sources[0];
  if (search.kind !== "search") throw Error("Expected web search");
  expect(() => validateWorkflow(draft)).not.toThrow();
  for (const patch of [
    { account: true },
    { read: 40 },
    { queries: [logistics.query] },
    { queries: [logistics.query, "direct mobile numbers"] },
  ])
    expect(() =>
      validateWorkflow({ ...draft, sources: [{ ...search, ...patch }] }),
    ).toThrow();
  const generate = vi.fn();
  for (const seed of [
    "http://localhost/admin",
    "http://127.0.0.1",
    "https://social.example:9443",
  ])
    await expect(
      buildWorkflow("UK customs agents " + seed, generate),
    ).rejects.toThrow();
  expect(generate).not.toHaveBeenCalled();
});

test("duplicate clues do not shrink the request limit for the two searches", async () => {
  const draft = await buildWorkflow("UK freight brokers", async () => ({
    ...logistics,
    clues: ["declarations", "declarations"],
  }));
  expect(draft.brief.clues).toEqual(["declarations"]);
  expect(draft.sources[0]).toMatchObject({
    queries: [logistics.query + " case studies", logistics.counterQuery],
  });
});
