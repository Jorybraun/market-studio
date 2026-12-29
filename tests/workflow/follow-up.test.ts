import { it, expect } from "vitest";
import { createOperationCatalog } from "../../lib/workflow-operations";
import { approvedLists } from "../../lib/workflow/reviewed-lists";
import { followUps } from "../../lib/workflow/follow-up-queue";
import { graph, op, port } from "./fixture";
import { connect, save, workspace } from "./workspace";
const name = "kilns";
const studyGraph = graph(
  name,
  { cohort: port("cohort") },
  {
    approved: port("packet", false),
    needsResearch: port("packet", false),
    rejected: port("packet", false),
  },
  [op("review", "review-packet")],
  [
    "input.cohort > review.cohort",
    ...["approved", "needsResearch", "rejected"].map(
      (route) => "review." + route + " > output." + route,
    ),
  ],
);
const accountId = "GB:00000221";
function fixture(status: "supported" | "contradicted") {
  const id = "c".repeat(64);
  return {
    id: "a".repeat(64),
    input: "b".repeat(64),
    market: {
      name: "Fictional kilns",
      question: "How is firing recorded?",
      jurisdiction: "GB",
      industries: ["70229"],
    },
    rules: [],
    coverage: [],
    held: [],
    excluded: [],
    members: [
      {
        accountId,
        row: { company_name: "SENTINEL-PRIVATE-COMPANY" },
        identity: "register",
        documents: [1],
        reason: "test",
        observations: [],
        sources: [],
        decisions: {},
        claims: [
          {
            id,
            status,
            kind: "workflow_step",
            reader: "read",
            verifier: "check",
            cutoffAt: "2026-01-06T00:00:00.000Z",
            focus: null,
            documentId: 1,
            value: {
              kind: "workflow_step",
              actor: "operators",
              action: "write entries",
              mode: "manual",
              input: null,
              tool: null,
              output: null,
            },
            fact: { proposal: { polarity: "affirmed" } },
            check: {
              context: { accountId },
              verdict: status,
              passage: {
                claimId: id,
                origin: "fixture",
                url: "https://kilns.example",
                excerpt: "SENTINEL-PRIVATE-EXCERPT",
                dated: "2026-01-04",
                observedAt: "2026-01-05T00:00:00.000Z",
              },
            },
          },
        ],
      },
    ],
  };
}
async function setup() {
  const file = workspace();
  const catalog = createOperationCatalog();
  let now = Date.parse("2026-01-07T00:00:00.000Z");
  const advance = () => {
    now += 5000;
  };
  const reopen = () => ({
    ...connect(file, catalog, {
      now: () => now,
      dependencies: { data: "test" },
    }),
    catalog,
  });
  const session = reopen();
  const ref = await save(session, studyGraph);
  const begin = async (status: "supported" | "contradicted") => {
    advance();
    const run = await session.workflow.start({
      ...ref,
      inputs: { cohort: fixture(status) },
      event: { id: crypto.randomUUID(), type: "test" },
    });
    await session.drain();
    return run.id;
  };
  const decide = async (id: string, choice = "approved") => {
    advance();
    const [hold] = await session.storage.holds(id);
    await session.storage.decide(hold.id, {
      by: "operator",
      choice,
      note: "SENTINEL-PRIVATE-NOTE",
    });
    await session.drain();
    return id;
  };
  const review = async (
    status: "supported" | "contradicted",
    choice = "approved",
  ) => decide(await begin(status), choice);
  const current = async () =>
    approvedLists(
      session.storage,
      (await session.storage.runs()).map((run, i) => ({ run, number: i + 1 })),
    );
  const change = async () => {
    await review("supported");
    const causedBy = await review("contradicted");
    const lists = await current();
    const [{ choice }] = followUps(lists, name, "test");
    expect(choice.changes).toEqual(["workflow step 1/0/0/0 → 0/1/0/0"]);
    return { lists, causedBy };
  };
  return { session, advance, current, change, begin, decide };
}
it("orders reviews by decision time when two runs finish in reverse and refuses a tie for either approval", async () => {
  const { begin, decide, current } = await setup();
  const earlier = await begin("supported");
  const later = await begin("contradicted");
  await decide(later);
  await decide(earlier);
  const lists = await current();
  const [{ choice, causedBy }] = followUps(lists, name, "test");
  expect(causedBy).toBe(earlier);
  expect(choice.changes).toEqual(["workflow step 0/1/0/0 → 1/0/0/0"]);
  for (const item of lists)
    expect(
      followUps(
        [
          ...lists,
          {
            ...item,
            entry: {
              ...item.entry,
              run: "run-" + crypto.randomUUID(),
              review: "f".repeat(64),
            },
          },
        ],
        name,
        "test",
      ),
    ).toEqual([]);
});
it("two separately approved packets from one run remain distinct and never trigger a comparison", async () => {
  const { session, advance, current } = await setup();
  const both = graph(
    "two-approvals",
    { first: port("cohort"), second: port("cohort") },
    Object.fromEntries(
      ["first", "second"].flatMap((key) =>
        ["approved", "needsResearch", "rejected"].map((choice) => [
          key + choice,
          port("packet", false),
        ]),
      ),
    ),
    [op("first", "review-packet"), op("second", "review-packet")],
    ["first", "second"].flatMap((key) => [
      "input." + key + " > " + key + ".cohort",
      ...["approved", "needsResearch", "rejected"].map(
        (choice) => key + "." + choice + " > output." + key + choice,
      ),
    ]),
  );
  const ref = await save(session, both);
  const run = await session.workflow.start({
    ...ref,
    event: { id: crypto.randomUUID(), type: "test" },
    inputs: { first: fixture("supported"), second: fixture("contradicted") },
  });
  await session.drain();
  for (const key of ["second", "first"]) {
    const hold = (await session.storage.holds(run.id)).find((h) =>
      h.path.includes(key),
    )!;
    advance();
    await session.storage.decide(hold.id, {
      choice: "approved",
      by: "operator",
      note: "",
    });
    await session.drain();
  }
  const lists = await current();
  expect(lists).toHaveLength(2);
  expect(lists[0].approvedAt).not.toBe(lists[1].approvedAt);
  expect(lists[0].entry.review).not.toBe(lists[1].entry.review);
  expect(followUps(lists, ref.graph, "test")).toEqual([]);
});
it("a replacement company or an added unknown company cannot trigger a coverage task", async () => {
  const { change } = await setup();
  const { lists } = await change();
  const [before, after] = lists;
  const row = after.entry.rows[0];
  const replacement = { ...row, accountId: "GB:00000222", key: "GB:00000222" };
  for (const rows of [
    [replacement],
    [row, { ...replacement, status: "unknown" as const, claims: [] }],
  ]) {
    expect(
      followUps(
        [before, { ...after, entry: { ...after.entry, rows } }],
        name,
        "test",
      ),
    ).toEqual([]);
  }
  expect(
    followUps(
      [before, after, { ...before, approvedAt: before.approvedAt - 100 }],
      name,
      "test",
    ),
  ).toEqual([]);
});
