import { expect, onTestFinished, test } from "vitest";
import { planEnrichment } from "../../lib/agents/graph-builder/research";
import { Ingest } from "../../lib/ingest/store";
import { evaluatePlanning } from "../../lib/mcp/evaluate-planning";
import { Store } from "../../lib/store";
import { toJson } from "../../lib/workflow/json";
import type { Run } from "../../lib/workflow/storage";
import { enrichmentStudyOperations } from "../../lib/workflow-operations/investigator";
import {
  digest,
  market,
  sealCohort,
  type Company,
} from "../../lib/workflow-operations/values";
import { testDependencies } from "../../lib/workflow-test-data";
import { catalogOf, emit, op, operation, port } from "./fixture";
import { connect, save, workspace } from "./workspace";

// Labels are fixed before running either planner. An unresolved handoff warrants
// an owner check. Evidence against it warrants a check for existing automation.
const owner = {
  first: ["work_volume", "staffing_role"],
  priority: ["staffing_role"],
  stops: ["finished"],
};
const automation = {
  first: ["existing_solution"],
  priority: ["existing_solution"],
  stops: ["finished"],
};
const suite = (before: string, after: string) => ({
  labeler: "fixture-review",
  cases: [
    { run: before, ...owner },
    { run: after, ...automation },
  ],
  pairs: [{ before, after }],
});
const asOf = "2026-01-01T00:00:00.000Z";
const goal = "What could explain a delay in processing returns?";

function sample(scenario: string) {
  const company: Company = {
    accountId: "GB:00000032",
    row: { company_name: "Fixture Repairs" },
    identity: "register",
    documents: [],
    reason: "Fixture",
    observations: [],
    sources: [],
    decisions: {},
    claims: [],
  };
  if (scenario === "contrary" || scenario === "supported")
    company.claims.push({
      id: digest("handoff"),
      kind: "workflow_step",
      documentId: 1,
      cutoffAt: asOf,
      focus: null,
      reader: "reader",
      verifier: "verifier",
      status: scenario === "contrary" ? "contradicted" : "supported",
      value: null,
      fact: null,
      check: null,
    });
  return sealCohort({
    input: digest(scenario),
    market: market.parse({
      name: "Equipment returns",
      question: goal,
      jurisdiction: "GB",
      industries: ["43220"],
    }),
    members: scenario === "empty" ? [] : [company],
    excluded: [],
    held: [],
    coverage: [],
    rules: [],
  });
}

async function setup() {
  const file = workspace();
  const store = new Store(file);
  onTestFinished(() => store.db.close());
  const dependencies = testDependencies(store, new Ingest(store));
  const source = operation(
    "sample",
    {
      inputs: { scenario: port("text") },
      outputs: { cohort: port("cohort") },
    },
    async (_, { inputs }) =>
      emit(toJson(sample(String(inputs.scenario))), "cohort"),
  );
  const catalog = catalogOf(source, ...enrichmentStudyOperations(dependencies));
  const session = connect(file, catalog, { dependencies: { data: "test" } });
  const {
    definitions: [body, root],
  } = planEnrichment(
    {
      prefix: "returns",
      market: "Equipment returns",
      goal,
      rounds: 2,
      lessons: [],
    },
    catalog,
    [],
  );
  // Replace discovery only. The saved graph still measures the cohort, calls
  // the fixture designer and critic, journals the calls and emits experiments.
  root.inputs.scenario = port("text");
  root.nodes.push(op("sample"));
  root.edges.push(
    {
      id: "condition",
      from: { node: "input", port: "scenario" },
      to: { node: "sample", port: "scenario" },
    },
    {
      id: "sample",
      from: { node: "sample", port: "cohort" },
      to: { node: "gaps", port: "cohort" },
    },
  );
  const ref = await save(session, body, root);
  async function run(scenario: string) {
    const { id } = await session.workflow.start({
      ...ref,
      asOf,
      inputs: { scenario },
      event: { id: scenario, type: "test.requested" },
      grants: [{ id: "model.call", budgetMicros: 1_000_000 }],
    });
    await session.drain();
    expect(await session.storage.run(id)).toMatchObject({
      status: "complete",
      error: null,
    });
    return id;
  }
  return { ...session, run };
}

test("scores changed evidence against independent first-action, priority and stop labels", async () => {
  const { storage, workflow, run } = await setup();
  const before = await run("unknown");
  const after = await run("contrary");
  const args = suite(before, after);
  const report = await evaluatePlanning(storage, args);
  expect(report).toMatchObject({
    dataMode: "test",
    calls: 16,
    reportedCostMicros: 0,
    unknownCostCalls: 0,
    accuracy: { numerator: 2, denominator: 2, value: 1 },
    adaptation: { numerator: 1, denominator: 1, value: 1 },
    pairs: [{ dimension: "workflow_step", actionChanged: true, pass: true }],
    cases: [
      { pass: true, observed: { first: "staffing_role" } },
      { pass: true, observed: { priority: "existing_solution" } },
    ],
  });
  expect(JSON.stringify(report)).not.toMatch(
    /Fixture Repairs|registration number/,
  );
  expect(await workflow.replay(after)).toMatchObject({ status: "same" });
  expect(await evaluatePlanning(storage, args)).toEqual(report);
  const optional = suite(before, after);
  optional.cases[1] = {
    run: after,
    first: ["staffing_role", "existing_solution"],
    priority: ["staffing_role", "existing_solution"],
    stops: ["finished"],
  };
  expect(await evaluatePlanning(storage, optional)).toMatchObject({
    accuracy: { value: 1 },
    adaptation: { value: 0 },
    pairs: [{ actionChanged: true, changeRequired: false }],
  });
  args.cases[1].priority = ["work_volume"];
  expect(await evaluatePlanning(storage, args)).toMatchObject({
    accuracy: { value: 0.5 },
    adaptation: { value: 0 },
    pairs: [{ actionChanged: true, pass: false }],
  });
});

test("keeps empty cohorts in the denominator and distinguishes no proposal from abstention", async () => {
  const { storage, run } = await setup();
  const empty = await run("empty");
  const planned = await run("unknown");
  const args = {
    labeler: "fixture-review",
    cases: [
      { run: empty, ...owner },
      { run: planned, first: [], priority: [], stops: ["abstained"] },
    ],
  };
  expect(await evaluatePlanning(storage, args)).toMatchObject({
    accuracy: { denominator: 2, value: 0 },
    proposalCoverage: { denominator: 2, value: 0.5 },
    adaptation: { denominator: 0, value: null },
    abstention: { value: 0 },
    falseStops: 1,
    failedAbstentions: 1,
    cases: [
      { companies: 0, calls: 0, observed: { stop: "empty cohort" } },
      { checks: { stop: false } },
    ],
  });
});

test("rejects unverified runs, injected answers, duplicate labels and spurious changes", async () => {
  const { storage, run } = await setup();
  const before = await run("unknown");
  const after = await run("other-receipt");
  const args = suite(before, after);
  await expect(evaluatePlanning(storage, args)).rejects.toThrow(
    /exactly one company/,
  );
  for (const change of [
    { cases: [args.cases[0], args.cases[0]] },
    { cases: [{ ...args.cases[0], observed: "staffing_role" }], pairs: [] },
    { pairs: [{ before, after: "missing" }] },
    {
      pairs: [
        { before, after },
        { before: after, after: before },
      ],
    },
    { cases: [{ ...args.cases[0], run: "missing" }], pairs: [] },
  ])
    await expect(
      evaluatePlanning(storage, { ...args, ...change }),
    ).rejects.toThrow();
  const stored = (await storage.run(after))!;
  const altered = (changes: Partial<Run>) =>
    evaluatePlanning(
      {
        run: async (id) =>
          id === after ? { ...stored, ...changes } : storage.run(id),
        outcomes: (id) => storage.outcomes(id),
        effects: (id) => storage.effects(id),
      },
      args,
    );
  await expect(altered({ status: "held" })).rejects.toThrow(/complete/);
  await expect(altered({ outputs: {} })).rejects.toThrow(/experiments/);
  await expect(
    altered({ outputs: (await storage.run(before))!.outputs }),
  ).rejects.toThrow(/inconsistent/);
  await expect(altered({ revision: 2 })).rejects.toThrow(/revision/);
  await expect(
    altered({
      manifest: { ...stored.manifest, dependencies: { data: "live" } },
    }),
  ).rejects.toThrow(/provenance/);
});
