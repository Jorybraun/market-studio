import { isIP } from "node:net";
import { z } from "zod";
import { checkRetry, startApproval } from "../ingest/approval";
import { summarizeCoverage } from "../ingest/market";
import {
  requestLimit,
  webUrl,
  withinPath,
  type Plan,
  type Source,
  type IngestRun,
} from "../ingest/plan";
import { leadOnlyURL } from "../research/lead-source";
import { sha256 } from "../research/passages";
import type { OperationContext } from "../workflow/contract";
import { digest as fingerprint } from "../workflow/json";
import { defineOperation, toJson } from "./define";
import { need, type OperationDependencies } from "./dependencies";
import { savedEvidence } from "./evidence";
import {
  digest,
  type Coverage,
  type Market,
  type SourceDocument,
  type PortValue,
} from "./values";

type Store = NonNullable<OperationDependencies["ingest"]>;
type Website = Extract<Source, { kind: "website" }>;
type Page = {
  id: number;
  source: string;
  kind: string;
  url: string;
  observed: string;
  raw: string;
  text_hash: string;
  origin: string;
  receipt: string;
};

export const collectionInput = (plan: Plan) =>
  toJson({
    plan,
    requests: plan.sources.map((s) => requestLimit(plan, s)),
  });

export function collectionCoverage(run: IngestRun, plan: Plan) {
  const coverage: Coverage[] = summarizeCoverage(run).sources.map((s) => ({
    source: s.source,
    query: plan.sources.find((p) => p.id === s.source)!.kind,
    status:
      s.coverage === "complete"
        ? "complete"
        : s.coverage === "partial"
          ? "limited"
          : "failed",
    returned: s.fetched,
    total: s.total,
    issue: s.coverage === "complete" ? null : (s.reason ?? "Incomplete"),
  }));
  return coverage;
}

// Pin metadata and both stored content hashes in the collector's private
// receipt. Never put the seal or a database handle in a graph port. The plan
// permits at most eight sites of fifty pages each.
export async function collectionSnapshot(
  ingest: Store,
  run: IngestRun,
  plan: Plan,
  market: Market,
) {
  const sites = plan.sources.filter((s) => s.kind === "website");
  const rows = sites.length
    ? await ingest.s.many<Page>(
        "select id,source,kind,url,observed,raw,text_hash,origin,receipt from ingest_documents where run=? and source in (" +
          sites.map(() => "?").join(",") +
          ") order by id limit 401",
        run.id,
        ...sites.map((s) => s.id),
      )
    : [];
  const coverage = collectionCoverage(run, plan);
  const seal = fingerprint({
    market,
    plan,
    id: run.id,
    version: run.version,
    epoch: run.epoch,
    status: run.status,
    count: run.documents,
    coverage,
    rows,
    branches: run.branches.map(({ source, requests, state }) => ({
      source,
      requests,
      status: state.status,
      done: state.done,
    })),
  });
  return { sites, rows, coverage, seal };
}

const refused = () =>
  Error(
    "No matching approved collection. Connect the original Collect from sources card directly and check its saved evidence.",
  );

const pageReceipt = z.object({
  requested: z.string(),
  redirects: z.array(z.string()).max(5),
  status: z.literal(200),
  contentType: z
    .string()
    .regex(/^(?:text\/html|application\/xhtml\+xml|text\/plain)\b/i),
  bytes: z.int().positive().max(2_000_000),
});

const secret =
  /\b(?:bearer|authorization|password|secret|api[_ -]?key|(?:access[_ -]?)?token|private[_ -]?key|set-cookie)\b|\bsk-[a-z0-9_-]{12,}/i;
const sensitive =
  /(?:\bcookie\b|[a-z0-9_-]{36,}|@|https?:\/\/\S+|(?:\d[ ().+-]*){9})/i;
function publicAddress(address: string, site: Website) {
  const url = webUrl(address);
  if (
    !url ||
    url.href !== address ||
    url.protocol !== "https:" ||
    url.port ||
    isIP(url.hostname) ||
    url.hostname.length > 200 ||
    !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(url.hostname) ||
    /(?:^|\.)(?:localhost|local|internal|home|lan|onion)$/i.test(
      url.hostname,
    ) ||
    address.length > 1000 ||
    /[?#%]/.test(address) ||
    secret.test(address) ||
    sensitive.test(url.pathname) ||
    leadOnlyURL(address) ||
    !withinPath(url, site.path) ||
    !site.seeds.some((seed) => webUrl(seed)?.origin === url.origin)
  )
    return;
  return url;
}

function eligible(row: Page, site: Website) {
  if (
    row.kind !== "page" ||
    row.origin !== "live" ||
    !z.iso.datetime({ precision: 3 }).safeParse(row.observed).success
  )
    return;
  const page = publicAddress(row.url, site);
  if (!page) return;
  let stored: unknown;
  try {
    stored = JSON.parse(row.receipt);
  } catch {
    throw refused();
  }
  const result = pageReceipt.safeParse(stored);
  if (!result.success) return;
  const { requested, redirects } = result.data;
  if (
    requested !== (redirects[0] ?? row.url) ||
    ![requested, ...redirects].every((address) =>
      publicAddress(address, site),
    ) ||
    (!site.depth &&
      !site.seeds.some((seed) => webUrl(seed)?.href === requested))
  )
    return;
  return page;
}

async function checkedCollection(
  ingest: Store,
  context: OperationContext,
  input: PortValue<"source-run">,
) {
  const proof = await context.collectionProof?.("run");
  if (!proof) throw refused();
  const { run: id, version, status } = input;
  // The receipt chooses the run. A pasted identifier, sibling result or
  // previous pass cannot be used to look up an arbitrary source.
  const prior = await ingest.s.one<{ id: number; version: number }>(
    "select id,version from ingest_runs where id=? and nonce=?",
    id,
    digest([context.runId, proof.path]),
  );
  if (!prior || prior.version !== version) throw refused();
  const plan = await ingest.version(version);
  if (proof.inputHash !== fingerprint(["source.read", collectionInput(plan)]))
    throw refused();
  const allowed = plan.sources.map((s) => s.id);
  checkRetry(
    prior,
    await ingest.s.many<{ source: string | null; detail: string }>(
      "select source,detail from ingest_journal where run=? and label='Run started' order by id limit 2",
      id,
    ),
    startApproval(plan, version, allowed, false),
  );
  const [run] = await ingest.runs(id);
  if (
    !run ||
    run.version !== version ||
    run.status !== status ||
    run.revision !== plan.revision ||
    run.name !== plan.name ||
    run.branches.length !== allowed.length ||
    (status === "complete" &&
      run.branches.some((b) => b.state.status !== "complete")) ||
    allowed.some(
      (source) => run.branches.filter((b) => b.source === source).length !== 1,
    ) ||
    run.branches.some(
      (b) =>
        !["complete", "limited", "failed", "disconnected"].includes(
          b.state.status,
        ) && !(status === "stopped" && b.state.status === "open"),
    )
  )
    throw refused();
  const { sites, rows, coverage, seal } = await collectionSnapshot(
    ingest,
    run,
    plan,
    input.market,
  );
  if (
    proof.seal !== seal ||
    fingerprint(coverage) !== fingerprint(input.coverage) ||
    rows.length > 400
  )
    throw refused();

  return { sites, rows, coverage, run, plan };
}

type Collection = Awaited<ReturnType<typeof checkedCollection>>;

function candidates({ run, plan, sites, rows }: Collection) {
  // Interleave sites so one large branch cannot take every excerpt.
  const queues = sites.map((site) => {
    const branch = run.branches.find((b) => b.source === site.id)!;
    const { state } = branch;
    const pages = rows.filter((r) => r.source === site.id);
    if (
      pages.length !== state.fetched ||
      pages.length > site.pages ||
      state.done.length !== pages.length ||
      new Set(state.done).size !== pages.length ||
      pages.some((p) => !state.done.includes(p.url)) ||
      branch.requests < pages.length ||
      branch.requests > requestLimit(plan, site)
    )
      throw refused();
    return state.status === "complete" || state.status === "limited"
      ? pages
          .map((row) => ({ row, page: eligible(row, site) }))
          .filter((item) => item.page)
      : [];
  });

  if (run.status !== "complete" && run.status !== "partial") return [];
  return queues
    .flatMap((queue) => queue.map((item, index) => ({ ...item, index })))
    .sort((a, b) => a.index - b.index);
}

async function verifiedText(ingest: Store, id: number, row: Page) {
  const saved = await savedEvidence(ingest, row.id);
  const d = saved.document;
  if (
    !saved.permitted ||
    saved.run !== id ||
    d.source !== row.source ||
    d.url !== row.url ||
    d.observed !== row.observed ||
    d.kind !== row.kind ||
    d.origin !== row.origin ||
    d.hash !== row.raw ||
    saved.textHash !== row.text_hash ||
    sha256(d.text) !== row.text_hash ||
    saved.receiptId !== sha256(row.receipt)
  )
    throw refused();

  return d.text;
}

// Keep a single exact excerpt. Never concatenate separated lines into
// a quote, or let a footer containing a contact invalidate an earlier passage.
const segments = new Intl.Segmenter("en", { granularity: "grapheme" });
function excerpt(body: string, length: number) {
  if (secret.test(body)) return;
  const lines = body.slice(0, length + 2048).split("\n");
  const first = lines.findIndex((line) => sensitive.test(line));
  const prefix = first === -1 ? body : lines.slice(0, first).join("\n");
  const end =
    prefix.length <= length
      ? prefix.length
      : segments.segment(prefix).containing(length)!.index;
  const text = prefix.slice(0, end);
  return text.trim() ? text : undefined;
}

export function sourceDocuments(dependencies: OperationDependencies) {
  return defineOperation({
    id: "documents-from-sources",
    title: "Read collected website pages",
    description:
      "Connect a Collect from sources exit directly. Hand bounded, dated public HTTPS excerpts to a documents input on one or more Eve cards. Complete covers the saved scope only. Partial omits or shortens material. Unavailable has no evidence. Searches, records and unverified pages are excluded.",
    config: z.strictObject({
      maxPages: z.int().min(1).max(12),
      charactersPerPage: z.int().min(100).max(2000),
    }),
    defaultConfig: { maxPages: 6, charactersPerPage: 1000 },
    inputs: { run: { type: "source-run" } },
    outputs: {
      complete: "documents",
      partial: "documents",
      unavailable: "unanswered",
    },
    effect: "read",
    grants: ["source.read"],
    unready: () =>
      dependencies.ingest ? undefined : "The evidence store is not connected",
    policy: {
      authority: "code",
      budget: "At most 12 saved excerpts. No requests.",
      retry: {
        automatic: true,
        reason: "Recheck the pinned receipt and stored hashes.",
      },
      sideEffect: "Read only. No acquisition or model calls.",
      trace: "Saved pages, excerpts shared and collection gaps.",
      requires: ["ingest"],
    },
    async run({ context, inputs: { run: input }, config }) {
      const ingest = need(dependencies.ingest, "evidence store");
      const collection = await checkedCollection(ingest, context, input);
      const { sites, rows, coverage, run, plan } = collection;
      const documents: SourceDocument[] = [];
      let shortened = 0;
      const gaps = coverage.filter((s) => s.status !== "complete").length;
      const available = candidates(collection);
      const selected = available.slice(0, config.maxPages);
      const capped = available.length - selected.length;
      for (const { row, page } of selected) {
        if (!page) continue;
        context.signal.throwIfAborted();
        const body = await verifiedText(ingest, run.id, row);
        const text = excerpt(body, config.charactersPerPage);
        if (!text) continue;
        if (text.length !== body.length) shortened++;
        documents.push({
          source: page.hostname,
          url: row.url,
          observedAt: row.observed,
          text,
        });
      }
      const omitted = run.documents - documents.length;
      if (
        omitted < 0 ||
        (sites.length === plan.sources.length && run.documents !== rows.length)
      )
        throw refused();
      const excluded = plan.sources.length - sites.length;
      const withheld = rows.length - capped - documents.length;
      const summary = `${documents.length} of ${run.documents} saved items shared, ${withheld} pages withheld, ${capped} over the limit, ${shortened} shortened, ${excluded} unsupported sources, ${gaps} acquisition gaps`;
      if (!documents.length)
        return {
          port: "unavailable",
          value: {
            reason:
              summary +
              ". No permitted page evidence. No conclusion can be drawn.",
          },
          summary,
        };
      const partial = Boolean(
        run.status !== "complete" || gaps || excluded || omitted || shortened,
      );
      return {
        port: partial ? "partial" : "complete",
        value: {
          tool: "documents-from-sources",
          request: {
            saved: String(run.documents),
            withheld: String(withheld),
            capped: String(capped),
            shortened: String(shortened),
            excluded: String(excluded),
            gaps: String(gaps),
          },
          documents,
          total: null,
          problem: partial ? summary + ". Missing evidence is unknown." : null,
        },
        summary,
      };
    },
  });
}
