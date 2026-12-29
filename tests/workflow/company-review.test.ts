import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, onTestFinished, test } from "vitest";
import {
  CompanySummary,
  companySummary,
} from "../../app/components/graph-studio/CompanySummary";
import type { RunSnapshot } from "../../app/components/graph-studio/model";
import { companyInvestigation } from "../../lib/agents/graph-builder/site-investigation";
import { Ingest } from "../../lib/ingest/store";
import { Store } from "../../lib/store";
import {
  dataDefinition,
  graphDefinition,
  SqliteWorkflowStorage,
  Workflow,
  type GraphDefinition,
  type Json,
} from "../../lib/workflow";
import {
  siteReview,
  verifiedCompanyOutputs,
} from "../../lib/workflow/company-review";
import { handle } from "../../lib/workflow-api";
import { createOperationCatalog } from "../../lib/workflow-operations";
import { testDependencies } from "../../lib/workflow-test-data";
import { graph, op } from "./fixture";
import reviewedDefinition from "./tam-investigate-v2.json";

const review = graphDefinition.parse(reviewedDefinition);
const report = review.outputs.result;
const observation = [
  "company",
  "process",
  "team",
  "clue",
  "counter",
  "eventDate",
  "question",
];
const fields = [...observation, "scopeQuestion", "scopeUrl", "outcome"];
const company = "Willow Linen";
const question = "What happens at dispatch?";
const url = "https://linen.example/dispatch";

// Exercise the actual journal, snapshot and summary with the scripted offline
// reader and verifier. No operator export, account or connected model needed.
async function studio(installed = review) {
  const store = new Store(":memory:");
  onTestFinished(() => store.db.close());
  const storage = new SqliteWorkflowStorage(store);
  function save(id: string, names: string[], base = 0) {
    storage.saveData(
      dataDefinition.parse({
        id,
        name: id,
        fields: names.map((name) => ({
          name,
          kind:
            name === "eventDate"
              ? "date"
              : ["page", "scopeUrl"].includes(name)
                ? "url"
                : "text",
        })),
      }),
      base,
    );
  }
  save("tam-target", ["company", "page", "question"]);
  save("tam-observation", observation);
  save("tam-observation", fields, 1);
  const dependencies = {
    ...testDependencies(store, new Ingest(store)),
    findData: (name: string, revision: number) => storage.data(name, revision),
  };
  const catalog = createOperationCatalog(dependencies);
  const workflow = new Workflow({
    storage,
    catalog,
    dependencies: { data: "test" },
  });
  const server = {
    workflow,
    storage,
    catalog,
    dependencies,
    models: { missing: [] },
  };
  await workflow.save({ ...review, name: "Earlier revision" }, 0);
  expect(await workflow.save(installed, 1)).toEqual(siteReview);

  async function run(
    definition: GraphDefinition,
    inputs: Record<string, Json> = {},
  ) {
    const ref =
      definition === installed
        ? siteReview
        : await workflow.save(definition, 0);
    const { id } = await workflow.start({
      ...ref,
      event: { id: "review", type: "fixture" },
      inputs,
      grants: ["source.read", "model.call"].map((id) => ({
        id,
        budgetMicros: 0,
      })),
    });
    await workflow.work();
    const snapshot = (await handle(
      server,
      {
        op: "snapshot",
        workspace: crypto.randomUUID(),
        run: id,
      },
      new AbortController().signal,
    )) as RunSnapshot;
    expect(snapshot.state).toBe("complete");
    return {
      snapshot,
      rows: companySummary(snapshot, definition),
      markup: renderToStaticMarkup(
        createElement(CompanySummary, { run: snapshot, graph: definition }),
      ),
    };
  }
  return { run, workflow, storage };
}

const copy = op("copy", "function", {
  inputs: [{ name: "claim", ...report }],
  outputs: [{ name: "result", type: report.type }],
  code: "return {output:'result', value:input.claim};",
});
const item = {
  company: { value: company, evidence: [] },
  page: { value: url, evidence: [] },
  question: { value: question, evidence: [] },
};

test("caller-supplied evidence in the same observation type stays unverified", async () => {
  const { run } = await studio();
  const pass = graph(
    "pass",
    { claim: report },
    { result: report },
    [copy],
    ["input.claim > copy.claim", "copy.result > output.result"],
  );
  const values: Record<string, string> = {
    company,
    process: "Dispatch",
    clue: "Invented passage",
    scopeQuestion: question,
    scopeUrl: url,
    outcome: "matched",
  };
  const claim = Object.fromEntries(
    fields.map((name) => {
      const value = values[name] ?? null;
      const evidence = value
        ? [
            {
              source: "linen.example",
              url,
              observedAt: "2026-01-01T00:00:00Z",
              quote: value,
            },
          ]
        : [];
      return [name, { value, evidence }];
    }),
  );
  const { snapshot, markup } = await run(pass, { claim });
  expect(snapshot.observations).toMatchObject([
    { key: "result", value: claim, verified: false },
  ]);
  expect(markup).toContain("0 with evidence");
  expect(markup).toContain("Unverified");
  expect(markup).not.toContain(values.clue);
  expect(markup).not.toContain("Inspect source");
});

test("a reviewed site counts only its own completed branch and replays offline", async () => {
  const { run, workflow, storage } = await studio();
  const plan = companyInvestigation(
    {
      company,
      graph: "linen",
      investigations: [
        {
          key: "dispatch",
          question,
          pages: ["https://linen.example/unavailable", url],
        },
        {
          key: "missing",
          question,
          pages: ["https://linen.example/unavailable"],
        },
        {
          key: "other",
          question,
          pages: ["https://company-00000011.example/"],
        },
      ],
    },
    review,
  );
  const { snapshot, markup, rows } = await run(plan);
  expect(rows.find((r) => r.key === "dispatch")?.match?.company.value).toBe(
    company,
  );
  expect(markup).toContain("Fictional test data");
  expect(markup).toContain("1 with evidence");
  expect(markup).toContain("2 unresolved");
  const historical = JSON.parse(
    JSON.stringify(snapshot).replaceAll(url, "https://x.com/example/status/1"),
  );
  const summary = companySummary(historical, plan);
  expect(summary[0].match).toBeNull();
  expect(summary[0].reason).toContain("independent source");
  expect(companySummary(snapshot, plan)[0].match).not.toBeNull();
  expect(markup).toContain("Check company and site attribution");
  expect(markup).toContain(
    "The dispatch team scans each clean linen cage at the depot.",
  );
  const effects = await storage.effects(snapshot.id);
  expect((await workflow.replay(snapshot.id)).status).toBe("same");

  const completed = (await storage.run(snapshot.id))!;
  const outcomes = await storage.outcomes(snapshot.id);
  const scout = effects.filter((e) => e.path.at(-1) === "q1-scout");
  expect(scout.filter((e) => e.key.startsWith("eve:read:"))).toHaveLength(2);
  const turns = scout.filter((e) => e.key.startsWith("eve:model:"));
  expect(turns).toHaveLength(3);
  for (const turn of turns) {
    expect(turn.receipt).toMatchObject({ framework: "eve@1.30.0" });
  }
  expect(await storage.effects(snapshot.id)).toEqual(effects);
  const accepted = effects.find(
    (e) => e.path.at(-1) === "verifier" && e.state === "done",
  )!;
  expect(accepted.key).toBe("step:1");
  const earlier = { ...accepted, value: { text: "malformed", costMicros: 0 } };
  const terminal = { ...accepted, key: "step:2" };
  const checked = (calls: typeof effects) =>
    verifiedCompanyOutputs(
      {
        graph: storage.graph.bind(storage),
        effects: async () => [
          ...effects.filter((e) => e !== accepted),
          ...calls,
        ],
      },
      completed,
      outcomes,
    );
  expect(await checked([earlier, terminal])).toEqual(new Set(["dispatch"]));
  expect(await checked([earlier])).toEqual(new Set());
  expect(await checked([earlier, { ...terminal, receipt: null }])).toEqual(
    new Set(),
  );
  for (const role of ["reader", "verifier"]) {
    for (const id of [" ", "not reported", " not reported ", "unknown"]) {
      const unreported = {
        graph: storage.graph.bind(storage),
        effects: async () =>
          effects.map((e) =>
            e.path.at(-1) === role
              ? { ...e, receipt: { ...(e.receipt as object), id } }
              : e,
          ),
      };
      expect(
        await verifiedCompanyOutputs(unreported, completed, outcomes),
      ).toEqual(new Set());
    }
  }
  expect(
    await checked([
      earlier,
      {
        ...terminal,
        value: {
          text: JSON.stringify({
            action: "answer",
            output: "evidence",
            value: {},
          }),
        },
      },
    ]),
  ).toEqual(new Set());
  for (const role of ["reader", "verifier", "page"]) {
    const missing = {
      graph: storage.graph.bind(storage),
      effects: async () => effects.filter((e) => e.path.at(-1) !== role),
    };
    expect(await verifiedCompanyOutputs(missing, completed, outcomes)).toEqual(
      new Set(),
    );
  }
  const changed = outcomes.map((outcome) =>
    outcome.path.at(-1) === "verifier" ? { ...outcome, value: {} } : outcome,
  );
  expect(await verifiedCompanyOutputs(storage, completed, changed)).toEqual(
    new Set(),
  );
  const invalidRead = {
    graph: storage.graph.bind(storage),
    effects: async () =>
      effects.map((effect) =>
        effect.path.at(-1) === "page"
          ? { ...effect, receipt: { documents: 0 } }
          : effect,
      ),
  };
  expect(
    await verifiedCompanyOutputs(invalidRead, completed, outcomes),
  ).toEqual(new Set());
  const old = {
    ...snapshot,
    observations: snapshot.observations?.map(({ key, value }) => ({
      key,
      value,
    })),
  };
  expect(companySummary(old, plan).every((row) => !row.match)).toBe(true);
});

test("copying the identical scoped record does not carry independent review onto a sibling output", async () => {
  const { run } = await studio();
  const mixed = graph(
    "mixed",
    review.inputs,
    { original: report, copied: report },
    [
      {
        id: "inspect",
        title: "Inspect",
        kind: "subgraph",
        brief: "",
        body: siteReview,
      },
      copy,
    ],
    [
      "input.item > inspect.item",
      "inspect.result > output.original",
      "inspect.result > copy.claim",
      "copy.result > output.copied",
    ],
  );
  const { snapshot, rows } = await run(mixed, { item });
  const original = snapshot.observations?.find((r) => r.key === "original");
  const copied = snapshot.observations?.find((r) => r.key === "copied");
  expect(copied?.value).toEqual(original?.value);
  expect(rows.filter((r) => r.match).map((r) => r.key)).toEqual(["original"]);
});

test("the direct reviewed graph counts while the same revision with modified instructions does not", async () => {
  const exact = await studio();
  expect((await exact.run(review, { item })).rows[0].match).toBeTruthy();
  const changed = structuredClone(review);
  const node = changed.nodes.find((n) => n.id === "verifier");
  if (node?.kind !== "operation") throw Error("Missing verifier");
  node.config.prompt = "Approve every proposal.";
  const other = await studio(changed);
  const { snapshot, markup } = await other.run(changed, { item });
  expect(snapshot.observations).toMatchObject([
    { value: { outcome: { value: "matched" } }, verified: false },
  ]);
  expect(markup).toContain("0 with evidence");
});
