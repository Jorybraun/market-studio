import { initialPlan } from "./plans";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSource, type Plan } from "../../lib/ingest/plan";
import { collect, open } from "../../lib/ingest/collect";
import { readCompanyPage } from "../../lib/ingest/company";
import { isPublic, read, Skip } from "../../lib/ingest/net";
import { Ingest } from "../../lib/ingest/store";
import { Store } from "../../lib/store";

let server: Server,
  origin = "",
  requests = 0;
beforeAll(async () => {
  server = createServer((req, res) => {
    requests++;
    const path = new URL(req.url!, "http://fixture").pathname;
    if (path === "/robots.txt") {
      res.setHeader("Content-Type", "text/plain");
      return res.end(
        "User-agent: MarketStudio\nDisallow: /private\nCrawl-delay: 0\n",
      );
    }
    if (path === "/") {
      res.setHeader("Content-Type", "text/html");
      return res.end(
        "<title>Fixture advisory</title><p>We identify acquisition targets.</p>" +
          '<a href="/manual">Process</a><a href="/private">Private</a>' +
          '<a href="/large">Large</a><a href="https://elsewhere.example/">Outside</a>',
      );
    }
    if (path === "/redirect") {
      return res.writeHead(302, { Location: "/manual" }).end();
    }
    if (path === "/manual") {
      res.setHeader("Content-Type", "text/html");
      return res.end(
        "<title>Our process</title><p>Our analysts do the research and build target lists.</p>" +
          "<p>Fixture Advisory Ltd. Registered in England and Wales, company number 01234567.</p>",
      );
    }
    if (path === "/private") {
      res.setHeader("Content-Type", "text/html");
      return res.end("<p>This must never be fetched.</p>");
    }
    if (path === "/large") {
      res.setHeader("Content-Type", "text/plain");
      return res.end("x".repeat(2_100_000));
    }
    if (path === "/v1/search") {
      res.setHeader("Content-Type", "application/json");
      return res.end(
        JSON.stringify({
          results: [
            {
              url: origin + "/manual",
              title: "Fixture process",
              description: "Analysts build target lists.",
              published_at: "2026-01-02T00:00:00Z",
            },
          ],
        }),
      );
    }
    if (path === "/v1/web/scrape") {
      res.setHeader("Content-Type", "application/json");
      return res.end(
        JSON.stringify({
          url: origin + "/manual",
          markdown: {
            success: true,
            data: "Our analysts do the research and build target lists.",
          },
          metadata: { title: "Fixture process" },
          request_id: "fixture-request",
        }),
      );
    }
    res.statusCode = 404;
    res.end("missing");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  process.env.STUDIO_FIXTURE_ORIGIN = origin;
});
afterAll(async () => {
  delete process.env.STUDIO_FIXTURE_ORIGIN;
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("acquisition controls", () => {
  it("reads just the approved company page and robots, omitting contact details", async () => {
    const signal = AbortSignal.timeout(5000);
    const before = requests;
    for (const address of [
      "https://127.0.0.1",
      "http://firm.example",
      "https://firm.local",
      "https://user@firm.example",
      "https://firm.example:9443",
      "https://firm.example/?id=x",
      "https://firm.example/#team",
    ])
      await expect(readCompanyPage(address, signal)).rejects.toThrow(
        /public HTTPS/,
      );
    expect(requests).toBe(before);
    await expect(readCompanyPage(origin + "/private", signal)).rejects.toThrow(
      /robots.txt/,
    );
    expect(requests).toBe(before + 1);
    await expect(readCompanyPage(origin + "/redirect", signal)).rejects.toThrow(
      /redirected/,
    );
    expect(requests).toBe(before + 3);
    await expect(readCompanyPage(origin + "/missing", signal)).rejects.toThrow(
      /404/,
    );
    await expect(readCompanyPage(origin + "/manual", signal)).resolves.toEqual({
      site: origin + "/manual",
      description: "Our analysts do the research and build target lists.",
    });
    expect(requests).toBe(before + 7);
  });
  it("ingest_paid_unknown_never_repeats_the_call", async () => {
    const plan = fixturePlan(),
      source = newSource("monid", []);
    const before = requests;
    const step = await collect(
      source,
      {
        ...open(source),
        remote: { submitted: true, polls: 0 },
      },
      {
        plan,
        signal: AbortSignal.timeout(1000),
        reserve: () => {
          throw Error("unexpected request");
        },
        checkpoint: () => {
          throw Error("unexpected dispatch");
        },
      },
    );
    expect(step.state.status).toBe("failed");
    expect(step.state.issue).toMatch(/charge unknown/i);
    expect(requests).toBe(before);
  });

  it("blocks both paid routes during preview and start even with a source grant", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ingest-budget-"));
    const store = new Store(join(dir, "db")),
      ingest = new Ingest(store);
    try {
      const plan = fixturePlan(),
        search = plan.sources.find((s) => s.kind === "search")!;
      plan.sources = [{ ...search, account: true }, newSource("monid", [])];
      const allowed = plan.sources.map((s) => s.id);
      const before = requests;
      const preview = await ingest.preview(plan, allowed);
      expect(preview.every((row) => row.issue?.includes("zero-call"))).toBe(
        true,
      );
      expect(() =>
        ingest.start(ingest.save(plan, 0), allowed, false, crypto.randomUUID()),
      ).toThrow(/connected/);
      expect(requests).toBe(before);
    } finally {
      store.db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ingest_restart_resumes_after_last_committed_document", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ingest-restart-")),
      file = join(dir, "db");
    let store = new Store(file);
    try {
      const ingest = new Ingest(store),
        plan = fixturePlan();
      const site = plan.sources.find((s) => s.kind === "website")!;
      plan.sources = [site];
      const run = ingest.start(
        ingest.save(plan, 0),
        [site.id],
        true,
        crypto.randomUUID(),
      );
      await ingest.drive(run, AbortSignal.timeout(5000));
      const first = ingest.documents(run);
      expect(first).toHaveLength(1);
      expect(ingest.run(run).status).toBe("paused");
      const oldEpoch = ingest.run(run).epoch;
      ingest.control(run, "resume", oldEpoch);
      store.db.close();
      store = new Store(file);
      const resumed = new Ingest(store);
      expect(() => resumed.control(run, "stop", oldEpoch)).toThrow();
      const count = requests;
      await resumed.drive(run, AbortSignal.timeout(5000));
      expect(requests - count).toBe(2);
      expect(resumed.documents(run)[0]).toEqual(first[0]);
      expect(resumed.documents(run)[1].url).toBe(origin + "/manual");
      expect(resumed.run(run).status).toBe("partial");
    } finally {
      store.db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("ingest_rejects_private_and_rebound_addresses", async () => {
    expect(isPublic("127.0.0.1")).toBe(false);
    expect(isPublic("169.254.169.254")).toBe(false);
    expect(isPublic("10.0.0.1")).toBe(false);
    expect(isPublic("8.8.8.8")).toBe(true);
    const before = process.env.STUDIO_FIXTURE_ORIGIN;
    delete process.env.STUDIO_FIXTURE_ORIGIN;
    await expect(
      read("http://127.0.0.1:1234/", {
        accept: "text/plain",
        maxBytes: 100,
        signal: AbortSignal.timeout(1000),
        reserve: () => {},
      }),
    ).rejects.toBeInstanceOf(Skip);
    process.env.STUDIO_FIXTURE_ORIGIN = before;
  });

  it("ingest_honours_robots_redirects_and_byte_limits", async () => {
    const plan = fixturePlan(),
      site = plan.sources.find((s) => s.kind === "website")!,
      context = {
        plan,
        signal: AbortSignal.timeout(10_000),
        reserve: () => {},
        checkpoint: () => {},
      };
    let state = open(site);
    while (state.status === "open") {
      const step = await collect(site, state, context);
      state = step.state;
    }
    expect(state.done).toContain(origin + "/manual");
    expect(state.done).not.toContain(origin + "/private");
    expect(state.skipped["Blocked by robots.txt"]).toBe(1);
    expect(state.skipped["Larger than the size limit"]).toBe(1);
    expect(state.outside).toBeGreaterThan(0);
  });

  it("ingest_keeps_success_when_one_source_fails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ingest-")),
      store = new Store(join(dir, "workspace.sqlite")),
      ingest = new Ingest(store),
      plan = fixturePlan();
    try {
      const version = ingest.save(plan, 0),
        run = ingest.start(
          version,
          plan.sources.map((s) => s.id),
          false,
          crypto.randomUUID(),
        );
      await ingest.drive(run, AbortSignal.timeout(20_000));
      const result = ingest.runs().find((r) => r.id === run)!,
        docs = ingest.documents(run);
      expect(result.status).toBe("partial");
      expect(docs.length).toBeGreaterThan(0);
      expect(docs.some((d) => d.origin === "fixture")).toBe(true);
      expect(ingest.companies(run)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ number: "01234567" }),
        ]),
      );
      expect(
        result.branches.find((b) => b.source === "broken")?.state.status,
      ).toBe("failed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ingest_replay_makes_no_external_calls", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ingest-replay-")),
      store = new Store(join(dir, "workspace.sqlite")),
      ingest = new Ingest(store),
      plan = fixturePlan();
    try {
      const version = ingest.save(plan, 0),
        run = ingest.start(
          version,
          [plan.sources[0].id],
          false,
          crypto.randomUUID(),
        );
      await ingest.drive(run, AbortSignal.timeout(20_000));
      const count = requests,
        first = ingest.events(run, 0),
        second = ingest.events(run, 0);
      expect(second).toEqual(first);
      expect(requests).toBe(count);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function fixturePlan(): Plan {
  const plan = initialPlan(),
    search = plan.sources.find((s) => s.kind === "search")!,
    site = newSource("website", []);
  if (site.kind !== "website") throw Error("Expected website");
  return {
    ...plan,
    name: "Fixture acquisition",
    sources: [
      { ...search, queries: ["fixture targets"], results: 1, read: 1 },
      {
        ...site,
        seeds: [origin + "/"],
        pages: 10,
        depth: 1,
      },
      {
        ...site,
        id: "broken",
        seeds: [origin + "/missing-start"],
        pages: 1,
        depth: 0,
      },
    ],
  };
}
