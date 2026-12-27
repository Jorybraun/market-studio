import { z } from "zod";
import { industries, type Market } from "../contracts";
import { search as registrySearch } from "../source";
import { companyNumbers, decode, html, tidy } from "./extract";
import {
  agentName,
  Budget,
  fixtureOrigin,
  read,
  readWithRetry,
  Skip,
  wait,
  type Options,
} from "./net";
import {
  searchQueries,
  webUrl,
  withinPath,
  type Company,
  type Lead,
  type Plan,
  type Source,
  type State,
} from "./plan";
import { robots } from "./robots";
import { publicIndex } from "./vacancies";

export type Collected = {
  kind: "page" | "result" | "record";
  url: string;
  title: string;
  publisher: string;
  dated: string | null;
  dateBasis: string | null;
  text: string;
  raw: Buffer;
  receipt: Record<string, unknown>;
  companies: Omit<Company, "document" | "observed" | "url">[];
};
export type Step = {
  state: State;
  documents: Collected[];
  label: string;
  detail: Record<string, unknown>;
};
export type Context = {
  exactPageOnly?: boolean;
  plan: Plan;
  signal: AbortSignal;
  reserve: () => void;
  // Called before a paid request leaves, so a crash can never cause a second charge.
  checkpoint: (state: State) => void;
};
const pageBytes = 2_000_000;
const pace = () => (fixtureOrigin() ? 40 : 1000);
export { requestLimit } from "./plan";
export function open(s: Source): State {
  return {
    status: "open",
    queue:
      s.kind === "website"
        ? s.seeds.map((url) => ({ url: clean(new URL(url)), depth: 0 }))
        : [],
    seen: s.kind === "website" ? s.seeds.map((u) => clean(new URL(u))) : [],
    done: [],
    missed: [],
    skipped: {},
    robots: {},
    outside: 0,
    deeper: 0,
    fetched: 0,
    cursor: 0,
    sector: 0,
  };
}
export function readiness(s: Source): string | undefined {
  if (s.kind === "monid" || (s.kind === "search" && s.account))
    return "Paid sources disabled: this workflow has a zero-call budget";
  if (s.kind === "registry" && !process.env.COMPANIES_HOUSE_KEY)
    return "Add COMPANIES_HOUSE_KEY on the server";
}
function clean(u: URL) {
  u.hash = "";
  for (const k of [...u.searchParams.keys()])
    if (/^(?:utm_|gclid|fbclid)/i.test(k)) u.searchParams.delete(k);
  return u.href;
}
const bump = (state: State, reason: string) =>
  (state.skipped[reason] = (state.skipped[reason] ?? 0) + 1);
function settle(state: State) {
  const gaps = Object.entries(state.skipped)
    .map(([k, v]) => v + " × " + k)
    .join("; ");
  const notes = [
    state.issue,
    gaps,
    state.deeper ? state.deeper + " links past the depth limit" : "",
  ].filter(Boolean);
  state.status = notes.length ? "limited" : "complete";
  state.issue = notes.join(". ") || undefined;
}
function fail(state: State, issue: string) {
  state.status = "failed";
  state.issue = issue;
}

type Site = Extract<Source, { kind: "website" }>;
function scope(s: Site) {
  const hosts = new Set(s.seeds.map((seed) => new URL(seed).host));
  return (u: URL) =>
    /^https?:$/.test(u.protocol) && hosts.has(u.host) && withinPath(u, s.path);
}
async function website(s: Site, state: State, c: Context): Promise<Step> {
  const inside = scope(s);
  const next = state.queue.shift()!;
  const options = (accept: string): Options => ({
    accept,
    maxBytes: pageBytes,
    signal: c.signal,
    reserve: c.reserve,
  });
  let delay = pace();
  async function permitted(u: URL) {
    if (!inside(u)) throw new Skip("Outside the approved site");
    if (state.robots[u.origin] === undefined) {
      const { res } = await readWithRetry(
        u.origin + "/robots.txt",
        {
          ...options("text/plain"),
          maxBytes: 512000,
          redirect: (t) => {
            if (c.exactPageOnly) throw new Skip("robots.txt redirected");
            if (t.origin !== u.origin || !inside(t))
              throw new Skip("robots.txt unavailable");
          },
        },
        c.plan.limits.attempts,
        500,
      ).catch((e) => {
        if (c.signal.aborted || e instanceof Budget) throw e;
        throw new Skip("robots.txt unavailable");
      });
      if (
        res.status !== 404 &&
        res.status !== 410 &&
        (res.status < 200 || res.status >= 300)
      )
        throw new Skip("robots.txt unavailable");
      state.robots[u.origin] =
        res.status >= 200 && res.status < 300 ? res.body.toString("utf8") : "";
    }
    const rules = robots(state.robots[u.origin], agentName);
    if (!rules.allows(u.pathname + u.search))
      throw new Skip("Blocked by robots.txt");
    if (rules.delay > 30)
      throw new Skip("Site asks for a longer delay than supported");
    delay = Math.max(delay, rules.delay * 1000);
  }
  try {
    const u = new URL(next.url);
    const index =
      u.origin === "https://hire-pipe.com" && u.pathname === "/api/v1/jobs";
    if (
      index &&
      (!c.plan.brief.thesis ||
        s.pages !== 1 ||
        s.depth !== 0 ||
        s.seeds.length !== 1 ||
        s.seeds[0] !== next.url ||
        !/^\?location=[A-Za-z+]{2,40}&limit=(?:[1-9]|1\d|2[0-5])$/.test(
          u.search,
        ))
    )
      throw new Skip(
        "Use one explicit PIPEY jobs page with location and limit (1–25), depth zero",
      );
    await permitted(u);
    await wait(delay, c.signal);
    const { res, attempt } = await readWithRetry(
      next.url,
      {
        ...options(index ? "application/json" : "text/html, text/plain;q=0.8"),
        redirect: async (target) => {
          if (index || c.exactPageOnly) throw new Skip("Page redirected");
          await permitted(target);
          await wait(delay, c.signal);
        },
      },
      c.plan.limits.attempts,
      delay,
    );
    if (res.status !== 200) throw new Skip("HTTP " + res.status);
    const type = res.headers["content-type"] ?? "";
    if (index) {
      let page;
      try {
        page = publicIndex(res.body.toString("utf8"));
        if (page.roles.length > Number(u.searchParams.get("limit")))
          throw Error();
      } catch {
        throw new Skip("Invalid PIPEY index page");
      }
      state.done.push(next.url);
      state.fetched++;
      state.issue =
        "Index leads only: " +
        page.roles.length +
        " of " +
        page.total +
        " listings; " +
        page.unavailable +
        " boards unavailable";
      return {
        state,
        documents: [
          {
            kind: "record",
            url: next.url,
            title: "PIPEY job index",
            publisher: u.hostname,
            dated: page.checkedAt,
            dateBasis: "Index checked at",
            text: page.roles
              .map((r) => [r.employer, r.title, r.location, r.url].join(" · "))
              .join("\n"),
            raw: res.body,
            companies: [],
            receipt: {
              requested: next.url,
              status: res.status,
              contentType: type,
              attempt,
              bytes: res.body.length,
              total: page.total,
              unavailable: page.unavailable,
            },
          },
        ],
        label: "Job index saved",
        detail: { url: next.url, leads: page.roles.length },
      };
    }
    if (!/^(?:text\/html|application\/xhtml\+xml|text\/plain)\b/i.test(type))
      throw new Skip("Not a text page");
    const url = clean(new URL(res.url));
    if (state.done.includes(url))
      return {
        state,
        documents: [],
        label: "Already collected",
        detail: { url },
      };
    const body = decode(res.body, type);
    const page = /^text\/plain/i.test(type)
      ? {
          text: tidy(body),
          title: url,
          publisher: new URL(url).hostname,
          published: null,
          links: [],
        }
      : html(body, url);
    state.done.push(url);
    if (!state.seen.includes(url)) state.seen.push(url);
    state.queue = state.queue.filter((q) => q.url !== url);
    state.fetched++;
    const words = c.plan.brief.clues.join(" ").toLowerCase();
    const found: { url: string; depth: number; rank: number }[] = [];
    for (const link of page.links) {
      const target = webUrl(link.url);
      if (!target) continue;
      if (!inside(target)) {
        state.outside++;
        continue;
      }
      if (
        /\.(?:pdf|jpe?g|png|gif|svg|webp|zip|docx?|xlsx?|pptx?|mp[34]|css|js|xml|ico)$/i.test(
          target.pathname,
        )
      )
        continue;
      const address = clean(target);
      if (state.seen.includes(address)) continue;
      if (state.seen.length >= 1000) {
        state.skipped["Link limit reached"] = 1;
        break;
      }
      state.seen.push(address);
      if (next.depth >= s.depth) {
        state.deeper++;
        continue;
      }
      const label = (link.label + " " + target.pathname).toLowerCase();
      found.push({
        url: address,
        depth: next.depth + 1,
        rank: (label.match(/[\p{L}]{4,}/gu) ?? []).some((w) =>
          words.includes(w),
        )
          ? 0
          : 1,
      });
    }
    state.queue.push(
      ...found
        .sort((a, b) => a.rank - b.rank)
        .map(({ url, depth }) => ({ url, depth })),
    );
    const document: Collected = {
      kind: "page",
      url,
      title: page.title || url,
      publisher: page.publisher,
      dated: page.published,
      dateBasis: page.published ? "Published date on page" : null,
      text: page.text,
      raw: res.body,
      receipt: {
        requested: next.url,
        redirects: res.hops,
        status: res.status,
        contentType: type,
        bytes: res.body.length,
        attempt,
        etag: res.headers.etag,
        lastModified: res.headers["last-modified"],
      },
      companies: printed(page.text, page.publisher),
    };
    return {
      state,
      documents: [document],
      label: "Page saved",
      detail: { url, bytes: res.body.length, found: found.length },
    };
  } catch (e) {
    if (!(e instanceof Skip)) throw e;
    bump(state, e.message);
    if (e.transient || e.message === "robots.txt unavailable")
      state.missed.push({ ...next, reason: e.message });
    return {
      state,
      documents: [],
      label: "Page skipped",
      detail: { url: next.url, reason: e.message },
    };
  } finally {
    if (state.fetched >= s.pages && state.queue.length) {
      state.issue =
        s.pages + " page limit reached with " + state.queue.length + " left";
      settle(state);
    } else if (!state.queue.length) {
      if (state.fetched) settle(state);
      else fail(state, Object.keys(state.skipped).join("; ") || "No pages");
    }
  }
}
const printed = (text: string, publisher: string) =>
  companyNumbers(text).map(({ number, excerpt }) => ({
    number,
    name: publisher,
    basis: "number on page" as const,
    status: "",
    sic: "",
    region: "",
    excerpt,
  }));

const found = z.object({
  results: z.array(
    z.object({
      url: z.string(),
      title: z.string().nullish(),
      description: z.string().nullish(),
      published_at: z.string().nullish(),
    }),
  ),
  key_metadata: z.object({ credits_consumed: z.number() }).optional(),
});
const scraped = z.object({
  url: z.string(),
  markdown: z.object({
    success: z.boolean().nullable(),
    data: z.string().nullable(),
  }),
  metadata: z.object({ title: z.string().nullish() }).nullish(),
  request_id: z.string().optional(),
  key_metadata: z.object({ credits_consumed: z.number() }).optional(),
});
async function search(
  s: Extract<Source, { kind: "search" }>,
  state: State,
  c: Context,
): Promise<Step> {
  const base = fixtureOrigin() ?? "https://api.context.dev";
  const queries = searchQueries(c.plan, s);
  const post = async (path: string, body: object, attempts: number) => {
    const { res, attempt } = await readWithRetry(
      base + "/v1/" + path,
      {
        accept: "application/json",
        maxBytes: 4_000_000,
        signal: c.signal,
        reserve: c.reserve,
        timeout: 60000,
        body,
        key: s.account ? process.env.CONTEXT_DEV_API_KEY : undefined,
      },
      attempts,
      2000,
    );
    if (res.status !== 200)
      throw new Skip(
        res.status === 401 || res.status === 403
          ? "context.dev refused access"
          : "context.dev returned HTTP " + res.status,
      );
    let data: unknown;
    try {
      data = JSON.parse(res.body.toString("utf8"));
    } catch {
      throw new Skip("Unexpected context.dev response");
    }
    return { data, attempt };
  };
  const excluded = (host: string) =>
    s.exclude.some((d) => host === d || host.endsWith("." + d));
  const spent = (v?: { credits_consumed: number }) => {
    state.credits = (state.credits ?? 0) + (v?.credits_consumed ?? 0);
  };
  state.results ??= [];
  // A key may be billed per call, so keyed requests are not repeated automatically.
  const attempts = s.account ? 1 : c.plan.limits.attempts;
  const retry = state.retrySearch?.shift();
  const query = retry && "query" in retry ? retry.query : queries[state.cursor];
  if (query !== undefined) {
    if (!retry) state.cursor++;
    try {
      const { data, attempt } = await post(
        "search",
        { query, limit: s.results },
        attempts,
      );
      const parsed = found.safeParse(data);
      if (!parsed.success) throw new Skip("Unexpected context.dev response");
      spent(parsed.data.key_metadata);
      let added = 0;
      for (const r of parsed.data.results) {
        const u = webUrl(r.url);
        if (!u) continue;
        if (excluded(u.hostname)) {
          state.outside++;
          continue;
        }
        const url = clean(u);
        if (state.seen.includes(url)) continue;
        state.seen.push(url);
        added++;
        state.results.push({
          url,
          title: (r.title ?? url).slice(0, 300),
          description: (r.description ?? "").slice(0, 2000),
          published:
            r.published_at && Number.isFinite(Date.parse(r.published_at))
              ? new Date(r.published_at).toISOString()
              : null,
          query,
        });
      }
      state.sector++;
      return finish({
        state,
        documents: [],
        label: "Search returned " + parsed.data.results.length + " results",
        detail: { query, added, attempt },
      });
    } catch (e) {
      if (!(e instanceof Skip)) throw e;
      const reason = "search failed (" + e.message + ")";
      bump(state, reason);
      if (!s.account && e.transient)
        (state.missedSearch ??= []).push({ query, reason });
      return finish({
        state,
        documents: [],
        label: "Search failed",
        detail: { query, reason: e.message },
      });
    }
  }
  // A retry reuses the original page's read slot, even at the read limit.
  const retryLead = retry && "lead" in retry ? retry.lead : undefined;
  if (!retryLead && state.done.length >= s.read) {
    const rest = state.results.splice(0);
    const gap = "result saved without reading the page";
    state.skipped[gap] = (state.skipped[gap] ?? 0) + rest.length;
    return finish({
      state,
      documents: rest.map((r) => result(r, "limit")),
      label: "Unread results saved",
      detail: { results: rest.length },
    });
  }
  const lead = retryLead ?? nextLead(state)!;
  if (!retryLead) {
    state.results.splice(state.results.indexOf(lead), 1);
    state.done.push(lead.url);
  }
  try {
    const { data, attempt } = await post(
      "web/scrape",
      { url: lead.url, formats: { markdown: true } },
      attempts,
    );
    const parsed = scraped.safeParse(data);
    if (!parsed.success) throw new Skip("Unexpected context.dev response");
    spent(parsed.data.key_metadata);
    const text = tidy(parsed.data.markdown.data ?? "");
    if (!parsed.data.markdown.success || !text)
      throw new Skip("No readable text");
    const final = webUrl(parsed.data.url);
    if (!final || excluded(final.hostname))
      throw new Skip("Moved to an excluded site");
    state.fetched++;
    return finish({
      state,
      documents: [
        result(lead),
        {
          kind: "page",
          url: clean(final),
          title: parsed.data.metadata?.title?.slice(0, 300) || lead.title,
          publisher: final.hostname.replace(/^www\./, ""),
          dated: lead.published,
          dateBasis: lead.published ? "Published date from search" : null,
          text,
          raw: Buffer.from(parsed.data.markdown.data!),
          receipt: {
            tool: "context.dev",
            requested: lead.url,
            query: lead.query,
            request: parsed.data.request_id,
            attempt,
          },
          companies: printed(text, final.hostname.replace(/^www\./, "")),
        },
      ],
      label: "Page read",
      detail: { url: lead.url, query: lead.query, characters: text.length },
    });
  } catch (e) {
    if (e instanceof Budget && !retryLead) state.results.unshift(lead);
    if (!(e instanceof Skip)) throw e;
    const reason = "page not read (" + e.message + ")";
    bump(state, reason);
    if (!s.account && e.transient)
      (state.missedSearch ??= []).push({ lead, reason });
    return finish({
      state,
      documents: [result(lead, e.message)],
      label: "Page not read, result kept",
      detail: { url: lead.url, reason: e.message },
    });
  }
  function finish(step: Step) {
    if (
      state.cursor >= queries.length &&
      !state.retrySearch?.length &&
      !state.results!.length
    ) {
      if (state.sector) settle(state);
      else fail(state, Object.keys(state.skipped).join("; "));
    }
    return step;
  }
}
// Take one result per query in turn, so the first query cannot use the whole reading limit.
function nextLead(state: State) {
  const taken = (state.reads ??= {});
  const lead = [...(state.results ?? [])].sort(
    (a, b) => (taken[a.query] ?? 0) - (taken[b.query] ?? 0),
  )[0];
  if (lead) taken[lead.query] = (taken[lead.query] ?? 0) + 1;
  return lead;
}
const result = (r: Lead, reason?: string): Collected => ({
  kind: "result",
  url: r.url,
  title: r.title,
  publisher: new URL(r.url).hostname.replace(/^www\./, ""),
  dated: r.published,
  dateBasis: r.published ? "Published date from search" : null,
  text: r.description,
  raw: Buffer.from(JSON.stringify(r)),
  receipt: { tool: "context.dev", query: r.query, unread: reason },
  companies: [],
});

async function registry(
  s: Extract<Source, { kind: "registry" }>,
  state: State,
  c: Context,
): Promise<Step> {
  const market: Market = {
    source: "registry",
    jurisdiction: "GB",
    sic: s.sic,
    statuses: [s.status],
    region: null,
    destination: "evidence",
    mapping: { id: "standard", revision: 1 },
  };
  const sic = s.sic[state.sector];
  const size = Math.min(100, s.records - state.cursor);
  let page: Awaited<ReturnType<typeof registrySearch>> | undefined;
  let reason = "";
  try {
    page = await registrySearch(
      market,
      sic,
      state.cursor,
      size,
      c.plan.limits.attempts,
      true,
      () => {
        if (c.signal.aborted) return false;
        c.reserve();
        return true;
      },
    );
  } catch (e) {
    c.signal.throwIfAborted();
    if (e instanceof Budget) throw e;
    reason =
      e instanceof Error && e.message.startsWith("Registry unavailable")
        ? e.message
        : "Registry returned an unexpected response";
    bump(state, sic + " " + reason);
  }
  const documents = (page?.rows ?? []).map(
    (row, i): Collected => ({
      kind: "record",
      url:
        row.source_ref ||
        "https://find-and-update.company-information.service.gov.uk/",
      title: row.company_name || row.registration_number,
      publisher: "Companies House",
      dated: null,
      dateBasis: null,
      text: [
        row.company_name,
        "Company number " + row.registration_number,
        "Status: " + row.status,
        ...row.industry_code
          .split(";")
          .map((k) => "SIC " + k + " " + (industries[k] ?? "")),
        row.region,
      ].join("\n"),
      raw: Buffer.from(JSON.stringify(page!.original[i])),
      receipt: { query: page!.params, position: state.cursor + i },
      companies: row.registration_number
        ? [
            {
              number: row.registration_number,
              name: row.company_name,
              basis: "register",
              status: row.status,
              sic: row.industry_code,
              region: row.region ?? "",
              excerpt: row.company_name + " · " + row.registration_number,
            },
          ]
        : [],
    }),
  );
  state.fetched += documents.length;
  state.cursor += documents.length;
  if (page) state.total = Math.max(state.total ?? 0, page.total);
  const step = {
    state,
    documents,
    label: page ? "Register page saved" : "Register read failed",
    detail: page
      ? {
          sic,
          query: page.params,
          records: documents.length,
          total: page.total,
        }
      : { sic, reason },
  };
  if (!page || state.cursor >= page.total || state.cursor >= s.records) {
    if (page && state.cursor < page.total)
      bump(state, sic + " record limit (" + page.total + " available)");
    state.cursor = 0;
    state.sector++;
    if (state.sector >= s.sic.length) {
      if (state.fetched || !Object.keys(state.skipped).length) settle(state);
      else fail(state, Object.keys(state.skipped).join("; "));
    }
  }
  return step;
}

type Tool = Extract<Source, { kind: "monid" }>;
const amount = z.union([
  z.number().nonnegative(),
  z
    .object({ currency: z.literal("USD"), value: z.number().nonnegative() })
    .transform((v) => v.value),
]);
const price = z.object({
  type: z.enum(["PER_CALL", "PER_RESULT"]),
  amount,
  flatFee: amount.nullish(),
});
const money = z.object({
  value: z.number().nonnegative(),
  unit: z.enum(["MICRO_DOLLAR", "CENT", "DOLLAR"]).default("DOLLAR"),
  currency: z.literal("USD"),
});
const usd = (v: z.infer<typeof money>) =>
  v.value / { MICRO_DOLLAR: 1e6, CENT: 100, DOLLAR: 1 }[v.unit];
const execution = z.object({
  runId: z.string().regex(/^[\w-]{1,80}$/),
  status: z.string().optional(),
  output: z.unknown(),
  providerResponse: z.object({ httpStatus: z.number().optional() }).nullish(),
  cost: money.nullish(),
  billing: z
    .object({ actualCost: money.nullish(), reportedCost: money.nullish() })
    .nullish(),
});
async function gateway(
  path: string,
  c: Pick<Context, "signal" | "reserve">,
  body?: object,
) {
  const res = await read(
    (fixtureOrigin() ?? "https://api.monid.ai") + "/v1/" + path,
    {
      accept: "application/json",
      maxBytes: 4_000_000,
      signal: c.signal,
      reserve: c.reserve,
      timeout: 60000,
      body,
      key: process.env.MONID_API_KEY,
    },
  );
  if (res.status !== 200 && res.status !== 202)
    throw new Skip("Monid returned HTTP " + res.status, res.status >= 500);
  try {
    return JSON.parse(res.body.toString("utf8")) as unknown;
  } catch {
    throw new Skip("Unexpected Monid response");
  }
}
export async function quote(s: Tool, c: Pick<Context, "signal" | "reserve">) {
  const data = z
    .object({ provider: z.string(), endpoint: z.string(), price })
    .safeParse(
      await gateway("inspect", c, {
        provider: s.provider,
        endpoint: s.endpoint,
      }),
    );
  if (
    !data.success ||
    data.data.provider !== s.provider ||
    data.data.endpoint !== s.endpoint
  )
    throw new Skip("Monid did not return a price for this tool");
  const p = data.data.price;
  return (
    (p.flatFee ?? 0) + p.amount * (p.type === "PER_RESULT" ? s.records : 1)
  );
}
async function monid(s: Tool, state: State, c: Context): Promise<Step> {
  const stop = (issue: string, label = "Monid tool not run"): Step => {
    fail(state, issue);
    return { state, documents: [], label, detail: { reason: issue } };
  };
  const remote = (state.remote ??= { submitted: false, polls: 0 });
  try {
    let data: unknown;
    if (!remote.submitted) {
      const cost = await quote(s, c);
      if (cost > s.maxUsd)
        return stop(
          "Costs up to $" + cost + ", above your $" + s.maxUsd + " limit",
        );
      state.usd = cost;
      remote.submitted = true;
      c.checkpoint(state);
      try {
        data = await gateway("run", c, {
          provider: s.provider,
          endpoint: s.endpoint,
          input: JSON.parse(s.input),
        });
      } catch (e) {
        if (!(e instanceof Skip) || c.signal.aborted) throw e;
        return stop(
          e.message + ". Check Monid for a charge before running it again",
          "Monid result unknown",
        );
      }
    } else if (!remote.runId)
      return stop(
        "Interrupted after sending. Check Monid for a charge before running it again",
        "Monid result unknown",
      );
    else {
      await wait(fixtureOrigin() ? 40 : 5000, c.signal);
      remote.polls++;
      data = await gateway("runs/" + remote.runId, c);
    }
    const parsed = execution.safeParse(data);
    if (!parsed.success)
      return stop(
        "Unexpected Monid response. Check Monid for a charge",
        "Monid result unknown",
      );
    const run = parsed.data;
    remote.runId = run.runId;
    if (run.status !== "COMPLETED" && run.status !== "FAILED") {
      if (remote.polls >= 60)
        return stop("Still running on Monid as " + run.runId);
      return {
        state,
        documents: [],
        label: "Waiting for Monid",
        detail: { run: run.runId, status: run.status ?? "accepted" },
      };
    }
    const billed =
      run.cost ?? run.billing?.actualCost ?? run.billing?.reportedCost;
    if (billed) state.usd = usd(billed);
    const code = run.providerResponse?.httpStatus ?? 200;
    if (run.status === "FAILED" || code >= 400)
      return stop("The tool failed (HTTP " + code + ")", "Monid tool failed");
    const rows = records(run.output);
    const documents = rows
      .slice(0, s.records)
      .map((row, i) => record(row, i, s, run.runId));
    state.fetched = documents.length;
    state.total = rows.length;
    if (rows.length > s.records)
      state.issue = rows.length - s.records + " results over the record limit";
    settle(state);
    return {
      state,
      documents,
      label: "Monid results saved",
      detail: { run: run.runId, records: documents.length, usd: state.usd },
    };
  } catch (e) {
    if (!(e instanceof Skip)) throw e;
    if (remote.runId && e.transient && remote.polls < 60)
      return {
        state,
        documents: [],
        label: "Monid check failed, trying again",
        detail: { run: remote.runId, reason: e.message },
      };
    return stop(e.message);
  }
}
type Json = Record<string, unknown>;
const object = (v: unknown): v is Json =>
  !!v && typeof v === "object" && !Array.isArray(v);
function records(output: unknown): Json[] {
  if (Array.isArray(output)) return output.filter(object);
  if (!object(output)) return [];
  const list = Object.values(output).find(
    (v) => Array.isArray(v) && v.some(object),
  );
  if (list) return (list as unknown[]).filter(object);
  if (object(output.data)) return records(output.data);
  return Object.keys(output).length ? [output] : [];
}
function record(row: Json, i: number, s: Tool, run: string): Collected {
  const pick = (...keys: string[]) => {
    for (const k of keys) {
      const v = row[k];
      if (typeof v === "string" && v.trim()) return v.trim();
      if (object(v) && typeof v.name === "string") return v.name;
    }
    return "";
  };
  const link = webUrl(
    pick(
      "url",
      "link",
      "jobUrl",
      "job_url",
      "postUrl",
      "post_url",
      "linkedinUrl",
    ),
  );
  const day = pick(
    "postedAt",
    "posted_at",
    "publishedAt",
    "published_at",
    "createdAt",
    "created_at",
    "date",
  );
  const dated =
    /^\d{4}-\d{2}-\d{2}/.test(day) && Number.isFinite(Date.parse(day))
      ? new Date(day).toISOString()
      : null;
  const title = pick("title", "name", "headline", "jobTitle");
  const body = pick("description", "text", "content", "body", "summary");
  return {
    kind: "record",
    url: link ? clean(link) : "https://monid.ai/tools#" + run + "-" + i,
    title: (title || body || s.endpoint + " " + (i + 1)).slice(0, 300),
    publisher:
      pick("company", "companyName", "company_name", "author", "authorName") ||
      s.provider + " " + s.endpoint,
    dated,
    dateBasis: dated ? "Date from the tool" : null,
    text: tidy([title, body].filter(Boolean).join("\n")) || JSON.stringify(row),
    raw: Buffer.from(JSON.stringify(row)),
    receipt: { tool: s.provider + " " + s.endpoint, run, position: i },
    companies: [],
  };
}

export async function collect(
  s: Source,
  previous: State,
  c: Context,
): Promise<Step> {
  const state = structuredClone(previous);
  if (
    c.plan.limits.paidCalls === 0 &&
    (s.kind === "monid" || (s.kind === "search" && s.account))
  ) {
    const unknown = state.remote?.submitted && !state.remote.runId;
    const reason = unknown
      ? "Charge unknown. Reconcile the submitted request before any new run."
      : "Paid sources disabled: this workflow has a zero-call budget";
    fail(state, reason);
    return {
      state,
      documents: [],
      label: unknown ? "Monid result unknown" : "Budget hold",
      detail: { reason },
    };
  }
  try {
    switch (s.kind) {
      case "website":
        return await website(s, state, c);
      case "search":
        return await search(s, state, c);
      case "registry":
        return await registry(s, state, c);
      case "monid":
        return await monid(s, state, c);
    }
  } catch (e) {
    if (!(e instanceof Budget)) throw e;
    state.issue = "Request limit reached";
    const documents =
      s.kind === "search"
        ? (state.results ?? [])
            .splice(0)
            .map((lead) => result(lead, state.issue))
        : [];
    if (state.fetched || documents.length) settle(state);
    else fail(state, state.issue);
    return {
      state,
      documents,
      label: "Request limit reached",
      detail: { fetched: state.fetched },
    };
  }
}
