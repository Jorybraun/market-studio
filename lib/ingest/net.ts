import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import { isUtf8 } from "node:buffer";
import { once } from "node:events";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";

export const agentName = "MarketStudio";
const agent = agentName + "/0.1 (single-operator research; honours robots.txt)";
const v4 = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  v4.addSubnet(net, bits);
const v6 = new BlockList();
for (const [net, bits] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  v6.addSubnet(net, bits, "ipv6");
const global6 = new BlockList();
global6.addSubnet("2000::", 3, "ipv6");
export function isPublic(address: string) {
  if (address.includes("%")) return false;
  const family = isIP(address);
  if (family === 4) return !v4.check(address);
  return (
    family === 6 && global6.check(address, "ipv6") && !v6.check(address, "ipv6")
  );
}
export class Skip extends Error {
  constructor(
    message: string,
    readonly transient = false,
    readonly wait?: number,
    readonly retry = false,
  ) {
    super(message);
  }
}
export class Budget extends Error {}
// The address is checked inside the connection's own lookup, so a second DNS answer cannot bypass it.
const guarded: LookupFunction = (host, options, done) =>
  dns.lookup(host, { all: true }, (error, found) => {
    if (error) return done(error, "", 0);
    if (
      !found.length ||
      found.some((a) => isIP(a.address) !== a.family || !isPublic(a.address))
    )
      return done(new Skip("Private or reserved address"), "", 0);
    if (options.all) done(null, found);
    else done(null, found[0].address, found[0].family);
  });
export function fixtureOrigin() {
  const value = process.env.STUDIO_FIXTURE_ORIGIN;
  // Only the transport unit suite uses a loopback HTTP server. Never turn
  // an old preview configuration into a real connector request.
  if (value && (process.env.NODE_ENV !== "test" || !process.env.VITEST))
    throw new Skip("Retired preview settings cannot access sources");
  return value && /^http:\/\/127\.0\.0\.1:\d+$/.test(value) ? value : undefined;
}
export type Reply = {
  url: string;
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  hops: string[];
};
export type Options = {
  accept: string;
  maxBytes: number;
  signal: AbortSignal;
  reserve: () => void | Promise<void>;
  redirect?: (url: URL) => Promise<void> | void;
  timeout?: number;
  body?: unknown;
  key?: string;
};
function validate(u: URL, fixture: string | undefined) {
  if (!/^https?:$/.test(u.protocol) || u.username || u.password)
    throw new Skip("Unsupported address");
  // Avoid a second interpretation of a scoped path by a decoding upstream.
  if (/%(?:2f|5c|25|00)/i.test(u.pathname)) throw new Skip("Ambiguous path");
  if (fixture) {
    if (u.origin !== fixture) throw new Skip("Outside the fixture origin");
    return;
  }
  if (u.port) throw new Skip("Unsupported address");
  if (isIP(u.hostname.replace(/^\[|\]$/g, "")))
    throw new Skip("Private or reserved address");
}
function accepted(
  headers: http.IncomingMessage["headersDistinct"],
  accept: string,
) {
  const types = headers["content-type"];
  if (types?.length !== 1) return false;
  const mime = types[0].split(";")[0].trim().toLowerCase();
  if (!mime) return false;
  return accept.split(",").some((entry) => {
    const expected = entry.split(";")[0].trim().toLowerCase();
    return (
      expected === mime ||
      expected === "*/*" ||
      (expected === "text/html" && mime === "application/xhtml+xml")
    );
  });
}
async function hop(
  u: URL,
  o: Options,
  signal: AbortSignal,
  fixture: string | undefined,
): Promise<Reply> {
  signal.throwIfAborted();
  await o.reserve();
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const fail = (e: unknown) =>
      reject(e instanceof Skip ? e : new Skip("Connection failed", true));
    const req = (u.protocol === "https:" ? https : http).request(
      u,
      {
        agent: false,
        method: o.body === undefined ? "GET" : "POST",
        lookup: fixture ? undefined : guarded,
        signal,
        headers: {
          "User-Agent": agent,
          Accept: o.accept,
          "Accept-Encoding": "gzip, br, deflate",
          ...(o.body !== undefined && { "Content-Type": "application/json" }),
          ...(o.key && !fixture && { Authorization: "Bearer " + o.key }),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("error", fail);
        const status = res.statusCode ?? 0;
        const refuse = (reason: string) => {
          reject(new Skip(reason));
          res.destroy();
        };
        if (Number(res.headers["content-length"]) > o.maxBytes)
          return refuse("Larger than the size limit");
        if (
          status >= 200 &&
          status < 300 &&
          status !== 204 &&
          !accepted(res.headersDistinct, o.accept)
        )
          return refuse("Unsupported content type");
        if ((res.headersDistinct.location?.length ?? 0) > 1)
          return refuse("Invalid redirect");
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > o.maxBytes) return refuse("Larger than the size limit");
          chunks.push(c);
        });
        res.on("end", () => {
          let body = Buffer.concat(chunks);
          const encoding = res.headers["content-encoding"]?.toLowerCase();
          const limit = { maxOutputLength: o.maxBytes };
          if (
            !body.length &&
            status === 200 &&
            encoding &&
            encoding !== "identity"
          )
            return reject(new Skip("Empty encoded response"));
          try {
            if (body.length && encoding === "gzip")
              body = gunzipSync(body, limit);
            else if (body.length && encoding === "br")
              body = brotliDecompressSync(body, limit);
            else if (body.length && encoding === "deflate")
              body = inflateSync(body, limit);
            else if (encoding && encoding !== "identity" && body.length)
              return reject(new Skip("Unsupported encoding"));
          } catch {
            return reject(new Skip("Invalid or oversized compressed response"));
          }
          resolve({
            url: u.href,
            status,
            headers: res.headers,
            body,
            hops: [],
          });
        });
      },
    );
    req.on("error", fail);
    req.end(o.body === undefined ? undefined : JSON.stringify(o.body));
  });
}
async function follow(u: URL, o: Options, signal: AbortSignal): Promise<Reply> {
  const fixture = fixtureOrigin();
  if (!fixture && process.env.STUDIO_FIXTURE_ORIGIN)
    throw new Skip("Invalid fixture origin");
  validate(u, fixture);
  if (o.key && !fixture && u.protocol !== "https:")
    throw new Skip("Credentials require HTTPS");
  const policy = u.pathname === "/robots.txt";
  u.hash = "";
  const hops: string[] = [];
  for (;;) {
    const res = await hop(u, o, signal, fixture);
    if (![301, 302, 303, 307, 308].includes(res.status)) {
      // The collector treats missing policies as empty. Never let a denial,
      // partial response or unhandled redirect become implicit permission.
      if (policy && res.status === 200) {
        if (!isUtf8(res.body) || res.body.includes(0))
          throw new Skip("Invalid robots.txt");
      } else if (
        policy &&
        ![404, 410, 429].includes(res.status) &&
        res.status < 500
      ) {
        throw new Skip("robots.txt unavailable");
      }
      return { ...res, hops };
    }
    if (!o.redirect || o.key || o.body !== undefined)
      throw new Skip("Unexpected redirect");
    if (hops.length >= 5) throw new Skip("Too many redirects");
    if (!res.headers.location || !URL.canParse(res.headers.location, u.href))
      throw new Skip("Invalid redirect");
    hops.push(u.href);
    const next = new URL(res.headers.location, u.href);
    next.hash = "";
    validate(next, fixture);
    if (
      (policy && u.origin !== next.origin) ||
      (u.protocol === "https:" && next.protocol !== "https:") ||
      hops.includes(next.href)
    )
      throw new Skip("Invalid redirect");
    await o.redirect(new URL(next));
    u = next;
  }
}
export async function read(address: string, o: Options): Promise<Reply> {
  o.signal.throwIfAborted();
  if (!URL.canParse(address)) throw new Skip("Unsupported address");
  const timeout = o.timeout ?? 15000;
  if (
    !Number.isSafeInteger(o.maxBytes) ||
    o.maxBytes <= 0 ||
    !Number.isSafeInteger(timeout) ||
    timeout <= 0 ||
    timeout > 2_147_483_647
  )
    throw new Skip("Invalid request limits");
  // One deadline covers DNS, the response streams and redirect policy checks.
  const signal = AbortSignal.any([o.signal, AbortSignal.timeout(timeout)]);
  const aborted = once(signal, "abort").then(() => {
    o.signal.throwIfAborted();
    throw new Skip("Timed out", true);
  });
  return Promise.race([follow(new URL(address), o, signal), aborted]);
}
export function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}
export async function readWithRetry(
  url: string,
  o: Options,
  attempts: number,
  pause: number,
) {
  if (
    !Number.isSafeInteger(attempts) ||
    attempts < 1 ||
    attempts > 3 ||
    !Number.isFinite(pause) ||
    pause < 0
  )
    throw new Skip("Invalid retry limits");
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await read(url, o);
      if (res.status === 429 || res.status >= 500) {
        const after = res.headers["retry-after"];
        const ms = !after
          ? undefined
          : /^\d+$/.test(after)
            ? Number(after) * 1000
            : Date.parse(after) - Date.now();
        throw new Skip("Unavailable (HTTP " + res.status + ")", true, ms);
      }
      return { res, attempt };
    } catch (e) {
      const delay =
        e instanceof Skip ? Math.max(e.wait ?? 0, pause * attempt) : 0;
      if (
        !(e instanceof Skip) ||
        !e.transient ||
        o.key ||
        attempt >= attempts ||
        !(delay <= 10000)
      )
        throw e;
      await wait(delay, o.signal);
    }
  }
}
