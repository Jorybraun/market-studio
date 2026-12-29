import { expect } from "vitest";
import { Workflow, type WorkflowStorage } from "../../lib/workflow";
import {
  createOperationCatalog,
  portTypes,
  type OperationDependencies,
} from "../../lib/workflow-operations";
import { documentView } from "../../lib/workflow-operations/eve-input";
import { Grounding } from "../../lib/workflow-operations/grounding";
import { graph, op, port } from "../workflow/fixture";
import { requestLimit } from "../../lib/ingest/plan";

export type Store = NonNullable<OperationDependencies["ingest"]>;
export const grant = [{ id: "source.read", budgetMicros: 0 }];

export const exits = {
  complete: port("documents", false),
  partial: port("documents", false),
  unavailable: port("unanswered", false),
};
export const share = op("pages", "documents-from-sources", {
  maxPages: 3,
  charactersPerPage: 120,
});
export const send = Object.keys(exits).map(
  (key) => "pages." + key + " > output." + key,
);
const site = (id: string) => ({
  id,
  kind: "website",
  seeds: ["https://" + id + ".example.org/notices"],
  pages: 2,
  depth: 0,
  path: "/notices",
});
const market = op("scope", "define-market", {
  name: "Public notices",
  question: "What changed on the notice boards?",
  jurisdiction: "GB",
  industries: ["91020"],
});
export function pagesGraph(id: string, mixed = false) {
  const sources = [
    site("west"),
    site("east"),
    ...(mixed
      ? [
          {
            kind: "search",
            id: "index",
            queries: ["changed signs"],
            results: 2,
            read: 0,
            exclude: [],
            account: false,
          },
        ]
      : []),
  ];
  return graph(
    id,
    {},
    exits,
    [
      market,
      op("sites", "define-sources", {
        sources,
        clues: ["change"],
        against: ["withdrawn"],
      }),
      op("collect", "collect-sources"),
      share,
    ],
    [
      "scope.market > sites.market",
      "sites.sources > collect.sources",
      ...["collected", "partial", "unknown"].map(
        (name) => "collect." + name + " > pages.run",
      ),
      ...send,
    ],
  );
}

// Local records only. Commit inert pages using the real ingest store, with
// no HTTP reader or model. Nothing here establishes external provenance.
export async function recordLocalPages(
  ingest: Store,
  id: number,
  change = "open",
  unsafe = false,
  redirect?: string,
  westText?: string,
) {
  const { epoch, version } = await ingest.run(id);
  const plan = await ingest.version(version);
  for (const branch of await ingest.branches(id)) {
    const source = plan.sources.find((s) => s.id === branch.source)!;
    const { state } = branch;
    if (source.kind !== "website") {
      state.status = "limited";
      state.issue = "Private diagnostic";
      state.fetched = 1;
      await ingest.commit(id, epoch, source.id, {
        state,
        label: "Local index result",
        detail: {},
        documents: [
          {
            kind: "result",
            url: "https://private.example.org/?excluded",
            title: "Excluded",
            publisher: "Local",
            dated: null,
            dateBasis: null,
            text: "PRIVATE_SEARCH",
            raw: Buffer.from("PRIVATE_RECORD"),
            receipt: {},
            companies: [],
          },
        ],
      });
      continue;
    }
    await ingest.reserve(id, source.id, requestLimit(plan, source));
    const url = state.queue.shift()!.url;
    state.done = [url];
    state.fetched = 1;
    state.status = "complete";
    const text = unsafe
      ? "Authorization: Bearer PRIVATE_TOKEN"
      : source.id === "west"
        ? (westText ?? "The archive is " + change + ".")
        : "Returns accepted on Mondays.";
    const raw = Buffer.from(
      "<script>PRIVATE_BYTES</script><p>" + text + "</p>",
    );
    await ingest.commit(id, epoch, source.id, {
      state,
      label: "Local page",
      detail: {},
      documents: [
        {
          kind: "page",
          url,
          title: "PRIVATE_TITLE",
          publisher: "Local",
          dated: null,
          dateBasis: null,
          text,
          raw,
          companies: [],
          receipt: {
            requested: url,
            status: 200,
            redirects: redirect ? [url, redirect] : [],
            contentType: "text/html",
            bytes: raw.length,
            etag: "PRIVATE_HEADER",
          },
        },
      ],
    });
  }
  await ingest.settle(id, epoch);
}

export async function pagesJourney(storage: WorkflowStorage, ingest: Store) {
  let change = "open";
  let unsafe = false;
  const calls: number[] = [];
  const catalog = createOperationCatalog({
    ingest,
    driveSources: async (id) => {
      calls.push(id);
      await recordLocalPages(ingest, id, change, unsafe);
    },
  });
  const workflow = new Workflow({ storage, catalog });
  const definition = pagesGraph("bulletins");
  expect(await workflow.check(definition)).toEqual([]);
  const ref = await workflow.save(definition, 0);
  expect(await workflow.grantsFor(ref)).toEqual(["source.read"]);
  await expect(
    workflow.start({
      ...ref,
      inputs: {},
      event: { type: "manual", id: "no-grant" },
    }),
  ).rejects.toThrow("source.read");
  expect(calls).toEqual([]);
  async function finish(which = ref) {
    const run = await workflow.start({
      ...which,
      event: { type: "manual", id: "start-" + calls.length },
      grants: grant,
      inputs: {},
    });
    while (await workflow.work());
    const completed = (await storage.run(run.id))!;
    expect(completed.error).toBeNull();
    expect(completed.status).toBe("complete");
    expect(await storage.effects(run.id)).toMatchObject([
      { grant: "source.read", state: "done", costMicros: 0 },
    ]);
    return completed;
  }
  const first = await finish();
  const given = portTypes.documents.parse(first.outputs?.complete);
  expect(given.documents.map((d) => d.source).sort()).toEqual([
    "east.example.org",
    "west.example.org",
  ]);
  const west = given.documents.find((d) => d.source.startsWith("west"))!;
  expect(west.url).toBe("https://west.example.org/notices");
  expect(Date.parse(west.observedAt)).toBeGreaterThan(0);
  expect(given.total).toBeNull();
  const view = documentView(given);
  expect(JSON.stringify(view)).not.toContain("PRIVATE");
  const grounding = new Grounding(view);
  expect(grounding.supports({ ...west, quote: "archive is open" })).toBe(true);
  expect(grounding.supports({ ...west, quote: "PRIVATE_BYTES" })).toBe(false);

  change = "closed";
  const later = await finish();
  expect(JSON.stringify(later.outputs?.complete)).toContain(
    "archive is closed",
  );
  expect(later.revision).toBe(first.revision);
  const mixed = await finish(await workflow.save(pagesGraph("mixed", true), 0));
  const partial = documentView(
    portTypes.documents.parse(mixed.outputs?.partial),
  );
  expect(partial.request).toMatchObject({
    excluded: "1",
    gaps: "1",
    saved: "3",
  });
  expect(partial.problem).toContain("Partial");
  expect(JSON.stringify(partial)).not.toMatch(/private/i);

  unsafe = true;
  const none = await finish();
  expect(Object.keys(none.outputs!)).toEqual(["unavailable"]);
  expect(JSON.stringify(none.outputs)).not.toContain("PRIVATE_TOKEN");
  const offline = new Workflow({
    storage,
    catalog: createOperationCatalog({ ingest }),
  });
  for (const { id } of [first, later, mixed, none])
    expect(await offline.replay(id)).toMatchObject({
      status: "same",
      changes: [],
      missing: [],
    });
  expect(calls).toHaveLength(4);
  return { first, offline, workflow, run: calls[0] };
}
