import { z } from "zod";
import { guarded } from "../../../api/guard";
import { ingest } from "../../../../lib/ingest/worker";
import { summarizeCoverage } from "../../../../lib/ingest/market";
import { searchQueries } from "../../../../lib/ingest/plan";

const selection = {
  run: z.int().positive(),
  site: z.string().min(1).max(500),
};
const correction = z.strictObject({
  ...selection,
  epoch: z.int().positive(),
  previous: z.int().nonnegative(),
  note: z.string().trim().min(1).max(2000),
});
const request = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("read"), ...selection }),
  correction.extend({ op: z.literal("review") }),
]);
const label = "Site review saved";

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
    identity: "unverified",
    verification: "Not independently verified",
    evalDestination: "Local review only",
    pages,
    coverage,
    reviews,
    priorReviews: history.filter((e) => e.epoch !== snapshot.epoch),
  };
}
export type SavedPacket = Exclude<ReturnType<typeof packet>, Response>;

export async function POST(req: Request) {
  if (!guarded(req, 16000)) return new Response(null, { status: 403 });
  try {
    const input = request.parse(await req.json());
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
