import { afterEach, expect, it, vi } from "vitest";
import {
  collect,
  open,
  requestLimit,
  type Context,
} from "../../lib/ingest/collect";
import * as net from "../../lib/ingest/net";
import { initialPlan, plan, type Source } from "../../lib/ingest/plan";
import { Ingest } from "../../lib/ingest/store";
import { Store } from "../../lib/store";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function context(source: Source): Context {
  return {
    plan: plan.parse({ ...initialPlan(), sources: [source] }),
    signal: new AbortController().signal,
    reserve: vi.fn(),
    checkpoint: vi.fn(),
  };
}

const bare = "https://advisory.example";
const www = "https://www.advisory.example";

function site(...hosts: string[]): Extract<Source, { kind: "website" }> {
  return {
    id: "site",
    kind: "website",
    seeds: hosts.map((host) => host + "/research"),
    path: "/research",
    pages: 5,
    depth: 1,
  };
}

function mockSite(body: string, redirect?: string) {
  vi.spyOn(net, "wait").mockResolvedValue(undefined);
  return vi
    .spyOn(net, "readWithRetry")
    .mockImplementation(async (url, options) => {
      const policy = url.endsWith("/robots.txt");
      if (!policy && redirect) {
        await options.redirect!(new URL(redirect));
        url = redirect;
      }
      return {
        attempt: 1,
        res: {
          url,
          status: 200,
          headers: { "content-type": policy ? "text/plain" : "text/html" },
          body: Buffer.from(policy ? "User-agent: *\nAllow: /" : body),
          hops: [],
        },
      };
    });
}

it("queues only links on explicitly granted hosts within the permitted path", async () => {
  mockSite(`<a href="${www}/research/team">Team</a>
    <a href="/research/process">Process</a><a href="/other">Other</a>`);
  const source = site(bare);
  const { state } = await collect(source, open(source), context(source));
  expect(state.queue).toEqual([{ url: bare + "/research/process", depth: 1 }]);
  expect(state.outside).toBe(2);
});

it("rejects a redirect from www to an ungranted bare host before reading its policy", async () => {
  const read = mockSite("Fictional research", bare + "/research");
  const source = site(www);
  const step = await collect(source, open(source), context(source));
  expect(step.documents).toEqual([]);
  expect(step.detail.reason).toBe("Outside the approved site");
  expect(read.mock.calls.map(([url]) => url)).toEqual([
    www + "/robots.txt",
    www + "/research",
  ]);
});

it("does not follow even a same-site redirect for an exact page grant", async () => {
  const read = mockSite("Fictional research", bare + "/research/other");
  const source: Source = {
    ...site(bare),
    exactPageOnly: true,
    pages: 1,
    depth: 0,
  };
  const step = await collect(source, open(source), context(source));
  expect(step.documents).toEqual([]);
  expect(step.detail.reason).toBe("Page redirected");
  expect(read.mock.calls.map(([url]) => url)).toEqual([
    bare + "/robots.txt",
    bare + "/research",
  ]);
});

it("allows the same redirect when both hosts are named", async () => {
  mockSite("Fictional research", bare + "/research");
  const source = site(www, bare);
  const step = await collect(source, open(source), context(source));
  expect(step.documents.map((doc) => doc.url)).toEqual([bare + "/research"]);
});

const registry: Source = {
  id: "register",
  kind: "registry",
  status: "active",
  sic: ["10110", "10120", "10130", "10200", "10310"],
  records: 901,
};

it("budgets every registry page per industry, including a partial last page", async () => {
  vi.stubEnv("COMPANIES_HOUSE_KEY", "fictional");
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (url) => {
      const query = new URL(String(url)).searchParams;
      const start = Number(query.get("start_index"));
      const size = Number(query.get("size"));
      const items = Array.from({ length: size }, (_, i) => ({
        company_number:
          query.get("sic_codes") + String(start + i).padStart(3, "0"),
      }));
      return Response.json({ hits: registry.records, items });
    });
  const store = new Store(":memory:");
  try {
    const ingest = new Ingest(store);
    const { plan, signal } = context(registry);
    plan.limits.attempts = 1;
    const run = ingest.start(
      ingest.save(plan, 0),
      [registry.id],
      false,
      crypto.randomUUID(),
    );
    await ingest.drive(run, signal);
    expect(ingest.runs()[0]).toMatchObject({
      status: "complete",
      documents: 4505,
      branches: [{ requests: 50, state: { sector: 5, fetched: 4505 } }],
    });
    expect(fetch).toHaveBeenCalledTimes(50);
    expect(requestLimit(plan, registry)).toBe(50);
  } finally {
    store.db.close();
  }
});

it("checks the remaining registry budget before dispatching a retry", async () => {
  vi.stubEnv("COMPANIES_HOUSE_KEY", "fictional");
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(
      new Response(null, { status: 503, headers: { "Retry-After": "0" } }),
    );
  const c = context(registry);
  c.plan.limits.attempts = 2;
  c.reserve = vi
    .fn()
    .mockReturnValueOnce(undefined)
    .mockImplementation(() => {
      throw new net.Budget("Request limit reached");
    });
  const step = await collect(registry, open(registry), c);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(step.label).toBe("Request limit reached");
  expect(requestLimit(c.plan, registry)).toBe(100);
});
