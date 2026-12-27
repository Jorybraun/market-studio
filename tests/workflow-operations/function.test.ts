import { expect, it } from "vitest";
import { fits } from "../../app/components/graph-studio/AddStep";
import { typeOptions } from "../../app/components/graph-studio/model";
import {
  dataDefinition,
  dataType,
  port,
  resultsOf,
  type Json,
} from "../../lib/workflow";
import { createOperationCatalog } from "../../lib/workflow-operations";
import { harness } from "./harness";

const lead = dataDefinition.parse({
  id: "lead",
  name: "Lead",
  fields: [
    { name: "company", kind: "text" },
    { name: "openRoles", kind: "number" },
  ],
});
const studio = harness(
  createOperationCatalog({
    findData: (data, revision) =>
      data === "lead" && revision === 1 ? lead : undefined,
  }),
);
const evidence = {
  source: "careers page",
  url: "https://alder.example/jobs",
  observedAt: "2026-05-01",
  quote: "We are hiring 3 analysts",
};
const input = {
  company: { value: "Alder", evidence: [evidence] },
  openRoles: { value: null, evidence: [] },
};
const one = "data:lead@1";
const list = `Item<${one}>[]`;
const call = (
  code: string,
  output = one,
  value: Json = input,
  type: string = one,
) =>
  studio.emit(
    "function",
    { lead: value },
    {
      inputs: [{ name: "lead", type }],
      outputs: [{ name: "result", type: output }],
      code,
    },
  );

it("turns one data type into another, keeping evidence and unknowns", async () => {
  const { value } = await call(
    `return { output: "result", value: { company: "ALDER", openRoles: { value: 3, evidence: input.lead.company.evidence } } };`,
  );
  expect(value).toEqual({
    company: { value: "ALDER", evidence: [] },
    openRoles: { value: 3, evidence: [evidence] },
  });
  const partial = await call(
    `return { output: "result", value: { company: input.lead.company } };`,
  );
  expect(partial.value.openRoles).toEqual({ value: null, evidence: [] });
});

it("returns lists a foreach can take", async () => {
  const { value, summary } = await call(
    `return { output: "result", value: input.lead.filter((l) => l.value.company.value !== "Birch") };`,
    list,
    [
      { key: "a", value: input },
      {
        key: "b",
        value: { ...input, company: { value: "Birch", evidence: [] } },
      },
    ],
    list,
  );
  expect(value).toEqual([{ key: "a", value: input }]);
  expect(summary).toBe("result: 1 items");
  await expect(
    call(
      `return { output: "result", value: [{ key: "a", value: {} }, { key: "a", value: {} }] };`,
      list,
    ),
  ).rejects.toThrow("two items have the same key");
});

it("refuses invented evidence, wrong fields and unlisted outputs", async () => {
  await expect(
    call(
      `return { output: "result", value: { company: { value: "Alder", evidence: [{ ...input.lead.company.evidence[0], quote: "We are hiring 300 analysts" }] } } };`,
    ),
  ).rejects.toThrow("cites evidence it was not given");
  await expect(
    call(`return { output: "result", value: { openRoles: "three" } };`),
  ).rejects.toThrow("openRoles");
  await expect(
    call(`return { output: "result", value: { size: 3 } };`),
  ).rejects.toThrow('no field "size"');
  await expect(call(`return { output: "other", value: {} };`)).rejects.toThrow(
    "listed output",
  );
});

it("offers every saved revision and accepts the longest data name", () => {
  const older = { revision: 1, definition: lead };
  const options = typeOptions("outputs", {
    data: [older, { revision: 2, definition: lead }],
    types: [],
  });
  expect(options).toContain(one);
  expect(options[0]).toBe("data:lead@2");
  const longest = resultsOf(dataType("a".repeat(64), 100));
  expect(port.safeParse({ type: longest }).success).toBe(true);
});

it("offers a saved graph only where its ports fit", () => {
  const ports = (names: string[], required = true) =>
    Object.fromEntries(names.map((n) => [n, { type: one, required }]));
  const graph = (inputs: string[], outputs: string[], required?: boolean) =>
    fits({
      schemaVersion: 1,
      id: "g",
      name: "G",
      inputs: ports(inputs),
      outputs: ports(outputs, required),
      nodes: [],
      edges: [],
    });
  expect(graph(["item"], ["result"])).toEqual(["subgraph", "foreach"]);
  expect(graph(["item"], ["result", "other"])).toEqual(["subgraph"]);
  expect(graph(["state"], ["continue", "complete"], false)).toEqual([
    "subgraph",
    "loop",
  ]);
  expect(graph(["state"], ["result"])).toEqual(["subgraph"]);
});

it("only returns a person's own data, which must be saved", async () => {
  await expect(call("return {};", "cohort")).rejects.toThrow(
    "must be your own data",
  );
  await expect(call("return {};", "data:lead@2")).rejects.toThrow(
    "Unknown data: data:lead@2",
  );
});
