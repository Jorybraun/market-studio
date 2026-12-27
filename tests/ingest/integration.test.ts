import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SignalWatch } from "../../lib/ingest/watch";
import { employerApproach } from "../../lib/ingest/approaches";
import { fixturePage, hiring } from "./watch-fixture";
import { beforeEach, expect, it } from "vitest";
import type { Collected } from "../../lib/ingest/collect";
import { employerResults } from "../../lib/ingest/employers";
import { marketPreset } from "../../lib/agents/source-planner/markets";
import { initialPlan, type Plan, type Source } from "../../lib/ingest/plan";
import { Ingest } from "../../lib/ingest/store";
import { Store } from "../../lib/store";

const published = "2020-02-03T04:05:06.000Z";
const advisory = "<p>Fixture Advisory Ltd. Company number 00123456.</p>";
const processPage = `<meta property="article:published_time" content="${published}">
  <p>We identify acquisition targets.</p>`;

let origin: string;
let database: string;
let ingest: Ingest;
const requests: string[] = [];
const searchCalls: string[] = [];
const pages = new Map<string, string>();

beforeEach(async () => {
  requests.length = 0;
  searchCalls.length = 0;
  pages.clear();
  pages.set("/advisory", advisory);
  pages.set("/process", processPage);
  const server = createServer(async (req, res) => {
    const path = req.url!;
    requests.push(path);
    if (path === "/robots.txt") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      return res.end("User-agent: *\nAllow: /\nDisallow: /blocked\n");
    }
    let key = path;
    if (path.startsWith("/v1/")) {
      let json = "";
      for await (const chunk of req) json += chunk;
      const input = JSON.parse(json);
      key = input.query ?? input.url;
      searchCalls.push(key);
    }
    const body = pages.get(key);
    res.writeHead(body === undefined ? 503 : 200, {
      "Content-Type": path.startsWith("/v1/")
        ? "application/json"
        : "text/html",
    });
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("Missing fixture port");
  origin = "http://127.0.0.1:" + address.port;
  const previous = process.env.STUDIO_FIXTURE_ORIGIN;
  process.env.STUDIO_FIXTURE_ORIGIN = origin;
  const dir = mkdtempSync(join(tmpdir(), "ingest-integration-"));
  database = join(dir, "workspace.sqlite");
  ingest = new Ingest(new Store(database));
  return async () => {
    ingest.s.db.close();
    rmSync(dir, { recursive: true, force: true });
    if (previous === undefined) delete process.env.STUDIO_FIXTURE_ORIGIN;
    else process.env.STUDIO_FIXTURE_ORIGIN = previous;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
});

it("preserves a failed watch read on redelivery without requesting the blocked page", async () => {
  const url = origin + "/blocked";
  writeFileSync(
    join(dirname(database), "company-events.jsonl"),
    JSON.stringify({ ...hiring, url }),
  );
  const watch = new SignalWatch(ingest);
  watch.command({ op: "monitor", enabled: true, revision: 0 });
  const signal = watch.snapshot().signals[0].id;
  const command = {
    op: "watchRead" as const,
    signal,
    url,
    allowed: ["posting"] as ["posting"],
  };
  const { read } = watch.allowRead(command);
  await ingest.drive(read!.run, new AbortController().signal);
  watch.command({ op: "retryWatch" });
  expect(watch.allowRead(command)).toMatchObject({
    read: { run: read!.run, status: "failed" },
    hold: expect.stringMatching(/Blocked by robots/),
  });
  expect(ingest.runs()).toHaveLength(1);
  expect(requests).toEqual(["/robots.txt"]);
});

function reopen() {
  ingest.s.db.close();
  ingest = new Ingest(new Store(database));
}

it("routes 20 deliveries to the same PIPEY fixture stage after one grant and a restart", async () => {
  const path = "/opening?id=43&utm_source=fixture";
  pages.set(path, fixturePage() + '<a href="/opening/more">Other jobs</a>');
  const url = origin + path;
  const file = join(dirname(database), "company-events.jsonl");
  let watch = new SignalWatch(ingest);
  let receipt: number | undefined;
  for (let i = 0; i < 20; i++) {
    writeFileSync(file, JSON.stringify({ ...hiring, url }) + " ".repeat(i));
    if (i === 0) watch.command({ op: "monitor", enabled: true, revision: 0 });
    else watch.command({ op: "retryWatch" });
    expect(watch.snapshot().signals).toHaveLength(1);
    const signal = watch.snapshot().signals[0].id;
    const command = {
      op: "watchRead" as const,
      signal,
      url,
      allowed: ["posting"] as ["posting"],
    };
    if (i === 0) {
      expect(watch.employer(signal).pending).toEqual({ url, fixture: true });
      expect(ingest.runs()).toEqual([]);
      expect(requests).toEqual([]);
      const { read } = watch.allowRead(command);
      expect(read?.status).toBe("running");
      expect(watch.allowRead(command).read).toEqual(read);
      reopen();
      watch = new SignalWatch(ingest);
      expect(watch.employer(signal).read).toEqual(read);
      await ingest.drive(read!.run, new AbortController().signal);
    }
    const { posting } = watch.allowRead(command);
    expect(posting).toMatchObject({ origin: "fixture", decision: "hold" });
    const { run, document, hash, title } = posting!;
    receipt ??= document;
    expect(document).toBe(receipt);
    const stage = employerApproach(ingest, {
      op: "approach",
      run,
      version: ingest.run(run).version,
      document,
      hash,
      employer: hiring.name,
      title,
      command: { action: "view" },
    });
    expect(stage.base.citation).toContain(hiring.quote);
    expect(stage.draft).toBeUndefined();
    expect(stage.id).toBeNull();
  }
  expect(ingest.versions()).toHaveLength(1);
  expect(ingest.runs()).toMatchObject([{ documents: 1, status: "complete" }]);
  expect(requests).toEqual(["/robots.txt", path]);
});

function site(
  id: string,
  ...paths: string[]
): Extract<Source, { kind: "website" }> {
  return {
    id,
    kind: "website",
    path: "/",
    depth: 0,
    pages: 5,
    seeds: paths.map((path) => origin + path),
  };
}

function save(...sources: Source[]) {
  const plan: Plan = {
    ...initialPlan(),
    name: "Fixture acquisition",
    sources,
    limits: { attempts: 1, paidCalls: 0 },
  };
  return ingest.save(plan, 0);
}

function drive(run: number) {
  return ingest.drive(run, AbortSignal.timeout(3000));
}

function pageRequests() {
  return requests.filter((path) => path !== "/robots.txt");
}

it("binds employer evidence to the original run and grants even after a market edit", async () => {
  const query = "London deployment engineers";
  const url = "https://jobs.ashbyhq.com/fictional/role";
  pages.set(query, JSON.stringify({ results: [{ url, title: "London FDE" }] }));
  pages.set(
    "/role",
    `<script type="application/ld+json">${JSON.stringify({
      "@type": "JobPosting",
      hiringOrganization: { name: "Fictional" },
      title: "London FDE",
      jobLocation: { address: { addressCountry: "GB" } },
      description: "Ship production code",
      datePosted: "2025-03-01",
    })}</script>`,
  );
  const config = initialPlan();
  config.sources = [
    {
      kind: "search",
      id: "find",
      queries: [query],
      results: 1,
      read: 0,
      exclude: [],
      account: false,
    },
    site("role", "/role"),
    site("unapproved", "/process"),
  ];
  const legacy = ingest.save(config, 0);
  const oldRun = ingest.start(legacy, ["find"], false, crypto.randomUUID());
  await drive(oldRun);
  config.brief.thesis = marketPreset("pipey")!.thesis;
  const version = ingest.save(config, 1);
  const run = ingest.start(
    version,
    ["find", "role"],
    false,
    crypto.randomUUID(),
  );
  await drive(run);
  config.brief.thesis = marketPreset("advisory")!.thesis;
  const next = ingest.save(config, 2);
  reopen();
  expect(employerResults(ingest, oldRun).employers).toEqual([]);
  const { employers, comparison } = employerResults(ingest, run, next);
  expect(employers).toMatchObject([
    {
      agentId: "find",
      kind: "search",
      employer: "fictional",
      coverage: "limited",
      sourceUrl: url,
    },
    {
      agentId: "role",
      kind: "posting",
      employer: "Fictional",
      coverage: "complete",
      sourceUrl: origin + "/role",
    },
  ]);
  for (const item of employers) {
    expect(item).toMatchObject({
      run,
      version,
      revision: 2,
      mode: "saved",
      origin: "fixture",
      decision: "hold",
      reason: expect.stringContaining("Fixture"),
    });
    expect(ingest.detail(item.document)).toMatchObject({
      hash: item.hash,
      observed: item.observed,
      url: item.sourceUrl,
    });
  }
  expect(comparison).toMatchObject({
    mode: "replay",
    version: next,
    revision: 3,
    employers: employers.map((row) => ({
      ...row,
      mode: "replay",
      evaluatedVersion: next,
    })),
  });
  expect(searchCalls).toEqual([query, query]);
  expect(requests).not.toContain("/process");
  expect(requests).toHaveLength(4);
  const unrelated = ingest.save({ ...config, name: "Other" }, 0);
  expect(() => employerResults(ingest, run, unrelated)).toThrow(
    /same workflow/,
  );
  ingest.s.db.exec(
    "drop trigger ingest_blobs_update; update ingest_blobs set body=x'00'",
  );
  expect(() => employerResults(ingest, run)).toThrow(/Altered job evidence/);
});

it("ingest_enforces_source_grants_before_dispatch", async () => {
  const publicSite = site("public", "/advisory");
  const restricted = site("restricted", "/process");
  expect(() => save(publicSite, publicSite)).toThrow(/Duplicate source/);
  const version = save(publicSite, restricted);
  for (const allowed of [[], ["unknown"]]) {
    expect(() =>
      ingest.start(version, allowed, false, crypto.randomUUID()),
    ).toThrow(/Allow at least one connected source/);
  }
  expect(ingest.runs()).toEqual([]);
  expect(requests).toEqual([]);

  const run = ingest.start(
    version,
    ["public", "public"],
    false,
    crypto.randomUUID(),
  );
  await drive(run);
  expect(ingest.run(run).status).toBe("partial");
  expect(ingest.branches(run)).toMatchObject([
    { source: "public", state: { status: "complete" } },
    { source: "restricted", requests: 0, state: { status: "not allowed" } },
  ]);
  expect(JSON.parse(ingest.events(run, 0)[0].detail).allowed).toEqual([
    "public",
  ]);
  expect(ingest.documents(run)).toMatchObject([
    { source: "public", origin: "fixture" },
  ]);
  expect(requests).toEqual(["/robots.txt", "/advisory"]);
});

it("ingest_restart_resumes_after_last_committed_document", async () => {
  const version = save(
    site("web", "/advisory", "/advisory#duplicate", "/process"),
  );
  const nonce = crypto.randomUUID();
  const run = ingest.start(version, ["web"], true, nonce);
  await drive(run);
  expect(ingest.run(run).status).toBe("paused");
  const [first] = ingest.documents(run);
  expect(first.url).toBe(origin + "/advisory");
  expect(ingest.branches(run)[0].state.queue).toEqual([
    { url: origin + "/process", depth: 0 },
  ]);

  reopen();
  expect(ingest.start(version, ["web"], true, nonce)).toBe(run);
  ingest.control(run, "resume", ingest.run(run).epoch);
  await drive(run);
  expect(ingest.runs()).toMatchObject([
    { id: run, status: "complete", documents: 2 },
  ]);
  expect(ingest.documents(run)).toMatchObject([
    first,
    { url: origin + "/process" },
  ]);
  expect(pageRequests()).toEqual(["/advisory", "/process"]);
  expect(
    ingest.events(run, 0).filter((e) => e.label === "Page saved"),
  ).toHaveLength(2);
});

it("ingest_keeps_success_when_one_source_fails and dates late evidence at retry", async () => {
  pages.delete("/process");
  const version = save(site("web", "/advisory"), site("late", "/process"));
  const run = ingest.start(
    version,
    ["web", "late"],
    false,
    crypto.randomUUID(),
  );
  await drive(run);
  expect(ingest.run(run).status).toBe("partial");
  expect(ingest.branches(run)).toMatchObject([
    { source: "web", state: { status: "complete" } },
    { source: "late", state: { status: "failed" } },
  ]);
  const [first] = ingest.documents(run);
  expect(first).toMatchObject({ source: "web", dated: null, dateBasis: null });
  const events = ingest.events(run, 0);

  // The acquisition store exposes timestamps. Check the persisted cutoff directly.
  const asOf = (cutoff: string) =>
    ingest.s.many(
      "select id from ingest_documents where run=? and observed<=? order by id",
      run,
      cutoff,
    );
  expect(asOf(first.observed)).toEqual([{ id: first.id }]);
  reopen();
  pages.set("/process", processPage);
  const beforeRetry = pageRequests().length;
  ingest.control(run, "retry", ingest.run(run).epoch);
  await drive(run);
  expect(pageRequests().slice(beforeRetry)).toEqual(["/process"]);
  expect(ingest.run(run).status).toBe("complete");
  reopen();
  const [original, late] = ingest.documents(run);
  expect(original).toEqual(first);
  expect(late).toMatchObject({
    source: "late",
    dated: published,
    dateBasis: "Published date on page",
    origin: "fixture",
  });
  expect(Date.parse(late.observed)).toBeGreaterThan(Date.parse(first.observed));
  expect(Date.parse(late.dated!)).toBeLessThan(Date.parse(first.observed));
  expect(ingest.detail(late.id).receipt).toMatchObject({
    requested: origin + "/process",
    status: 200,
  });
  expect(asOf(first.observed)).toEqual([{ id: first.id }]);
  const justBefore = new Date(Date.parse(late.observed) - 1).toISOString();
  expect(asOf(justBefore)).toEqual([{ id: first.id }]);
  expect(asOf(late.observed)).toEqual([{ id: first.id }, { id: late.id }]);
  expect(ingest.events(run, 0).slice(0, events.length)).toEqual(events);
});

it("keeps robots exclusions when a transient website failure recovers", async () => {
  const version = save(site("web", "/advisory", "/blocked", "/late"));
  const run = ingest.start(version, ["web"], false, crypto.randomUUID());
  await drive(run);
  expect(ingest.run(run).status).toBe("partial");
  expect(ingest.branches(run)[0].state.skipped).toEqual({
    "Blocked by robots.txt": 1,
    "Unavailable (HTTP 503)": 1,
  });
  reopen();
  pages.set("/late", processPage);
  ingest.control(run, "retry", ingest.run(run).epoch);
  await drive(run);
  expect(pageRequests()).toEqual(["/advisory", "/late", "/late"]);
  expect(ingest.run(run).status).toBe("partial");
  expect(ingest.branches(run)[0]).toMatchObject({
    requests: requests.length,
    state: {
      status: "limited",
      skipped: { "Blocked by robots.txt": 1 },
      issue: "1 × Blocked by robots.txt",
      fetched: 2,
      missed: [],
    },
  });
  expect(() => ingest.control(run, "retry", ingest.run(run).epoch)).toThrow(
    /Nothing/,
  );
});

it("does not reopen a website at its page limit for a missed page", async () => {
  const version = save({ ...site("web", "/late", "/advisory"), pages: 1 });
  const run = ingest.start(version, ["web"], false, crypto.randomUUID());
  await drive(run);
  expect(ingest.run(run).status).toBe("partial");
  expect(() => ingest.control(run, "retry", ingest.run(run).epoch)).toThrow(
    /Nothing/,
  );
});

async function capture(version: number) {
  const run = ingest.start(version, ["web"], false, crypto.randomUUID());
  await drive(run);
  const [row] = ingest.documents(run);
  return { run, detail: ingest.detail(row.id) };
}

it("ingest_replay_makes_no_external_calls and preserves earlier versions at the same URL", async () => {
  const version = save(site("web", "/advisory"));
  const { run, detail } = await capture(version);
  const journal = ingest.events(run, 0);
  expect(detail).toMatchObject({
    change: "new",
    raw: advisory,
    hash: createHash("sha256").update(advisory).digest("hex"),
  });
  const repeat = await capture(version);
  expect(repeat.detail.id).not.toBe(detail.id);
  expect(repeat.detail).toMatchObject({
    change: "unchanged",
    hash: detail.hash,
  });
  expect(ingest.s.one("select count(*) as n from ingest_blobs")).toEqual({
    n: 1,
  });

  const updated = advisory + "<p>New research service</p>";
  pages.set("/advisory", updated);
  const revision = await capture(version);
  expect(revision.detail).toMatchObject({ change: "changed", raw: updated });
  expect(revision.detail.hash).not.toBe(detail.hash);
  expect(ingest.s.one("select count(*) as n from ingest_blobs")).toEqual({
    n: 2,
  });

  reopen();
  const calls = requests.length;
  const changes = () => ingest.s.one("select total_changes() as n");
  const before = changes();
  expect(ingest.events(run, 0)).toEqual(journal);
  expect(ingest.detail(detail.id)).toEqual(detail);
  expect(ingest.companies(run)).toMatchObject([
    { number: "00123456", document: detail.id, observed: detail.observed },
  ]);
  expect(changes()).toEqual(before);
  expect(requests).toHaveLength(calls);
});

it("ingest_rejects_updates_and_deletes_of_persisted_evidence", async () => {
  const { run, detail } = await capture(save(site("web", "/advisory")));
  const journal = ingest.events(run, 0);
  reopen();
  const db = ingest.s.db;
  for (const [table, change] of [
    ["ingest_documents", "observed='1900-01-01'"],
    ["ingest_blobs", "body=x'00'"],
    ["ingest_companies", "number='99999999'"],
    ["ingest_journal", "detail='{}'"],
    ["ingest_versions", "config='{}'"],
  ]) {
    expect(() => db.exec(`update ${table} set ${change}`)).toThrow(
      /Immutable history/,
    );
    expect(() => db.exec(`delete from ${table}`)).toThrow(/Immutable history/);
  }
  reopen();
  expect(ingest.detail(detail.id)).toEqual(detail);
  expect(ingest.events(run, 0)).toEqual(journal);
});

it("ingest_reserve_rechecks_the_source_grant", () => {
  const version = save(
    site("web", "/advisory"),
    site("restricted", "/process"),
  );
  const run = ingest.start(version, ["web"], false, crypto.randomUUID());
  expect.soft(() => ingest.reserve(run, "restricted", 1)).toThrow();
  expect(ingest.branches(run)[1]).toMatchObject({
    requests: 0,
    state: { status: "not allowed" },
  });
});

it("ingest_rejects_replacement_of_bytes_at_a_pinned_digest", async () => {
  const { detail } = await capture(save(site("web", "/advisory")));
  expect
    .soft(() =>
      ingest.s.write(
        "insert or replace into ingest_blobs(hash, body) values (?, ?)",
        detail.hash,
        Buffer.from("replacement"),
      ),
    )
    .toThrow(/Immutable history/);
  reopen();
  expect(ingest.detail(detail.id).raw).toBe(advisory);
});

function startSearch(queries: string[], read: number, results = 1) {
  const version = save({
    id: "search",
    kind: "search",
    queries,
    results,
    read,
    account: false,
    exclude: [],
  });
  return ingest.start(version, ["search"], false, crypto.randomUUID());
}

function readable(url: string) {
  pages.set(
    url,
    JSON.stringify({
      url,
      metadata: { title: "Page title" },
      markdown: { success: true, data: "Fixture page text" },
    }),
  );
}

it("replays the original search result alongside a successful page read", async () => {
  const url = origin + "/advisory";
  const query = "fixture advisory";
  const result = { url, title: "Search title", description: "Fixture snippet" };
  pages.set(query, JSON.stringify({ results: [result] }));
  readable(url);
  const run = startSearch([query], 1);
  await drive(run);
  reopen();
  expect(ingest.run(run).status).toBe("complete");
  const docs = ingest.documents(run).map(({ id }) => ingest.detail(id));
  expect(docs).toMatchObject([
    { kind: "result", url, title: result.title, text: result.description },
    { kind: "page", url, title: "Page title", raw: "Fixture page text" },
  ]);
  expect(JSON.parse(docs[0].raw)).toMatchObject({ ...result, query });
  expect(docs[0].receipt).toEqual({ tool: "context.dev", query });
  expect(requests).toEqual(["/v1/search", "/v1/web/scrape"]);
});

it("retries only missed keyless queries and page reads after reopening", async () => {
  const first = origin + "/first";
  const late = origin + "/late";
  const extra = origin + "/extra";
  pages.set(
    "first query",
    JSON.stringify({
      results: [
        { url: first },
        { url: late, description: "First observation" },
      ],
    }),
  );
  readable(first);
  const run = startSearch(["first query", "late query"], 3, 2);
  await drive(run);
  expect(ingest.run(run).status).toBe("partial");
  expect(searchCalls).toEqual(["first query", "late query", first, late]);
  const before = ingest.documents(run);
  expect(before).toHaveLength(3);
  reopen();
  pages.set(
    "late query",
    JSON.stringify({ results: [{ url: first }, { url: extra }] }),
  );
  readable(late);
  readable(extra);
  ingest.control(run, "retry", ingest.run(run).epoch);
  reopen();
  await drive(run);
  expect(searchCalls.slice(4)).toEqual(["late query", late, extra]);
  expect(ingest.run(run).status).toBe("complete");
  expect(ingest.documents(run)).toMatchObject([
    ...before,
    { kind: "page", url: late },
    { kind: "result", url: extra },
    { kind: "page", url: extra },
  ]);
  expect(ingest.branches(run)[0]).toMatchObject({
    requests: 7,
    state: { fetched: 3, skipped: {}, done: [first, late, extra] },
  });
  expect(ingest.branches(run)[0].state.issue).toBeUndefined();
});

it("retries the failed page within its read slot and retains the unread limit", async () => {
  const late = origin + "/late";
  const unread = origin + "/unread";
  pages.set(
    "query",
    JSON.stringify({ results: [{ url: late }, { url: unread }] }),
  );
  const run = startSearch(["query"], 1, 2);
  await drive(run);
  readable(late);
  ingest.control(run, "retry", ingest.run(run).epoch);
  await drive(run);
  expect(searchCalls).toEqual(["query", late, late]);
  expect(ingest.run(run).status).toBe("partial");
  expect(ingest.branches(run)[0].state.issue).toMatch(/without reading/);
  expect(ingest.documents(run)).toMatchObject([
    { kind: "result", url: late },
    { kind: "result", url: unread },
    { kind: "page", url: late },
  ]);
  expect(() => ingest.control(run, "retry", ingest.run(run).epoch)).toThrow(
    /Nothing/,
  );
});

it("keeps the selected and queued snippets when a recovered query uses the last request", async () => {
  const run = startSearch(["late"], 1, 2);
  await drive(run);
  for (let n = 0; n < 2; n++) {
    ingest.control(run, "retry", ingest.run(run).epoch);
    await drive(run);
  }
  const results = ["/first", "/second"].map((path) => ({
    url: origin + path,
    description: path,
  }));
  pages.set("late", JSON.stringify({ results }));
  ingest.control(run, "retry", ingest.run(run).epoch);
  await drive(run);
  reopen();
  expect(searchCalls).toEqual(Array(4).fill("late"));
  expect(
    ingest.documents(run).map(({ id }) => ingest.detail(id)),
  ).toMatchObject(
    results.map(({ url, description }) => ({
      url,
      kind: "result",
      text: description,
      receipt: { unread: "Request limit reached" },
    })),
  );
  expect(ingest.branches(run)[0].state).toMatchObject({
    results: [],
    status: "limited",
  });
});

it("bounds repeated keyless retries by the original request limit", async () => {
  const run = startSearch(["missing"], 0);
  await drive(run);
  ingest.control(run, "retry", ingest.run(run).epoch);
  await drive(run);
  expect(searchCalls).toEqual(["missing", "missing"]);
  expect(ingest.branches(run)[0].requests).toBe(2);
  expect(() => ingest.control(run, "retry", ingest.run(run).epoch)).toThrow(
    /Nothing/,
  );
});

it("corpus_same_url_distinct_items keeps a page alongside the original result", () => {
  const version = save({
    id: "search",
    kind: "search",
    queries: ["fixture advisory"],
    results: 2,
    read: 1,
    account: false,
    exclude: [],
  });
  const run = ingest.start(version, ["search"], false, crypto.randomUUID());
  const result: Collected = {
    url: origin + "/advisory",
    kind: "result",
    title: "Fixture Advisory",
    publisher: "Fixture",
    text: "Fixture snippet",
    raw: Buffer.from("Fixture snippet"),
    receipt: { request: "query" },
    dated: null,
    dateBasis: null,
    companies: [],
  };
  const page: Collected = {
    ...result,
    kind: "page",
    text: "Fixture Advisory Ltd. Company number 00123456.",
    raw: Buffer.from(advisory),
    receipt: { request: "read" },
  };
  const [branch] = ingest.branches(run);
  ingest.commit(run, ingest.run(run).epoch, branch.source, {
    state: { ...branch.state, status: "complete" },
    documents: [result, result, page],
    label: "Fixture batch",
    detail: {},
  });
  reopen();
  const stored = ingest.documents(run).map(({ id }) => ingest.detail(id));
  expect(stored).toMatchObject([
    { kind: "result", raw: "Fixture snippet", receipt: result.receipt },
    { kind: "page", raw: advisory, receipt: page.receipt },
  ]);
});

it("migrates the legacy URL key without losing citations or guards", async () => {
  const sql = ingest.s.one<{ sql: string }>(
    "select sql from sqlite_schema where name='ingest_documents'",
  )!.sql;
  const legacy = sql.replace(
    "unique(run,source,url,kind)",
    "unique(run,source,url)",
  );
  expect(legacy).not.toEqual(sql);
  ingest.s.db.exec("drop table ingest_documents; " + legacy);
  const { run, detail } = await capture(save(site("web", "/advisory")));
  reopen();
  expect(ingest.detail(detail.id)).toEqual(detail);
  expect(ingest.companies(run)[0].document).toBe(detail.id);
  expect(ingest.s.one("pragma foreign_keys")).toEqual({ foreign_keys: 1 });
  expect(ingest.s.one("pragma foreign_key_check")).toBeUndefined();
  expect(
    ingest.s.one<{ sql: string }>(
      "select sql from sqlite_schema where name='ingest_documents'",
    )!.sql,
  ).toContain("unique(run,source,url,kind)");
  expect(() => ingest.s.db.exec("delete from ingest_documents")).toThrow(
    /Immutable history/,
  );
});
