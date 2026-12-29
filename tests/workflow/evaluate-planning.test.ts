import { expect, onTestFinished, test } from "vitest";
import { planEnrichment } from "../../lib/agents/graph-builder/research";
import { Ingest } from "../../lib/ingest/store";
import { evaluatePlanning } from "../../lib/mcp/evaluate-planning";
import {
  agentVersion,
  readFact,
  verifyFact,
  type ResearchInput,
} from "../../lib/research";
import { sha256 } from "../../lib/research/passages";
import { Store } from "../../lib/store";
import { toJson } from "../../lib/workflow/json";
import type { Effect, Run } from "../../lib/workflow/storage";
import { nativeStudyOperations } from "../../lib/workflow-operations/eve-study";
import { enrichmentStudyOperations } from "../../lib/workflow-operations/investigator";
import { researchModelRefs } from "../../lib/workflow-operations/models";
import {
  digest,
  market,
  sealCohort,
  type Claim,
  type Company,
} from "../../lib/workflow-operations/values";
import { testDependencies } from "../../lib/workflow-test-data";
import { catalogOf, emit, op, operation, port } from "./fixture";
import { connect, save, workspace } from "./workspace";

// Scripted development labels. A manual or unresolved handoff warrants an
// owner check. Evidence against it warrants a check for existing automation.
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

type FixtureOptions = {
  native?: boolean;
  alterClaim?: (claim: Claim) => void;
  origin?: "fixture" | "live";
  url?: string;
  abstain?: boolean;
};

// Exercise the reader and verifier contracts with one controlled negation.
// The reader makes the same proposal. Only the second passage contradicts it.
async function handoff(
  company: Company,
  contrary: boolean,
  options: FixtureOptions,
) {
  const kind = "workflow_step";
  const text = contrary
    ? "The returns desk does not log returns by hand."
    : "The returns desk logs returns by hand.";
  const passage = { excerpt: text, locator: { start: 0, end: text.length } };
  const document = {
    id: 1,
    source: "site",
    kind: "page" as const,
    url: options.url ?? "https://returns.example/process",
    publisher: company.row.company_name,
    title: "Returns process",
    observed: asOf,
    dated: null,
    dateBasis: null,
    hash: sha256(text),
    origin: options.origin ?? "fixture",
    mentions: [],
    change: "new" as const,
    raw: text,
    text,
    receipt: { request: "returns" },
  };
  const input: ResearchInput = {
    accountId: company.accountId,
    accountName: company.row.company_name,
    claimId: digest([company.accountId, kind, document.id, null, "reader"]),
    cutoffAt: asOf,
    definition: { kind, revision: 1 },
    readerVersion: agentVersion("reader", "reader", kind),
    verifierVersion: agentVersion("verifier", "verifier", kind),
    snapshot: {
      document,
      run: 1,
      receiptId: digest(document.receipt),
      sourceRevision: 1,
      connectorRevision: 1,
      normalizationVersion: 1,
      textHash: sha256(text),
      coverage: "complete",
      permitted: true,
    },
  };
  const value = {
    kind,
    actor: "The returns desk",
    action: "logs returns by hand",
    mode: "manual",
    input: null,
    output: null,
    tool: null,
  };
  const fact = await readFact(input, {
    version: input.readerVersion,
    complete: async () =>
      JSON.stringify({
        state: "observed",
        applicability: "applicable",
        polarity: "affirmed",
        eventTime: null,
        value,
        passage,
      }),
  });
  const check = await verifyFact(input, fact, {
    version: input.verifierVersion,
    complete: async () =>
      JSON.stringify({
        verdict: contrary ? "contradicted" : "supported",
        reason: contrary ? "negation" : "entailed",
        probabilities: {
          supported: contrary ? 0 : 1,
          contradicted: contrary ? 1 : 0,
          unknown: 0,
        },
        passage,
      }),
  });
  company.observations.push({
    id: digest(document.id),
    family: "website",
    source: document.source,
    documentId: document.id,
    url: document.url,
    observed: document.observed,
    eventAt: null,
    value: { title: document.title },
    receiptId: input.snapshot.receiptId,
  });
  const claim: Claim = {
    id: input.claimId,
    kind,
    documentId: document.id,
    cutoffAt: asOf,
    focus: null,
    reader: "reader",
    verifier: "verifier",
    status: check.verdict,
    value,
    fact: toJson({ ...fact, createdAt: asOf }),
    check: toJson({ ...check, checkedAt: asOf }),
  };
  options.alterClaim?.(claim);
  company.claims.push(claim);
}

async function sample(scenario: string, options: FixtureOptions) {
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
    await handoff(company, scenario === "contrary", options);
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

async function setup(options: FixtureOptions = {}) {
  const file = workspace();
  const store = new Store(file);
  onTestFinished(() => store.db.close());
  const dependencies = testDependencies(store, new Ingest(store));
  if (options.abstain) {
    const models = new Map(dependencies.agentModels);
    models.set(researchModelRefs.reader, {
      ...models.get(researchModelRefs.reader)!,
      complete: async () => ({
        text: JSON.stringify({ action: "stop" }),
        costMicros: 0,
        receipt: "fixture-designer",
      }),
    });
    dependencies.agentModels = models;
  }
  const source = operation(
    "sample",
    {
      inputs: { scenario: port("text") },
      outputs: { cohort: port("cohort") },
    },
    async (_, { inputs }) =>
      emit(toJson(await sample(String(inputs.scenario), options)), "cohort"),
  );
  const catalog = catalogOf(
    source,
    ...enrichmentStudyOperations(dependencies),
    ...(options.native ? nativeStudyOperations(dependencies) : []),
  );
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
  await scoreEvidenceChange(false);
});

test("native Eve earns adaptation credit only when the changed passage requires a different decision", async () => {
  await scoreEvidenceChange(true);
});

async function scoreEvidenceChange(native: boolean) {
  const { storage, workflow, run } = await setup({ native });
  const before = await run("supported");
  const after = await run("contrary");
  if (native) {
    for (const id of [before, after]) {
      const effects = await storage.effects(id);
      expect(effects).toHaveLength(8);
      for (const effect of effects)
        expect(effect.receipt).toMatchObject({ framework: "eve@1.30.0" });
    }
  }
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
}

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
  expect(
    await evaluatePlanning(storage, {
      labeler: "fixture-review",
      cases: [{ run: empty, first: [], priority: [], stops: ["empty cohort"] }],
    }),
  ).toMatchObject({ calls: 0, accuracy: { value: 1 } });
});

test.each([
  ["status alone", { fact: null, check: null, value: null }],
  ["missing verifier", { check: null }],
  ["wrong document", { documentId: 2 }],
  ["wrong verdict", { status: "supported" }],
  ["changed proposition", { value: null }],
] as const)(
  "keeps %s unresolved and refuses adaptation credit",
  async (_, changes) => {
    const { storage, run } = await setup({
      alterClaim: (claim) => Object.assign(claim, changes),
    });
    const before = await run("unknown");
    const after = await run("contrary");
    expect((await storage.run(after))?.outputs?.experiments).toMatchObject({
      coverage: expect.arrayContaining([
        {
          kind: "workflow_step",
          supported: 0,
          contrary: 0,
          both: 0,
          unresolved: 1,
        },
      ]),
      history: expect.arrayContaining([
        expect.objectContaining({
          proposal: expect.objectContaining({ kind: "staffing_role" }),
        }),
      ]),
    });
    await expect(
      evaluatePlanning(storage, suite(before, after)),
    ).rejects.toThrow(/Ungrounded/);
  },
);

test.each([
  ["fixture", "https://returns.test/process", "live"],
  ["live", "https://returns.example/process", "live"],
  ["live", "https://returns.test/process", "test"],
] as const)(
  "rejects %s evidence at %s under a %s pin",
  async (origin, url, pin) => {
    const { storage, run } = await setup({ origin, url });
    const id = await run("contrary");
    const saved = (await storage.run(id))!;
    await expect(
      evaluatePlanning(
        {
          run: async () => ({
            ...saved,
            manifest: { ...saved.manifest, dependencies: { data: pin } },
          }),
          outcomes: (id) => storage.outcomes(id),
          effects: (id) => storage.effects(id),
        },
        {
          labeler: "fixture-review",
          cases: [{ run: id, ...automation }],
        },
      ),
    ).rejects.toThrow(/evidence disagrees with run provenance/);
  },
);

test("requires matching completed designer and independent critic receipts for every credited round", async () => {
  const { storage, run } = await setup();
  const id = await run("contrary");
  const effects = await storage.effects(id);
  const altered = (calls: Effect[]) =>
    evaluatePlanning(
      {
        run: (id) => storage.run(id),
        outcomes: (id) => storage.outcomes(id),
        effects: async () => calls,
      },
      {
        labeler: "fixture-review",
        cases: [{ run: id, ...automation }],
      },
    );
  const changeLast = (changes: Partial<Effect>) => [
    ...effects.slice(0, -1),
    { ...effects.at(-1)!, ...changes },
  ];
  expect(await altered([...effects].reverse())).toMatchObject({
    calls: 8,
    accuracy: { value: 1 },
  });
  for (const missing of [
    [],
    effects.slice(0, -1),
    effects.slice(4),
    effects.slice(1),
  ])
    await expect(altered(missing)).rejects.toThrow(/receipt/i);
  for (const changes of [
    { state: "unknown" },
    { grant: "source.read" },
    { receipt: null },
    { receipt: effects[0].receipt },
    { path: ["unrelated"] },
    { value: effects[3].value },
  ] satisfies Partial<Effect>[])
    await expect(altered(changeLast(changes))).rejects.toThrow(/receipt/i);
});

test("requires a recorded decision to abstain and replays it without a new call", async () => {
  const { storage, workflow, run } = await setup({ abstain: true });
  const id = await run("unknown");
  const args = {
    labeler: "fixture-review",
    cases: [{ run: id, first: [], priority: [], stops: ["abstained"] }],
  };
  expect(await evaluatePlanning(storage, args)).toMatchObject({
    calls: 1,
    accuracy: { value: 1 },
    abstention: { value: 1 },
  });
  expect(await workflow.replay(id)).toMatchObject({ status: "same" });
  await expect(
    evaluatePlanning(
      {
        run: (id) => storage.run(id),
        outcomes: (id) => storage.outcomes(id),
        effects: async () => [],
      },
      args,
    ),
  ).rejects.toThrow(/receipt/);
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
