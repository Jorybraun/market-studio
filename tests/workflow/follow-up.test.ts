import { handle } from "../../lib/workflow-api";
import { mockModel } from "eve/evals";
import { it, expect, onTestFinished, vi } from "vitest";
import { Store } from "../../lib/store";
import { Ingest } from "../../lib/ingest/store";
import { createOperationCatalog } from "../../lib/workflow-operations";
import { researchModelRefs } from "../../lib/workflow-operations/models";
import { testDependencies } from "../../lib/workflow-test-data";
import { approvedLists } from "../../lib/workflow/reviewed-lists";
import {
  followUps,
  followUpTasks,
  queueFollowUp,
} from "../../lib/workflow/follow-up-queue";
import { LeaseLost } from "../../lib/workflow/storage";
import { graph, op, port } from "./fixture";
import { connect, save, workspace } from "./workspace";

const goal = "Which operating process should we investigate next?";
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
async function setup(expensive = false) {
  const file = workspace();
  const store = new Store(file);
  onTestFinished(() => store.db.close());
  const dependencies = testDependencies(store, new Ingest(store));
  const models = new Map(dependencies.agentModels);
  const reader = models.get(researchModelRefs.reader)!;
  const languageModel = vi.fn(reader.languageModel!);
  models.set(researchModelRefs.reader, {
    ...reader,
    languageModel,
    version: {
      ...reader.version,
      price: expensive ? { input: 1000, output: 1000 } : reader.version.price,
    },
  });
  const catalog = createOperationCatalog({
    ...dependencies,
    agentModels: models,
  });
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
    const request = {
      before: choice.before,
      after: choice.after,
      goal,
      budgetCents: 50,
      grant: "model.call" as const,
    };
    const queue = (server = session) =>
      queueFollowUp(server, lists, name, "test", request);
    return { lists, request, causedBy, queue };
  };
  const offline = () => {
    const dispatch = vi.fn(() => {
      throw Error("Unexpected provider call during replay");
    });
    for (const [name, model] of models)
      models.set(name, { ...model, languageModel: () => mockModel(dispatch) });
    return { ...reopen(), dispatch };
  };
  return {
    session,
    review,
    current,
    advance,
    reopen,
    change,
    languageModel,
    offline,
    begin,
    decide,
    dependencies,
  };
}
it("a changed approval queues one pinned task, waits for review and replays both official Eve roles after a worker restart", async () => {
  const { session, change, advance, reopen, languageModel, offline } =
    await setup();
  const { queue, causedBy } = await change();
  const [first, duplicate] = await Promise.all([queue(), queue()]);
  expect(first.id).toBe(duplicate.id);
  expect(first.event.causedBy).toBe(causedBy);
  expect(first.grants).toEqual([{ id: "model.call", budgetMicros: 500000 }]);
  expect(JSON.stringify(first.inputs)).not.toContain("SENTINEL");
  expect(JSON.stringify(first.inputs)).not.toContain(accountId);
  const prior = (await session.storage.claim(1000))!.lease;
  advance();
  const worker = reopen();
  await worker.drain();
  await expect(
    session.storage.finish(prior, "complete", { outputs: {} }),
  ).rejects.toBeInstanceOf(LeaseLost);
  const [hold] = await worker.storage.holds(first.id);
  expect(hold.reason).toContain(goal);
  expect(hold.payload).toMatchObject({
    before: { run: expect.stringMatching(/^run-/) },
    after: { run: causedBy },
    market: "Fictional kilns",
    budgetCents: 50,
    mode: "test",
  });
  const input = first.inputs.change as { study: unknown; review: unknown };
  expect(input.review).toEqual(hold.payload);
  for (const privateValue of [
    causedBy,
    "Fictional kilns",
    "How is firing recorded?",
    "SENTINEL",
  ])
    expect(JSON.stringify(input.study)).not.toContain(privateValue);
  expect(await worker.storage.effects(first.id)).toHaveLength(0);
  expect(languageModel).not.toHaveBeenCalled();
  const original = await worker.storage.graph(first);
  await worker.workflow.save({ ...original!, name: "A new draft" }, 1);
  await worker.storage.decide(hold.id, {
    by: "operator",
    note: "",
    choice: "plan",
  });
  const restarted = reopen();
  await restarted.drain();
  const result = await queue(restarted);
  expect(result).toMatchObject({
    id: first.id,
    status: "complete",
    revision: 1,
    outputs: {
      experiments: {
        history: [
          { review: { verdict: "revise" } },
          { review: { verdict: "shortlist" } },
        ],
      },
    },
  });
  const effects = await restarted.storage.effects(first.id);
  expect(effects).toHaveLength(8);
  for (const effect of effects)
    expect(effect.receipt).toMatchObject({ framework: "eve@1.30.0" });
  const replay = offline();
  expect(await replay.workflow.replay(first.id)).toMatchObject({
    status: "same",
  });
  expect(replay.dispatch).not.toHaveBeenCalled();
  expect(await restarted.storage.effects(first.id)).toEqual(effects);
});
it("a dismissed or cancelled task stays closed on redelivery with no model effects", async () => {
  for (const cancel of [true, false]) {
    const { session, change } = await setup();
    const { queue } = await change();
    const run = await queue();
    await session.drain();
    const [hold] = await session.storage.holds(run.id);
    if (cancel) await session.storage.cancel(run.id);
    else
      await session.storage.decide(hold.id, {
        by: "operator",
        choice: "dismiss",
        note: "",
      });
    await session.drain();
    expect(await queue()).toMatchObject({
      id: run.id,
      status: cancel ? "cancelled" : "complete",
    });
    expect(await session.storage.effects(run.id)).toHaveLength(0);
  }
});
it("unchanged coverage, an older trigger, ambiguous approvals and other data modes remain idle", async () => {
  const { session, review, current, change } = await setup();
  const { lists, request } = await change();
  expect(followUps(lists, name, "live")).toEqual([]);
  expect(followUps(lists, "another", "test")).toEqual([]);
  expect(followUps([...lists, ...lists], name, "test")).toEqual([]);
  await review("supported", "rejected");
  expect(followUps(await current(), name, "test")).toHaveLength(1);
  await review("contradicted");
  const same = await current();
  expect(followUps(same, name, "test")).toEqual([]);
  await expect(
    queueFollowUp(session, same, name, "test", request),
  ).rejects.toThrow("unavailable");
  await expect(
    queueFollowUp(session, lists, name, "test", {
      ...request,
      budgetCents: 101,
    }),
  ).rejects.toThrow();
  expect(await session.storage.graphs()).toHaveLength(1);
});
it("a costlier designer stops at the card limit before dispatch and the budget decision replays", async () => {
  const { session, change, reopen } = await setup(true);
  const { queue } = await change();
  const run = await queue();
  await session.drain();
  const [hold] = await session.storage.holds(run.id);
  await session.storage.decide(hold.id, {
    by: "operator",
    choice: "plan",
    note: "",
  });
  await session.drain();
  expect(await queue()).toMatchObject({
    status: "complete",
    outputs: { experiments: { stop: "budget" } },
  });
  expect(await session.storage.effects(run.id)).toHaveLength(0);
  expect(await reopen().workflow.replay(run.id)).toMatchObject({
    status: "same",
  });
});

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
it("a stale simulation or live dashboard cannot inspect or queue work in the other mode", async () => {
  const { change, session, dependencies } = await setup();
  const { request } = await change();
  const server = { ...session, dependencies, models: { missing: [] } };
  const signal = new AbortController().signal;
  const workspace = crypto.randomUUID();
  for (const mode of ["test", "live"] as const) {
    vi.stubEnv("STUDIO_TEST_DATA", mode === "test" ? "0" : "1");
    try {
      await expect(
        handle(
          server,
          { op: "followUps", mode, graph: name, workspace },
          signal,
        ),
      ).rejects.toThrow("modes differ");
      await expect(
        handle(
          server,
          { op: "queueFollowUp", mode, graph: name, workspace, request },
          signal,
        ),
      ).rejects.toThrow("modes differ");
    } finally {
      vi.unstubAllEnvs();
    }
  }
  expect(await session.storage.graphs()).toHaveLength(1);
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

it("a late retry returns the original cancelled task after the next approval and never queues another", async () => {
  const { session, change, review, current } = await setup();
  const { queue, request } = await change();
  const first = await queue();
  await session.storage.cancel(first.id);
  await review("supported");
  const newer = await current();
  const retried = await queueFollowUp(session, newer, name, "test", request);
  expect(retried).toMatchObject({ id: first.id, status: "cancelled" });
  expect(
    (await session.storage.runs()).filter((run) => run.graph === first.graph),
  ).toHaveLength(1);
});
it("hosted requests cannot inspect or create follow-up tasks, including direct commands", async () => {
  const { session, change, dependencies } = await setup();
  const { queue, request } = await change();
  const server = { ...session, dependencies, models: { missing: [] } };
  const signal = new AbortController().signal;
  const workspace = crypto.randomUUID();
  vi.stubEnv("STUDIO_HOSTED", "1");
  const reads = vi.spyOn(session.storage, "runs");
  try {
    await expect(
      handle(
        server,
        { op: "followUps", mode: "test", graph: name, workspace },
        signal,
      ),
    ).rejects.toThrow("local Studio only");
    await expect(
      handle(
        server,
        { op: "queueFollowUp", mode: "test", graph: name, workspace, request },
        signal,
      ),
    ).rejects.toThrow("local Studio only");
    await expect(queue()).rejects.toThrow("local Studio only");
    expect(reads).not.toHaveBeenCalled();
    expect(await session.storage.graphs()).toHaveLength(1);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("a manual run cannot present a lower approval cap than its immutable model grant", async () => {
  const { session, change } = await setup();
  const { queue } = await change();
  const original = await queue();
  await session.storage.cancel(original.id);
  const run = await session.workflow.start({
    graph: original.graph,
    revision: original.revision,
    inputs: original.inputs,
    event: { type: original.event.type, id: "manual-mismatch" },
    grants: [{ id: "model.call", budgetMicros: 1000000 }],
  });
  await session.drain();
  expect(await session.storage.run(run.id)).toMatchObject({
    status: "failed",
    error: expect.stringContaining("run grant"),
  });
  expect(await session.storage.holds(run.id)).toEqual([]);
  expect(await session.storage.effects(run.id)).toEqual([]);
});

it("the originating dashboard keeps a cancelled task after new approvals without exposing it to another market or mode", async () => {
  const { session, change, review } = await setup();
  const { queue } = await change();
  const run = await queue();
  await session.storage.cancel(run.id);
  await review("supported");
  const runs = await session.storage.runs();
  const tasks = followUpTasks(runs, name, "test");
  expect(tasks).toMatchObject([
    {
      run: run.id,
      goal,
      status: "cancelled",
      market: "Fictional kilns",
      budgetCents: 50,
    },
  ]);
  expect(JSON.stringify(tasks)).not.toContain("SENTINEL");
  expect(followUpTasks(runs, name, "live")).toEqual([]);
  expect(followUpTasks(runs, "other", "test")).toEqual([]);
  expect(
    followUpTasks(
      [{ ...run, event: { ...run.event, id: "unrelated" } }],
      name,
      "test",
    ),
  ).toEqual([]);
});
