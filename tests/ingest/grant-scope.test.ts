import { afterEach, expect, it, vi } from "vitest";
import { collect, open, type Context } from "../../lib/ingest/collect";
import * as net from "../../lib/ingest/net";
import { initialPlan, plan, type Source } from "../../lib/ingest/plan";

afterEach(() => {
  vi.restoreAllMocks();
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

function site(...hosts: string[]): Source {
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

it("allows the same redirect when both hosts are named", async () => {
  mockSite("Fictional research", bare + "/research");
  const source = site(www, bare);
  const step = await collect(source, open(source), context(source));
  expect(step.documents.map((doc) => doc.url)).toEqual([bare + "/research"]);
});
