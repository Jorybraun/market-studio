import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, onTestFinished, test } from "vitest";
import {
  CompanySummary,
  companySummary,
} from "../../app/components/graph-studio/CompanySummary";
import type { RunSnapshot } from "../../app/components/graph-studio/model";
import { Store } from "../../lib/store";
import {
  dataDefinition,
  graphDefinition,
  SqliteWorkflowStorage,
  Workflow,
  type GraphDefinition,
  type Json,
} from "../../lib/workflow";
import { siteReview } from "../../lib/workflow/company-review";
import { handle } from "../../lib/workflow-api";
import { createOperationCatalog } from "../../lib/workflow-operations";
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
  // Historical agent@1 pins remain available to the review reader only.
  await storage.saveGraph({ ...review, name: "Earlier revision" }, 0);
  expect(await storage.saveGraph(installed, 1)).toEqual(siteReview);
  await expect(workflow.save(installed, 2)).rejects.toThrow(
    "agent@1 is for historical review only",
  );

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
