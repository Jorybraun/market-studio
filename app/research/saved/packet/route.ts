import { z } from "zod";
import { guarded } from "../../../api/guard";
import { ingest } from "../../../../lib/ingest/worker";
import { BoardStore, boardCommand } from "../../../../lib/ingest/board-store";
import { boards, boardKey } from "../../../../lib/registry/employers";
import { summarizeCoverage } from "../../../../lib/ingest/market";
import { searchQueries } from "../../../../lib/ingest/plan";
import { checkedPage, nextCheck, workflowEvidence } from "./evidence";
import { resolveCompanies } from "../../../../lib/registry/identity";
import {
  checksConfigured,
  checkWorkflowStep,
  fitsWorkflowCheck,
} from "../../../../lib/research/local";
import { passageWindow } from "../../../../lib/research/readers";
import { sha256 } from "../../../../lib/research/passages";
import {
  factValues,
  instant,
  verifierSchema,
} from "../../../../lib/research/facts";

const selection = {
  run: z.int().positive(),
  site: z.string().min(1).max(500),
};
const correction = z.strictObject({
  ...selection,
  epoch: z.int().positive(),
  previous: z.int().nonnegative(),
  note: z.string().trim().min(1).max(2000),
  assessment: z
    .strictObject({
      citation: z.string().regex(/^[a-f0-9]{64}$/),
      verdict: z.enum(["supported", "contradicted", "unknown"]),
    })
    .optional(),
});
const request = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("read"), ...selection }),
  correction.extend({ op: z.literal("review") }),
]);
const label = "Site review saved";
const checkLabel = "Saved passage checked";
const checkRequest = z.strictObject({
  ...selection,
  op: z.literal("check"),
  epoch: correction.shape.epoch,
  citation: z.string().regex(/^[a-f0-9]{64}$/),
});
const savedCheck = z.strictObject({
  ...checkRequest.shape,
  rawHash: z.string(),
  textHash: z.string(),
  receiptId: z.string(),
  connectorRevision: z.int().positive(),
  cutoffAt: instant,
  reader: z.string(),
  verifier: z.string().nullable(),
  definitionRevision: z.int().positive(),
  proposalHash: z.string().nullable(),
  step: factValues.workflow_step.nullable(),
  judgment: verifierSchema.nullable(),
});
const index = z.strictObject({
  op: z.literal("reviewIndex"),
  run: selection.run,
  epoch: correction.shape.epoch,
});
function reviewedSites(input: z.infer<typeof index>) {
  const store = ingest();
  const snapshot = store.run(input.run);
  if (
    snapshot.epoch !== input.epoch ||
    ["running", "stepping"].includes(snapshot.status)
  )
    throw Error();
  const sites = new Set<string>();
  for (const event of store.events(input.run, 0)) {
    if (event.label !== label) continue;
    const review = correction.parse(JSON.parse(event.detail));
    if (review.epoch === snapshot.epoch && review.run === snapshot.id)
      sites.add(review.site);
  }
  return [...sites];
}

function packet(input: z.infer<typeof request>) {
  const store = ingest();
  const { run, site } = input;
  const snapshot = store.run(run);
  if (["running", "stepping"].includes(snapshot.status)) throw Error();
  const plan = store.version(snapshot.version);
  const pages = store
    .documents(run)
    .filter((d) => d.kind === "page" && store.site(d.url) === site);
  if (!pages.length) throw Error();
  const checked = pages.map((page) => checkedPage(store.s, run, page));
  const evidence = workflowEvidence(checked);
  const oversized = checked.flatMap((page) => {
    const quotes = evidence.filter((q) => q.document === page.id);
    if (!quotes.length) return [];
    const points = Array.from(page.text);
    return quotes
      .filter(
        (q) =>
          !fitsWorkflowCheck(
            site,
            page.publisher,
            passageWindow(points, q).text,
            q.excerpt,
          ),
      )
      .map((q) => q.id);
  });
  const pageIds = new Set(pages.map((p) => p.id));
  const identities = resolveCompanies(
    store
      .companies(run)
      .filter((c) => c.basis === "number on page" && pageIds.has(c.document)),
  );
  const events = store.events(run, 0);
  const start = events.find((e) => e.label === "Run started");
  const revisions = z
    .record(z.string(), z.int().positive())
    .optional()
    .parse(start && JSON.parse(start.detail).connectors);
  const history = events
    .filter((e) => e.label === label)
    .map((e) => ({
      ...correction.parse(JSON.parse(e.detail)),
      id: e.id,
      at: e.at,
    }))
    .filter((e) => e.site === site && e.run === run);
  const reviews = history.filter((e) => e.epoch === snapshot.epoch);
  const checks = events
    .filter((e) => e.label === checkLabel)
    .map((e) => ({
      ...savedCheck.parse(JSON.parse(e.detail)),
      at: e.at,
    }))
    .filter(
      (c) => c.site === site && c.run === run && c.epoch === snapshot.epoch,
    );
  for (const c of checks) {
    const quote = evidence.find((q) => q.id === c.citation);
    const page = checked.find((p) => p.id === quote?.document);
    if (!page || c.rawHash !== page.hash || c.textHash !== sha256(page.text))
      throw Error("Changed evidence");
  }
  const branches = store.branches(run);
  const { sources } = summarizeCoverage({
    ...snapshot,
    branches,
    name: plan.name,
    revision: plan.revision,
    created: start?.at ?? "",
    documents: pages.length,
  });
  const coverage = plan.sources.map((s) => {
    const result = sources.find((r) => r.source === s.id);
    const scope =
      s.kind === "search"
        ? searchQueries(plan, s)
        : s.kind === "website"
          ? s.seeds
          : s.kind === "registry"
            ? s.sic
            : [s.provider];
    const unfinished =
      s.kind === "search" &&
      result?.reportedStatus === "complete" &&
      result.cursor < scope.length;
    return {
      source: s.id,
      scope,
      connectorRevision: revisions?.[s.id] ?? null,
      status: unfinished ? "partial" : (result?.coverage ?? "unknown"),
      gap: unfinished ? "Unfinished queries" : (result?.reason ?? null),
      requests: result?.requests ?? null,
      usd: result?.usd ?? null,
      credits: result?.credits ?? null,
    };
  });
  if (input.op === "review") {
    const { op: _, ...entry } = input;
    if (
      entry.assessment &&
      !evidence.some((q) => q.id === entry.assessment?.citation)
    )
      throw Error();
    if (
      entry.epoch !== snapshot.epoch ||
      entry.previous !== (reviews.at(-1)?.id ?? 0)
    )
      return Response.json(
        { error: "This review changed. Reload before saving." },
        { status: 409 },
      );
    store.event(run, null, label, entry);
    const event = store.events(run, events.at(-1)?.id ?? 0).at(-1);
    if (!event) throw Error();
    reviews.push({ ...entry, id: event.id, at: event.at });
  }
  return {
    run,
    site,
    epoch: snapshot.epoch,
    planRevision: plan.revision,
    question: plan.brief.question,
    reviewQuestion: plan.brief.reviewQuestion,
    identity: "unverified",
    identityChecks: identities.reviews.map(
      ({ observation }) => observation.company,
    ),
    verification: checks.some((c) => c.judgment)
      ? "Local model checks cover only the cited wording, not company identity or actual practice."
      : "Saved bytes and text checked. No independent claim verification.",
    checks,
    oversized,
    canCheck:
      checksConfigured() && ["complete", "partial"].includes(snapshot.status),
    evalDestination: "Local review only",
    pages,
    evidence,
    nextCheck: nextCheck(evidence),
    coverage,
    reviews,
    priorReviews: history.filter((e) => e.epoch !== snapshot.epoch),
  };
}
export type SavedPacket = Exclude<ReturnType<typeof packet>, Response>;

async function check(input: z.infer<typeof checkRequest>) {
  const { run, site, epoch, citation } = input;
  const store = ingest();
  const read = () => {
    const p = packet({ op: "read", run, site });
    if (p instanceof Response || p.epoch !== epoch)
      throw Error("Stale snapshot");
    return p;
  };
  const current = read();
  if (current.checks.some((c) => c.citation === citation)) return current;
  const quote = current.evidence.find((q) => q.id === citation);
  if (!quote || !current.canCheck || current.oversized.includes(citation))
    throw Error("Unavailable");
  const document = store.detail(quote.document);
  const events = store.events(run, 0);
  const start = events.find((e) => e.label === "Run started");
  const cutoffAt = events.findLast(
    (e) => e.label === "Run complete" || e.label === "Run partial",
  )?.at;
  const connectorRevision = current.coverage.find(
    (c) => c.source === document.source,
  )?.connectorRevision;
  const coverage = store.branches(run).find((b) => b.source === document.source)
    ?.state.status;
  if (
    !start ||
    !cutoffAt ||
    !connectorRevision ||
    !coverage ||
    !z
      .array(z.string())
      .parse(JSON.parse(start.detail).allowed)
      .includes(document.source)
  )
    throw Error("No source grant");
  const textHash = sha256(document.text);
  const receiptId = sha256(JSON.stringify(document.receipt));
  const { fact, check: result } = await checkWorkflowStep({
    claimId: citation,
    accountId: "unverified-site:" + site,
    accountName: site,
    cutoffAt,
    focus: { excerpt: quote.excerpt, locator: quote.locator },
    snapshot: {
      document,
      run,
      receiptId,
      sourceRevision: current.planRevision,
      connectorRevision,
      normalizationVersion: 1,
      textHash,
      coverage,
      permitted: true,
    },
  });
  const entry = savedCheck.parse({
    ...input,
    rawHash: document.hash,
    textHash,
    receiptId,
    connectorRevision,
    cutoffAt,
    reader: fact.context.readerVersion.modelRef,
    verifier: result?.context.verifierVersion.modelRef ?? null,
    definitionRevision: fact.context.definition.revision,
    proposalHash: fact.proposalHash,
    step: fact.proposal.value,
    judgment: result
      ? {
          verdict: result.verdict,
          reason: result.reason,
          probabilities: result.probabilities,
          passage: result.passage
            ? {
                excerpt: result.passage.excerpt,
                locator: result.passage.locator,
              }
            : null,
        }
      : null,
  });
  // Never hold a database lock during inference. Retry may have changed the run.
  return store.s.tx(() => {
    const fresh = read();
    if (fresh.checks.some((c) => c.citation === citation)) return fresh;
    store.event(run, null, checkLabel, entry);
    return read();
  });
}

export async function POST(req: Request) {
  if (!guarded(req, 16000)) return new Response(null, { status: 403 });
  try {
    const body = await req.json();
    if (typeof body?.op === "string" && body.op.startsWith("board")) {
      const input = boardCommand.parse(body);
      const store = new BoardStore(ingest().s);
      if (input.op === "boardIndex") return Response.json(store.index());
      const board = boards.find((b) => boardKey(b) === input.key)!;
      if (input.op === "boardPoll")
        return Response.json(await store.poll(board, input.allowed));
      if (input.op === "boardSource")
        return Response.json(store.source(board, input.poll, input.role));
      if (input.op === "boardReview") return store.review(input);
      return Response.json(store.open(input.key, input.poll));
    }
    if (body?.op === "check") {
      const input = checkRequest.parse(body);
      try {
        return Response.json(await check(input));
      } catch {
        return Response.json(
          {
            error:
              "Could not check this passage. Retry or reload the latest run.",
          },
          { status: 409 },
        );
      }
    }
    if (body?.op === "reviewIndex")
      return Response.json(reviewedSites(index.parse(body)));
    const input = request.parse(body);
    const result =
      input.op === "review"
        ? ingest().s.tx(() => packet(input))
        : packet(input);
    return result instanceof Response ? result : Response.json(result);
  } catch {
    return Response.json(
      {
        error:
          "Could not open or save this review. Check the selected run and site.",
      },
      { status: 400 },
    );
  }
}
