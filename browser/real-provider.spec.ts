import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { z } from "zod";
import { connectors, plan, webUrl } from "../lib/ingest/plan";
import { Ingest } from "../lib/ingest/store";
import { Store } from "../lib/store";

const query = 'site:co.uk "acquisition search" buy-side advisory UK';
const config = plan.parse({
  schemaVersion: 1,
  kind: "ingestion",
  revision: 1,
  name: "Context.dev keyless acceptance",
  brief: {
    question: "Which UK advisers offer buy-side acquisition search?",
    geography: "GB",
    clues: ["acquisition search"],
    against: ["sell-side only"],
  },
  sources: [
    {
      id: "context",
      kind: "search",
      queries: [query],
      results: 1,
      read: 1,
      exclude: [],
      account: false,
    },
  ],
  limits: { attempts: 1, paidCalls: 0 },
});

function approved(env: Partial<NodeJS.ProcessEnv>, revision: string) {
  return (
    env.STUDIO_LIVE_CONTEXT === "keyless:" + revision &&
    !env.CI &&
    !env.CONTEXT_DEV_API_KEY &&
    !env.COMPANIES_HOUSE_KEY &&
    !env.MONID_API_KEY &&
    !env.STUDIO_FIXTURE_ORIGIN &&
    !env.NODE_TLS_REJECT_UNAUTHORIZED
  );
}

// Only submit an in-scope search result to Context.dev. Never visit it directly.
function inScope(value: string) {
  const url = webUrl(value);
  return (
    url?.protocol === "https:" && !url.port && url.hostname.endsWith(".co.uk")
  );
}

const datedPage = z
  .object({
    origin: z.literal("live"),
    kind: z.literal("page"),
    source: z.literal("context"),
    url: z.string().refine(inScope),
    hash: z.string().regex(/^[a-f0-9]{64}$/),
    dated: z.iso.datetime(),
    dateBasis: z.literal("Published date from search"),
    observed: z.iso.datetime(),
    text: z.string().trim().min(1),
    receipt: z.object({
      tool: z.literal("context.dev"),
      query: z.literal(query),
      requested: z.string().refine(inScope),
      request: z.string().trim().min(1),
      attempt: z.literal(1),
    }),
  })
  .refine((page) => Date.parse(page.dated) <= Date.parse(page.observed));

test("context_gate_requires_revision_specific_keyless_consent", () => {
  const revision = "a".repeat(40);
  const consent = { STUDIO_LIVE_CONTEXT: "keyless:" + revision };
  expect(approved({}, revision)).toBe(false);
  expect(approved({ STUDIO_LIVE_CONTEXT: "1" }, revision)).toBe(false);
  expect(approved(consent, "b".repeat(40))).toBe(false);
  expect(approved(consent, revision)).toBe(true);
  for (const key of [
    "CI",
    "CONTEXT_DEV_API_KEY",
    "COMPANIES_HOUSE_KEY",
    "MONID_API_KEY",
    "STUDIO_FIXTURE_ORIGIN",
    "NODE_TLS_REJECT_UNAUTHORIZED",
  ]) {
    expect(approved({ ...consent, [key]: "present" }, revision)).toBe(false);
  }
});

test("context_gate_stops_before_dispatch_and_replays_offline", () => {
  const store = new Store(":memory:");
  try {
    const ingest = new Ingest(store);
    const version = ingest.save(config, 0);
    const saved = ingest.version(version);
    expect(saved.limits).toEqual({ attempts: 1, paidCalls: 0 });
    expect(saved.sources).toEqual([
      expect.objectContaining({
        id: "context",
        kind: "search",
        account: false,
        queries: [query],
        results: 1,
        read: 1,
      }),
    ]);
    const run = ingest.start(version, ["context"], true, randomUUID());
    ingest.control(run, "stop", ingest.run(run).epoch);
    const changes = () => store.one("select total_changes() as count");
    const before = changes();
    const journal = ingest.events(run, 0);
    expect(journal.map((event) => event.label)).toEqual([
      "Run started",
      "Stopped",
    ]);
    expect(ingest.events(run, 0)).toEqual(journal);
    expect(ingest.branches(run)[0].requests).toBe(0);
    expect(changes()).toEqual(before);
  } finally {
    store.db.close();
  }
});

test("context_gate_rejects_incomplete_or_fixture_evidence", () => {
  // Fictional shape checks only. No provider or workspace is involved.
  const url = "https://fictional-adviser.co.uk/services";
  const page = {
    origin: "live",
    kind: "page",
    source: "context",
    url,
    hash: "a".repeat(64),
    text: "Fictional text",
    dated: "2026-01-01T00:00:00.000Z",
    dateBasis: "Published date from search",
    observed: "2026-01-02T00:00:00.000Z",
    receipt: {
      tool: "context.dev",
      query,
      requested: url,
      request: "example",
      attempt: 1,
    },
  };
  expect(datedPage.safeParse(page).success).toBe(true);
  for (const change of [
    { origin: "fixture" },
    { kind: "result" },
    { text: " " },
    { url: "http://127.0.0.1/" },
    { url: url.replace(".co.uk", ".co.uk.example") },
    { dated: null },
    { observed: "bad" },
    { dated: "2026-01-03T00:00:00Z" },
    { hash: "" },
    { receipt: { ...page.receipt, request: "" } },
    { receipt: { ...page.receipt, query: "different query" } },
  ]) {
    expect(datedPage.safeParse({ ...page, ...change }).success).toBe(false);
  }
});

test("ingest_live_context_returns_dated_evidence", async ({}, info) => {
  test.skip(
    !process.env.STUDIO_LIVE_CONTEXT,
    "Requires separate approval for one keyless Context.dev search and page read",
  );
  test.setTimeout(135_000);
  const revision = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  if (
    !approved(process.env, revision) ||
    execFileSync("git", ["status", "--porcelain"]).length
  )
    throw Error(
      "Require a clean, approved revision and a keyless local environment without fixtures",
    );
  if (
    info.retry ||
    info.project.retries ||
    info.project.repeatEach !== 1 ||
    info.config.projects.length !== 1
  )
    throw Error("Run once with a single project and no retries");

  const store = new Store(":memory:");
  try {
    const ingest = new Ingest(store);
    const version = ingest.save(config, 0);
    const run = ingest.start(version, ["context"], true, randomUUID());
    const signal = AbortSignal.timeout(125_000);
    const start = Date.now();
    await ingest.drive(run, signal);
    const search = ingest.branches(run)[0];
    expect(search.requests).toBe(1);
    expect(search.state.credits).toBe(0);
    const leads = search.state.results ?? [];
    expect(leads.length).toBe(1);
    const [lead] = leads;
    if (
      !inScope(lead.url) ||
      lead.query !== query ||
      !lead.published ||
      !z.iso.datetime().safeParse(lead.published).success ||
      Date.parse(lead.published) > Date.now()
    )
      throw Error(
        "Require one in-scope result with a publication date before reading",
      );

    ingest.control(run, "step", ingest.run(run).epoch);
    await ingest.drive(run, signal);
    const branch = ingest.branches(run)[0];
    expect(branch.requests).toBe(2);
    expect(branch.state.credits).toBe(0);
    expect(branch.state.fetched).toBe(1);
    const documents = ingest.documents(run);
    expect(documents.length).toBe(1);
    const page = datedPage.safeParse(ingest.detail(documents[0].id));
    if (!page.success)
      throw Error("Missing dated Context.dev page or provider receipt");
    const { receipt, observed, dated, hash } = page.data;
    if (
      receipt.requested !== lead.url ||
      page.data.url !== lead.url ||
      dated !== lead.published ||
      Date.parse(observed) < start ||
      Date.parse(observed) > Date.now()
    )
      throw Error("Page does not match this search and observation window");

    // Never put provider content, URLs or raw request identifiers in the report.
    writeFileSync(
      info.outputPath("context-receipt.json"),
      JSON.stringify({
        revision,
        provider: receipt.tool,
        connector: connectors.search.revision,
        requests: branch.requests,
        requestHash: createHash("sha256").update(receipt.request).digest("hex"),
        observed,
        dated,
        dateBasis: page.data.dateBasis,
        hash,
        coverage: "capped at one result",
        access: "keyless",
        paidCallsAllowed: 0,
        billing: "unverified",
      }),
      { mode: 0o600 },
    );
  } finally {
    store.db.close();
  }
});
