import { expect } from "vitest";
import { Workflow, type WorkflowStorage } from "../../lib/workflow";
import {
  createOperationCatalog,
  portTypes,
  type OperationDependencies,
} from "../../lib/workflow-operations";
import { digest } from "../../lib/workflow-operations/values";
import { ApprovalConflict } from "../../lib/ingest/approval";
import type { Plan } from "../../lib/ingest/plan";
import { graph, op, port } from "../workflow/fixture";

type Sources = NonNullable<OperationDependencies["ingest"]>;
const allow = ["site", "search"];
function definition(id: string, collect: boolean, question: string) {
  const output = collect ? "source-run" : "approved-sources";
  return graph(
    id,
    {},
    { result: port(output) },
    [
      op("market", "define-market", {
        name: "Lending",
        question,
        jurisdiction: "GB",
        industries: ["91020"],
      }),
      op("choose", "define-sources", {
        clues: ["catalogue"],
        against: ["withdrawal"],
        sources: [
          {
            kind: "website",
            id: "site",
            seeds: ["https://archive.invalid/list/a"],
            path: "/list",
            pages: 2,
            depth: 0,
          },
          {
            kind: "search",
            id: "search",
            queries: ["catalogue withdrawals"],
            results: 2,
            read: 0,
            exclude: [],
            account: false,
          },
        ],
      }),
      ...(collect ? [op("collect", "collect-sources")] : []),
    ],
    [
      "market.market > choose.market",
      ...(!collect
        ? ["choose.sources > output.result"]
        : [
            "choose.sources > collect.sources",
            "collect.collected > output.result",
            "collect.partial > output.result",
            "collect.unknown > output.result",
          ]),
    ],
  );
}

// Exercise the real compiler, saved revisions, grants, runner, and effect journal.
// At the worker boundary stop the actual ingest run before any acquisition.
export async function sourceApprovalJourney(
  storage: WorkflowStorage,
  ingest: Sources,
) {
  const dispatched: number[] = [];
  let loseAcknowledgement = false;
  const stop = async (id: number) => {
    const { epoch } = await ingest.run(id);
    await ingest.control(id, "stop", epoch);
  };
  const catalog = createOperationCatalog({
    ingest,
    driveSources: async (id) => {
      dispatched.push(id);
      await stop(id);
      if (loseAcknowledgement) throw Error("Interrupted after local stop");
    },
  });
  const workflow = new Workflow({ catalog, storage });
  async function finish(id: string) {
    while (await workflow.work());
    return (await storage.run(id))!;
  }
  let order = 0;
  async function setup(id: string, question: string) {
    const planGraph = definition(id + "-plan", false, question);
    const collectGraph = definition(id, true, question);
    expect(await workflow.check(planGraph)).toEqual([]);
    expect(await workflow.check(collectGraph)).toEqual([]);
    const proposal = await workflow.start({
      ...(await workflow.save(planGraph, 0)),
      event: { id: "plan-" + id, type: "manual" },
      inputs: {},
    });
    const plan = portTypes["approved-sources"].parse(
      (await finish(proposal.id)).outputs?.result,
    ).plan;
    const ref = await workflow.save(collectGraph, 0);
    const start = (grant = true) =>
      workflow.start({
        ...ref,
        event: { id: "collect-" + ++order, type: "manual" },
        inputs: {},
        grants: grant ? [{ id: "source.read", budgetMicros: 0 }] : [],
      });
    return { plan, start };
  }
  const first = await setup("prior", "Which objects are available?");
  await expect(first.start(false)).rejects.toThrow("Grant first");
  const r1 = await ingest.save(first.plan, 0);
  const later = await ingest.save(changed(first.plan), 1);
  expect(await ingest.version(later)).toMatchObject({ revision: 2 });
  const completed = await finish((await first.start()).id);
  expect(completed.status).toBe("complete");
  const saved = portTypes["source-run"].parse(completed.outputs?.result);
  expect(saved).toMatchObject({ version: r1, status: "stopped" });
  expect(dispatched).toEqual([saved.run]);
  expect((await ingest.run(saved.run)).version).toBe(r1);
  expect(await ingest.version(r1)).toEqual(first.plan);
  expect(await ingest.branches(saved.run)).toMatchObject([
    { requests: 0 },
    { requests: 0 },
  ]);

  const drift = await setup("drift", "Where were returns reported?");
  await ingest.save(changed(drift.plan), 0);
  // A manual restoration has the same settings but a different revision.
  await ingest.save(drift.plan, 1);
  const before = await ingest.runs();
  const refused = await finish((await drift.start()).id);
  expect(refused.status).toBe("failed");
  expect(refused.error).toContain("original permissions");
  expect(await storage.holds(refused.id)).toHaveLength(0);
  expect(await storage.effects(refused.id)).toMatchObject([
    { state: "done", value: { refused: true }, costMicros: 0 },
  ]);
  expect(await ingest.runs()).toEqual(before);
  expect(dispatched).toEqual([saved.run]);

  // Simulate lost acknowledgement with an actual earlier run at this path.
  for (const conflict of [
    "version",
    "source",
    "step",
    "duplicate",
    "matching",
  ]) {
    const pending = await first.start();
    const prior = await ingest.start(
      conflict === "version" ? later : r1,
      conflict === "source" ? ["site"] : allow,
      conflict === "step",
      digest([pending.id, ["collect"]]),
    );
    await stop(prior);
    if (conflict === "duplicate")
      await ingest.event(
        prior,
        null,
        "Run started",
        JSON.parse((await ingest.events(prior, 0))[0].detail),
      );
    const actual = await finish(pending.id);
    if (conflict === "matching") {
      expect(actual.status).toBe("complete");
      expect(actual.outputs?.result).toMatchObject({ run: prior, version: r1 });
    } else {
      expect(actual.status).toBe("failed");
      expect(actual.error).toContain("original permissions");
    }
    expect(dispatched).toEqual([saved.run]);
  }
  // A fresh, unconflicted review can still save and start normally.
  const fresh = await setup("fresh", "Which notices were published this week?");
  const recovered = await finish((await fresh.start()).id);
  expect(recovered.status).toBe("complete");
  const result = portTypes["source-run"].parse(recovered.outputs?.result);
  expect(dispatched).toEqual([saved.run, result.run]);
  expect(await ingest.version(result.version)).toEqual(fresh.plan);

  // Lose the response after a durable stop, change the manual version,
  // and resolve the real effect hold. A retry must find the original run.
  loseAcknowledgement = true;
  const interrupted = await finish((await fresh.start()).id);
  expect(interrupted.status).toBe("held");
  const [hold] = await storage.holds(interrupted.id);
  expect(hold.kind).toBe("effect");
  const stopped = dispatched[2];
  expect((await ingest.run(stopped)).status).toBe("stopped");
  await ingest.save(changed(fresh.plan), 1);
  await storage.decide(hold.id, {
    by: "reviewer",
    choice: "retry",
    note: "Checked stopped collection",
  });
  const resumed = await finish(interrupted.id);
  expect(resumed.status).toBe("complete");
  expect(resumed.outputs?.result).toMatchObject({
    run: stopped,
    version: result.version,
  });
  expect(await storage.effects(interrupted.id)).toMatchObject([
    { attempt: 1, state: "unknown" },
    { attempt: 2, state: "done" },
  ]);

  const effects = await storage.effects(completed.id);
  const offline = new Workflow({
    storage,
    catalog: createOperationCatalog({ ingest }),
  });
  expect(await offline.replay(completed.id)).toMatchObject({
    status: "same",
    changes: [],
    missing: [],
  });
  expect(await storage.effects(completed.id)).toEqual(effects);
  expect(await offline.replay(interrupted.id)).toMatchObject({
    status: "same",
    changes: [],
    missing: [],
  });
  expect(dispatched).toEqual([saved.run, result.run, stopped]);
  return { plan: first.plan, saved, completed, offline };
}

function changed(plan: Plan): Plan {
  return {
    ...plan,
    limits: { ...plan.limits, attempts: 3 },
    sources: plan.sources.map((s) =>
      s.kind === "website"
        ? { ...s, path: "/other", seeds: ["https://other.invalid/other/b"] }
        : s,
    ),
  };
}

export async function checkStartRetry(ingest: Sources, plan: Plan) {
  const pin = (await ingest.versionId(plan.name, 1))!;
  const nonce = "same-initial-request";
  const id = await ingest.start(pin, allow, true, nonce);
  await ingest.control(id, "pause", 1);
  await ingest.control(id, "resume", 2);
  expect((await ingest.run(id)).status).toBe("running");
  expect(await ingest.start(pin, [...allow].reverse(), true, nonce)).toBe(id);
  const start = async (ids: string[], step: boolean) =>
    ingest.start(pin, ids, step, nonce);
  await expect(start(["search"], true)).rejects.toThrow(ApprovalConflict);
  await expect(start(allow, false)).rejects.toThrow(ApprovalConflict);
  await ingest.control(id, "stop", 3);
  expect(await start(allow, true)).toBe(id);
}
