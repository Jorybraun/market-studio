import { expect, it } from "vitest";
import { digest } from "../../lib/enrichment/map";
import type { DocumentDetail } from "../../lib/ingest/plan";
import {
  asOf,
  enrich,
  replayEnrichment,
  type EnrichmentPlan,
  type Evidence,
  type Gateway,
  type Grant,
  type Page,
  type ReadRequest,
  type ReadSource,
  type Receipt,
  type Scope,
} from "../../lib/enrichment";

const observed = "2026-03-02T00:00:00.000Z";
const now = Date.parse("2026-03-05T00:00:00.000Z");
const member = { accountId: "acme", namespace: "GB", number: "00000001" };
type Scheduled = Scope["source"];
function source(
  family: Scheduled["family"],
  kind: Scheduled["kind"] = "search",
): Scheduled {
  return {
    family,
    kind,
    sourceId: family,
    sourceRevision: 2,
    connectorRevision: 1,
    pageSize: 5,
    maxPages: 3,
    attempts: 2,
    timeoutMs: 1000,
  };
}
function plan(...sources: Scheduled[]): EnrichmentPlan {
  return {
    runId: "run-1",
    cohort: {
      id: "march",
      frozen: true,
      cutoff: "2026-03-01T00:00:00Z",
      members: [member],
    },
    sources,
  };
}

function permit(scope: Scope): Grant {
  return {
    scope,
    grantId: "approval-" + scope.source.family,
    termsRef: "v1",
    budgetRef: "read-only",
    approved: true,
    access: "public",
    purpose:
      scope.source.family === "role"
        ? "buying-group research"
        : "workflow research",
    query: scope.member.number + " " + scope.source.family,
    retentionDays: 30,
    expiresAt: "2026-04-01T00:00:00Z",
  };
}

function evidence(
  source: string,
  overrides: Partial<DocumentDetail> = {},
): Evidence {
  return {
    accountId: member.accountId,
    document: {
      source,
      id: 1,
      kind: "page",
      origin: "fixture",
      hash: "a".repeat(64),
      url: "https://example.test/acme",
      publisher: "example.test",
      title: "Advisory",
      text: "Public company information",
      raw: "original",
      receipt: {},
      mentions: [],
      observed,
      dated: null,
      dateBasis: null,
      change: "new",
      ...overrides,
    },
  };
}

function record(source: string, id: number, data: object) {
  return evidence(source, { id, kind: "record", raw: JSON.stringify(data) });
}

function page(...items: Evidence[]): Page {
  return {
    items,
    status: "complete",
    sourceRun: "ingest-1",
    exhausted: true,
    next: null,
    requests: 1,
    costMicros: 0,
  };
}

function fixture(input: EnrichmentPlan, read: ReadSource) {
  const journal: Receipt[] = [];
  const calls: ReadRequest[] = [];
  const dispatch: ReadSource = async (req) => {
    calls.push(req);
    return read(req);
  };
  const gateway: Gateway = {
    readers: new Map(input.sources.map((s) => [s.sourceId, dispatch])),
    now: () => now,
    authorize: permit,
    checkpoint: async (entry) => {
      journal.push(entry);
    },
  };
  return { gateway, journal, calls };
}

it("enrichment_source_failure_isolated", async () => {
  const input = plan(source("jobs", "monid"), source("news"));
  const { gateway, journal, calls } = fixture(
    input,
    async ({ scope, cursor, attempt }) => {
      if (scope.source.family === "news") return page(evidence("news"));
      if (!cursor)
        return {
          ...page(record("jobs", 1, { jobId: "J1", title: "Analyst" })),
          status: "open",
          exhausted: false,
          next: "c2",
        };
      if (attempt === 1) throw Error("503 private provider detail");
      return page(record("jobs", 2, { jobId: "J2", title: "Director" }));
    },
  );
  const [jobs, news] = await enrich(input, gateway);
  expect(jobs.coverage).toBe("limited");
  expect(jobs.observations.map((o) => o.value)).toEqual([
    { type: "job", title: "Analyst", postingId: "J1" },
  ]);
  expect(news).toMatchObject({ state: "observed", coverage: "complete" });
  expect(JSON.stringify(journal)).not.toContain("private provider detail");
  const [recovered] = await enrich(
    input,
    gateway,
    JSON.parse(JSON.stringify(journal)),
  );
  expect(calls.map((r) => [r.scope.source.family, r.cursor])).toEqual([
    ["jobs", null],
    ["news", null],
    ["jobs", "c2"],
    ["jobs", "c2"],
  ]);
  expect(calls[3].requestKey).toBe(calls[2].requestKey);
  expect(calls[3].paidCalls).toBe(0);
  expect(recovered.coverage).toBe("complete");
  expect(recovered.observations.map((o) => o.itemKey)).toEqual(["J1", "J2"]);
  const replay = replayEnrichment(input, journal, now);
  expect(replay).toEqual([recovered, news]);
  expect(await enrich(input, gateway, journal)).toEqual(replay);
  expect(journal).toHaveLength(4);
  expect(calls).toHaveLength(4);
});

it("recovers coverage on retry while preserving the failed attempt for replay", async () => {
  const input = plan(source("news"));
  const { gateway, journal } = fixture(input, async ({ attempt }) => {
    if (attempt === 1)
      return {
        ...page(evidence("news", { text: "" })),
        status: "failed",
        exhausted: false,
      };
    return page(evidence("news"));
  });
  const [failed] = await enrich(input, gateway);
  expect(failed.coverage).toBe("failed");
  expect(failed.reviews).toEqual([
    { documentId: 1, reason: "invalid evidence" },
  ]);

  const [recovered] = await enrich(input, gateway, journal);
  expect(recovered.coverage).toBe("complete");
  expect(recovered.observations).toMatchObject([
    { documentId: 1, coverage: "complete" },
  ]);
  expect(journal[0].reviews).toEqual(failed.reviews);
  expect(replayEnrichment(input, journal, now)).toEqual([recovered]);
});

it("an empty retry does not erase unread results", async () => {
  const input = plan(source("news"));
  const { gateway, journal } = fixture(input, async ({ attempt }) =>
    attempt === 1
      ? {
          ...page(evidence("news", { kind: "result" })),
          status: "failed",
          exhausted: false,
        }
      : page(),
  );
  await enrich(input, gateway);
  const [result] = await enrich(input, gateway, journal);
  expect(result.discovery).toHaveLength(1);
  expect(result.coverage).toBe("limited");
  expect(result.state).not.toBe("not observed");
  expect(replayEnrichment(input, journal, now)).toEqual([result]);
});

it("keeps gaps from earlier committed pages after a later page recovers", async () => {
  const input = plan(source("news"));
  const { gateway, journal } = fixture(input, async ({ cursor, attempt }) => {
    if (!cursor)
      return {
        ...page(evidence("news", { kind: "result" })),
        status: "open",
        next: "c2",
        exhausted: false,
      };
    if (attempt === 1) return { ...page(), status: "failed", exhausted: false };
    return page(evidence("news", { id: 2 }));
  });
  await enrich(input, gateway);
  const [result] = await enrich(input, gateway, journal);
  expect(result.coverage).toBe("limited");
  expect(result.discovery).toHaveLength(1);
});

it("enrichment_unknown_is_not_zero", async () => {
  const input = plan(
    source("jobs"),
    source("news"),
    source("web"),
    source("post", "monid"),
    source("company", "monid"),
    source("website", "website"),
  );
  const { gateway } = fixture(input, async ({ scope }) => {
    switch (scope.source.family) {
      case "jobs":
        return { ...page(), status: "limited" };
      case "news":
        return { ...page(), next: "remaining" };
      case "web":
        return page(
          evidence("web", { kind: "result", text: "unread snippet" }),
        );
      case "post":
        return { ...page(), status: "disconnected" };
      default:
        return page();
    }
  });
  gateway.authorize = (scope) =>
    scope.source.family === "company" ? "not applicable" : permit(scope);
  const result = await enrich(input, gateway);
  expect(result.map((r) => r.state)).toEqual([
    "unknown",
    "unknown",
    "unknown",
    "source unavailable",
    "not applicable",
    "not observed",
  ]);
  expect(result[2].discovery).toHaveLength(1);
  expect(JSON.stringify(result)).not.toContain("unread snippet");
  expect(result.every((r) => r.observations.length === 0)).toBe(true);
});

it("enrichment_keeps_event_and_observation_time_separate", async () => {
  const input = plan(source("news"));
  const dated = "2026-01-02T00:00:00Z";
  const eventAt = "2025-12-25";
  const { gateway, journal } = fixture(input, async () =>
    page(
      {
        ...evidence("news", { dated, dateBasis: "Published date from search" }),
        eventAt,
      },
      evidence("news", { id: 2, url: "https://example.test/b", dated }),
    ),
  );
  const [result] = await enrich(input, gateway);
  expect(result.observations[0]).toMatchObject({
    eventAt,
    dated,
    observed,
    accountId: "acme",
    field: "news",
    documentId: 1,
    origin: "fixture",
    receiptId: journal[0].receiptId,
    sourceRevision: 2,
    connectorRevision: 1,
    value: { type: "news", publishedAt: dated },
  });
  expect(result.observations[1].eventAt).toBeNull();
  expect(asOf(result.observations, input.cohort.cutoff, now)).toEqual([]);
  expect(asOf(result.observations, observed, now)).toHaveLength(2);
  const expired = replayEnrichment(
    input,
    journal,
    Date.parse("2026-04-02T00:00:00Z"),
  );
  expect(expired[0]).toMatchObject({
    state: "unknown",
    coverage: "limited",
    observations: [],
  });
});

it("enrichment_person_role_requires_public_business_purpose", async () => {
  const input = plan(source("role", "monid"));
  const { gateway, journal, calls } = fixture(input, async () =>
    page(
      record("role", 1, { title: "Head of Operations", team: "Research" }),
      record("role", 2, { title: "Manager", email: "contact@example.test" }),
      record("role", 3, { title: "Manager +44 7123 456789" }),
    ),
  );
  for (const invalid of [
    { purpose: "" },
    { purpose: "sales" },
    { access: "private" },
    { retentionDays: 0 },
    { approved: false },
    { expiresAt: observed },
  ]) {
    gateway.authorize = (scope) => ({ ...permit(scope), ...invalid }) as Grant;
    const [blocked] = await enrich(input, gateway);
    expect(blocked.coverage).toBe("not allowed");
  }
  expect(calls).toHaveLength(0);
  gateway.authorize = permit;
  const [result] = await enrich(input, gateway);
  expect(result.observations.map((o) => o.value)).toEqual([
    { type: "role", title: "Head of Operations", team: "Research" },
  ]);
  expect(result.reviews).toHaveLength(2);
  expect(result.coverage).toBe("limited");
  expect(JSON.stringify(journal)).not.toMatch(
    /contact@|7123|Manager|https:|original/,
  );
});

it.each(["current", "legacy"])(
  "tracks each role on a shared page across reordered reads with %s history",
  async (history) => {
    const input = plan(source("role", "monid"));
    const { gateway } = fixture(input, async ({ scope }) => {
      if (scope.runId === input.runId)
        return page(
          record("role", 1, { title: "Analyst", team: "Research" }),
          record("role", 2, { title: "Analyst", team: "Operations" }),
          record("role", 3, { title: "Team Lead", team: "Research" }),
        );
      return page(
        record("role", 4, { title: "Team  Lead", team: "Research" }),
        record("role", 5, { title: "Analyst", team: "Operations" }),
        record("role", 6, { title: "Analyst", team: "Research" }),
      );
    });
    const [first] = await enrich(input, gateway);
    if (history === "legacy") {
      for (const field of first.observations)
        field.itemKey = digest("https://example.test/acme");
    }
    const [second] = await enrich(
      { ...input, runId: "run-2" },
      gateway,
      [],
      first.observations,
    );
    expect(second.observations.map((o) => o.change)).toEqual([
      "unchanged",
      "unchanged",
      "unchanged",
    ]);
    expect(new Set(second.observations.map((o) => o.itemKey)).size).toBe(3);
  },
);

it("enrichment_second_run_marks_changed_and_unchanged", async () => {
  const input = plan(source("jobs", "monid"));
  const { gateway } = fixture(input, async ({ scope }) => {
    const second = scope.runId === "run-2";
    return page(
      ...["J1", "J2"].map((id, i) => {
        const item = record("jobs", i + (second ? 3 : 1), {
          id,
          title: second && i === 1 ? "Manager" : "Data   Analyst",
        });
        if (second) {
          item.document.observed = "2026-03-04T00:00:00Z";
          item.document.hash = "f".repeat(64);
        }
        return item;
      }),
    );
  });
  const [first] = await enrich(input, gateway);
  const [second] = await enrich(
    { ...input, runId: "run-2" },
    gateway,
    [],
    first.observations,
  );
  expect(first.observations.map((o) => o.change)).toEqual(["new", "new"]);
  expect(second.observations.map((o) => o.change)).toEqual([
    "unchanged",
    "changed",
  ]);
  expect(second.observations[0]).toMatchObject({
    firstSeen: observed,
    lastSeen: "2026-03-04T00:00:00Z",
  });
});

it("checks every frozen account, exact registry identity and per-family grant", async () => {
  const input = plan(
    source("profile", "registry"),
    source("filing", "registry"),
  );
  input.cohort.members.push({
    ...member,
    accountId: "other",
    number: "SC000123",
  });
  const { gateway, journal, calls } = fixture(input, async ({ scope }) => {
    if (scope.source.family === "filing")
      return page(
        record("filing", 2, {
          company_number: member.number,
          transaction_id: "F1",
          date: "2026-01-01",
          type: "AA",
        }),
      );
    return page(
      record("profile", 1, {
        company_number: member.number,
        company_name: "Acme",
        company_status: "active",
        sic_codes: ["64191"],
      }),
      record("profile", 3, {
        company_number: "1",
        company_name: "Wrong company",
      }),
      { ...evidence("profile"), accountId: null },
    );
  });
  gateway.authorize = (scope) => permit({ ...scope, member });
  const results = await enrich(input, gateway);
  expect(results.map((r) => r.coverage)).toEqual([
    "limited",
    "complete",
    "not allowed",
    "not allowed",
  ]);
  expect(calls).toHaveLength(2);
  expect(results[0].reviews).toHaveLength(2);
  expect(results[0].observations[0]).toMatchObject({
    itemKey: "00000001",
    value: { type: "profile", name: "Acme", status: "active" },
  });
  expect(results[1].observations[0].value).toMatchObject({
    type: "filing",
    filed: "2026-01-01",
  });
  input.cohort.members.pop();
  await expect(enrich(input, gateway, journal)).rejects.toThrow(
    "Frozen plan changed",
  );
  await expect(
    enrich(
      { ...input, cohort: { ...input.cohort, frozen: false as true } },
      gateway,
    ),
  ).rejects.toThrow();
  expect(calls).toHaveLength(2);
});

it("bounds pages, stops cycles and rechecks permissions before continuing", async () => {
  const input = plan(
    { ...source("web"), maxPages: 1 },
    source("jobs"),
    source("news"),
  );
  const { gateway, calls } = fixture(input, async () => ({
    ...page(),
    status: "open",
    next: "c2",
    exhausted: false,
  }));
  let grants = 0;
  gateway.authorize = (scope) =>
    scope.source.family === "news" && grants++ > 0 ? null : permit(scope);
  const results = await enrich(input, gateway);
  expect(results.map((r) => r.coverage)).toEqual([
    "limited",
    "limited",
    "not allowed",
  ]);
  expect(calls.map((c) => c.query)).toEqual([
    "00000001 web",
    "00000001 jobs",
    "00000001 news",
    "00000001 jobs",
  ]);
});

it("times out a stalled adapter and isolates oversized and invalid responses", async () => {
  const input = plan(
    { ...source("web"), timeoutMs: 10 },
    { ...source("jobs"), pageSize: 1 },
    source("news"),
    source("website", "website"),
  );
  const { gateway, calls } = fixture(input, async ({ scope }) => {
    switch (scope.source.family) {
      case "web":
        return new Promise<Page>(() => {});
      case "jobs":
        return page(evidence("jobs"), evidence("jobs"));
      case "news":
        return page(evidence("jobs"));
      default:
        return page(evidence("website", { title: "Services" }));
    }
  });
  const result = await enrich(input, gateway);
  expect(calls[0].signal.aborted).toBe(true);
  expect(result.map((r) => r.coverage)).toEqual([
    "failed",
    "failed",
    "limited",
    "complete",
  ]);
  expect(result[3].observations[0].value).toMatchObject({ title: "Services" });
});

it("resumes from a committed page after a writer interruption", async () => {
  const input = plan(source("news"), source("jobs"));
  const { gateway, journal, calls } = fixture(input, async ({ scope }) =>
    page(evidence(scope.source.sourceId)),
  );
  const save = gateway.checkpoint;
  gateway.checkpoint = async (entry) => {
    if (journal.length === 1) throw Error("interrupted");
    await save(entry);
  };
  await expect(enrich(input, gateway)).rejects.toThrow("interrupted");
  expect(replayEnrichment(input, journal, now).map((r) => r.coverage)).toEqual([
    "complete",
    "open",
  ]);
  gateway.checkpoint = save;
  await enrich(input, gateway, journal);
  expect(calls.map((c) => c.scope.source.family)).toEqual([
    "news",
    "jobs",
    "jobs",
  ]);
  expect(calls[2].requestKey).toBe(calls[1].requestKey);
});

it("keeps distinct search queries on one connector and checks the document receipt", async () => {
  const input = plan(
    { ...source("jobs"), sourceId: "context" },
    { ...source("news"), sourceId: "context" },
  );
  const { gateway } = fixture(input, async ({ query, scope }) => {
    const hit = evidence("context", {
      receipt: { tool: "context.dev", query },
    });
    if (scope.source.family === "jobs") return page(hit, hit);
    return page(
      hit,
      evidence("context", {
        id: 2,
        receipt: { tool: "context.dev", query: "00000001 jobs" },
      }),
    );
  });
  const [jobs, news] = await enrich(input, gateway);
  expect(jobs.receipts[0].query).toBe("00000001 jobs");
  expect(news.receipts[0].query).toBe("00000001 news");
  expect(jobs.observations).toHaveLength(1);
  expect(news.observations).toHaveLength(1);
  expect(news.coverage).toBe("limited");
  expect(news.reviews[0].documentId).toBe(2);
});

it("bounds parallel reads, serializes checkpoints and keeps operator grants independent", async () => {
  const input = plan(
    source("web"),
    source("news"),
    source("jobs"),
    source("company", "monid"),
    source("post", "monid"),
    source("role", "monid"),
  );
  let readers = 0,
    peak = 0,
    writers = 0;
  const { gateway, calls, journal } = fixture(input, async ({ scope }) => {
    readers++;
    peak = Math.max(peak, readers);
    await Promise.resolve();
    readers--;
    if (scope.source.kind === "monid")
      return page(
        record(scope.source.sourceId, 2, {
          id: "C1",
          body: "Public company update",
        }),
      );
    return page();
  });
  gateway.authorize = (scope) =>
    scope.source.family === "role" ? null : permit(scope);
  gateway.checkpoint = async (entry) => {
    writers++;
    await Promise.resolve();
    expect(writers).toBe(1);
    journal.push(entry);
    writers--;
  };
  const result = await enrich(input, gateway);
  expect(peak).toBe(4);
  expect(calls).toHaveLength(5);
  expect(journal).toHaveLength(6);
  expect(result[3].observations[0].value.type).toBe("company");
  expect(result[4].observations[0].value.type).toBe("post");
  expect(result[5].coverage).toBe("not allowed");
});

it("leaves exhausted retries parked and never resumes under a different grant", async () => {
  const input = plan(source("web"), source("jobs"));
  const { gateway, journal, calls } = fixture(input, async () => ({
    ...page(),
    status: "failed",
    exhausted: false,
  }));
  await enrich(input, gateway);
  gateway.authorize = (scope) =>
    scope.source.family === "jobs"
      ? { ...permit(scope), grantId: "replacement" }
      : permit(scope);
  const result = await enrich(input, gateway, journal);
  expect(result.map((r) => r.coverage)).toEqual(["failed", "not allowed"]);
  await enrich(input, gateway, journal);
  expect(calls).toHaveLength(3);
  expect(journal).toHaveLength(4);
});
