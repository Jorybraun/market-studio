import { initialPlan } from "./plans";
import dns from "node:dns";
import http from "node:http";
import type { AddressInfo, LookupFunction } from "node:net";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import { collect, open } from "../../lib/ingest/collect";
import {
  agentName,
  Budget,
  isPublic,
  read,
  readWithRetry,
  Skip,
  type Options,
} from "../../lib/ingest/net";
import { newSource } from "../../lib/ingest/plan";
import { robots } from "../../lib/ingest/robots";

const requests: string[] = [];
let respond: (url: string, res: http.ServerResponse) => void;
const server = http.createServer((req, res) => {
  requests.push(req.url!);
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  respond(req.url!, res);
});
let origin: string;
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
});
beforeEach(() => {
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", origin);
  vi.spyOn(dns, "lookup").mockImplementation(() => {
    throw new Error("Unexpected DNS lookup in offline test");
  });
  requests.length = 0;
  respond = (_, res) => res.end("ok");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function options(overrides: Partial<Options> = {}): Options {
  return {
    accept: "text/plain",
    maxBytes: 128,
    reserve: vi.fn(),
    signal: new AbortController().signal,
    ...overrides,
  };
}

it("ingest_rejects_private_and_rebound_addresses", async () => {
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", undefined);
  for (const ip of [
    "0.0.0.0",
    "100.64.0.1",
    "172.31.0.2",
    "169.254.169.254",
    "192.0.2.1",
    "198.18.1.1",
    "224.0.0.1",
    "::1",
    "fc00::1",
    "fe80::2",
    "::ffff:127.0.0.1",
    "2002:7f00:1::",
    "2001:db8::1",
    "3fff::1",
  ])
    expect(isPublic(ip), ip).toBe(false);
  expect(isPublic("2606:4700:4700::1111")).toBe(true);

  // Capture the actual connection lookup without opening a socket or resolving a host.
  const request = vi.spyOn(http, "request").mockImplementation(() => {
    throw new Skip("Offline");
  });
  const o = options();
  for (const url of [
    "http://2130706433",
    "http://[::1]",
    "file:///blocked",
    "http://user@site.test",
    "http://site.test:8000",
    "invalid",
  ])
    await expect(read(url, o)).rejects.toBeInstanceOf(Skip);
  expect(o.reserve).not.toHaveBeenCalled();
  await expect(read("http://site.test", o)).rejects.toThrow("Offline");
  const connection = request.mock.calls[0][1] as http.RequestOptions;
  expect(connection.agent).toBe(false);
  const publicIP = { address: "8.8.8.8", family: 4 };
  const privateIP = { address: "10.1.1.1", family: 4 };
  const resolver: { lookup: LookupFunction } = dns;
  for (const answers of [[publicIP], [privateIP], [publicIP, privateIP], []]) {
    vi.spyOn(resolver, "lookup").mockImplementationOnce((_, opts, done) => {
      expect(opts.all).toBe(true);
      done(null, answers);
    });
    const callback = vi.fn();
    connection.lookup!("site.test", { all: true }, callback);
    if (answers.length === 1 && answers[0] === publicIP)
      expect(callback).toHaveBeenCalledWith(null, answers);
    else expect(callback).toHaveBeenCalledWith(expect.any(Skip), "", 0);
  }
});

it("ingest_honours_robots_redirects_and_byte_limits", async () => {
  respond = (path, res) => {
    if (path === "/robots.txt")
      res.writeHead(302, { location: "/policy" }).end();
    else if (path === "/policy") res.end("User-agent: *\nDisallow: /hidden");
    else res.writeHead(307, { location: "/%68idden#part" }).end();
  };
  const plan = initialPlan();
  const site = newSource("website", []);
  if (site.kind !== "website") throw Error("Expected website");
  site.seeds = [origin + "/start"];
  plan.sources = [site];
  const reserve = vi.fn();
  const step = await collect(site, open(site), {
    plan,
    signal: AbortSignal.timeout(3000),
    reserve,
    checkpoint: vi.fn(),
  });
  expect(step.documents).toHaveLength(0);
  expect(step.state.skipped).toEqual({ "Blocked by robots.txt": 1 });
  expect(requests).toEqual(["/robots.txt", "/policy", "/start"]);
  expect(reserve).toHaveBeenCalledTimes(3);

  respond = (_, res) => {
    res.write("a".repeat(100));
    res.end("b".repeat(29));
  };
  await expect(read(origin, options())).rejects.toThrow(
    "Larger than the size limit",
  );
});

it("applies merged groups, precedence, delays and literal encoded wildcard characters", () => {
  const policy = robots(
    [
      "User-agent: *",
      "Disallow: /",
      "User-Agent: other",
      "User-Agent: marketstudio",
      "Crawl-delay: 3.5",
      "Crawl-delay: 0",
      "Disallow: /closed # note",
      "Allow: /closed/open$",
      "Disallow: /closed/open$",
      "User-agent: MarketStudio",
      "Disallow: /x/*?copy=*$",
      "Disallow: /café",
      "Disallow: /literal%2A",
      "Disallow: /price%24",
      "Crawl-delay: 2",
    ].join("\r\n"),
    agentName,
  );
  expect(policy.delay).toBe(3.5);
  for (const path of ["/", "/closed/open", "/literalX", "/price", "/x/a"])
    expect(policy.allows(path), path).toBe(true);
  for (const path of [
    "/closed/open?x",
    "/%63losed",
    "/x/a?copy=1",
    "/caf%c3%a9",
    "/literal*more",
    "/price$more",
  ])
    expect(policy.allows(path), path).toBe(false);
  expect(robots("é".repeat(256001), agentName).allows("/")).toBe(false);
});

it("reports a private robots address instead of hiding it", async () => {
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", "");
  const resolver: { lookup: LookupFunction } = dns;
  vi.spyOn(resolver, "lookup").mockImplementation((_, opts, done) => {
    expect(opts.all).toBe(true);
    done(null, [{ address: "198.18.0.53", family: 4 }]);
  });
  const plan = initialPlan();
  const site = newSource("website", []);
  if (site.kind !== "website") throw Error("Expected website");
  site.seeds = ["https://jobs.example.test/role"];
  plan.sources = [site];
  const step = await collect(site, open(site), {
    plan,
    signal: AbortSignal.timeout(3000),
    reserve: vi.fn(),
    checkpoint: vi.fn(),
  });
  expect(step.documents).toHaveLength(0);
  expect(step.detail).toMatchObject({ reason: "Private or reserved address" });
  expect(step.state.skipped).toEqual({ "Private or reserved address": 1 });
  expect(step.state.missed).toEqual([
    {
      url: "https://jobs.example.test/role",
      depth: 0,
      reason: "Private or reserved address",
    },
  ]);
});

it("records an invalid robots file as missed work", async () => {
  respond = (path, res) => {
    if (path === "/robots.txt") res.end(Buffer.from([0xff, 0xfe]));
    else res.end("A saved page");
  };
  const plan = initialPlan();
  const site = newSource("website", []);
  if (site.kind !== "website") throw Error("Expected website");
  site.seeds = [origin + "/role"];
  plan.sources = [site];
  const step = await collect(site, open(site), {
    plan,
    signal: AbortSignal.timeout(3000),
    reserve: vi.fn(),
    checkpoint: vi.fn(),
  });
  expect(step.documents).toHaveLength(0);
  expect(step.detail).toMatchObject({ reason: "Invalid robots.txt" });
  expect(step.state.missed).toEqual([
    { url: origin + "/role", depth: 0, reason: "Invalid robots.txt" },
  ]);
});

it("denies ambiguous policy responses and permits a missing policy", async () => {
  for (const status of [206, 302, 304, 401, 403, 429, 503]) {
    respond = (_, res) => res.writeHead(status).end();
    await expect(
      readWithRetry(origin + "/robots.txt", options(), 1, 0),
    ).rejects.toBeInstanceOf(Skip);
  }
  respond = (_, res) => res.end(Buffer.from([0xff, 0xfe]));
  await expect(read(origin + "/robots.txt", options())).rejects.toThrow(
    "Invalid robots.txt",
  );
  respond = (_, res) => res.writeHead(404).end();
  await expect(read(origin + "/robots.txt", options())).resolves.toMatchObject({
    status: 404,
  });
});

it("rejects unsafe redirects before the scope hook or a second reservation", async () => {
  const redirect = vi.fn();
  for (const location of [
    "https://outside.test/robots.txt",
    "file:///etc",
    "/same",
    "/path/%2fsecret",
    "/path/%255csecret",
    origin.replace("://", "://user@"),
  ]) {
    respond = (_, res) => res.writeHead(302, { location }).end();
    const o = options({ redirect });
    await expect(read(origin + "/same", o)).rejects.toBeInstanceOf(Skip);
    expect(o.reserve).toHaveBeenCalledTimes(1);
  }
  expect(redirect).not.toHaveBeenCalled();
  expect(requests.every((url) => url === "/same")).toBe(true);
});

it("enforces a five-redirect cap and never redirects a submission", async () => {
  respond = (_, res) =>
    res.writeHead(302, { location: "/" + requests.length }).end();
  const redirect = vi.fn();
  await expect(read(origin, options({ redirect }))).rejects.toThrow(
    "Too many redirects",
  );
  expect(redirect).toHaveBeenCalledTimes(5);
  expect(requests).toEqual(["/", "/1", "/2", "/3", "/4", "/5"]);
  await expect(read(origin, options({ redirect, body: {} }))).rejects.toThrow(
    "Unexpected redirect",
  );
  expect(requests).toHaveLength(7);
});

it("times out even inside a redirect hook and honors cancellation before dispatch", async () => {
  respond = (_, res) => res.writeHead(302, { location: "/next" }).end();
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
  const redirect = () => {
    deadline.abort();
    return new Promise<void>(() => {});
  };
  await expect(
    read(origin, options({ redirect, timeout: 100 })),
  ).rejects.toMatchObject({
    message: "Timed out",
    transient: true,
  });
  const abort = new AbortController();
  const o = options({
    signal: abort.signal,
    reserve: () => abort.abort(new Error("stopped")),
  });
  await expect(read(origin, o)).rejects.toThrow("stopped");
  expect(requests).toEqual(["/"]);
});

it("rejects invalid limits before reserving and avoids repeating keyed requests", async () => {
  const o = options();
  await expect(read(origin, { ...o, maxBytes: NaN })).rejects.toBeInstanceOf(
    Skip,
  );
  await expect(read(origin, { ...o, timeout: 0 })).rejects.toBeInstanceOf(Skip);
  await expect(readWithRetry(origin, o, Infinity, 0)).rejects.toBeInstanceOf(
    Skip,
  );
  expect(o.reserve).not.toHaveBeenCalled();
  respond = (_, res) => res.writeHead(503).end();
  await expect(
    readWithRetry(origin, { ...o, key: "fixture" }, 3, 0),
  ).rejects.toThrow("Unavailable");
  expect(requests).toEqual(["/"]);
});

it("bounds decoding, rejects unsupported media and accepts a body at the cap", async () => {
  for (const [encoding, compress] of [
    ["gzip", gzipSync],
    ["br", brotliCompressSync],
    ["deflate", deflateSync],
  ] as const) {
    respond = (url, res) =>
      res
        .writeHead(200, { "Content-Encoding": encoding })
        .end(compress("a".repeat(url === "/" ? 128 : 4096)));
    expect((await read(origin, options())).body.length).toBe(128);
    await expect(read(origin + "/large", options())).rejects.toThrow(
      "oversized",
    );
  }
  respond = (_, res) =>
    res.writeHead(200, { "Content-Type": "text/plain-fake" }).end("bad");
  await expect(read(origin, options())).rejects.toThrow("content type");
  respond = (_, res) =>
    res.writeHead(200, { "Content-Encoding": "unknown" }).end("bad");
  await expect(read(origin, options())).rejects.toThrow("Unsupported encoding");
});

it("reserves every retry and redirect, and stops at budget or long Retry-After", async () => {
  respond = (url, res) => {
    if (requests.length === 1) res.writeHead(503).end();
    else if (url === "/") res.writeHead(301, { location: "/next#frag" }).end();
    else res.end("ok");
  };
  const o = options({ redirect: vi.fn() });
  const result = await readWithRetry(origin, o, 2, 0);
  expect(result).toMatchObject({
    attempt: 2,
    res: { url: origin + "/next", hops: [origin + "/"] },
  });
  expect(o.reserve).toHaveBeenCalledTimes(3);
  const reserve = vi
    .fn()
    .mockImplementationOnce(() => {})
    .mockImplementation(() => {
      throw new Budget();
    });
  await expect(
    readWithRetry(origin, { ...o, reserve }, 3, 0),
  ).rejects.toBeInstanceOf(Budget);
  respond = (_, res) => res.writeHead(429, { "Retry-After": "60" }).end();
  await expect(readWithRetry(origin, o, 3, 0)).rejects.toMatchObject({
    wait: 60000,
  });
  expect(requests).toEqual(["/", "/", "/next", "/", "/"]);
});
