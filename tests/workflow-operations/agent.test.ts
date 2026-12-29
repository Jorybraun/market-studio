import { expect, it, vi } from "vitest";
import { createAgentModels } from "../../lib/agents/workflow-models/agents";
import { dataDefinition, grantsOf, type Json } from "../../lib/workflow";
import { createOperationCatalog } from "../../lib/workflow-operations";
import { researchModelRefs } from "../../lib/workflow-operations/models";
import { harness } from "./harness";

const lead = dataDefinition.parse({
  id: "lead",
  name: "Lead",
  fields: [
    { name: "service", kind: "text" },
    { name: "staff", kind: "number" },
  ],
});
const page = "Alder finds acquisition targets. It has offices in Leeds.";

function setup() {
  const readPage = vi.fn(async (url: string) => {
    if (url.includes("broken")) throw Error("Page unavailable");
    return { url, text: page };
  });
  const catalog = createOperationCatalog({
    readPage,
    findData: (data, revision) =>
      data === "lead" && revision === 1 ? lead : undefined,
    agentModels: createAgentModels({}),
  });
  return { studio: harness(catalog), readPage, catalog };
}
const config = {
  prompt: "Find what this company sells",
  model: researchModelRefs.reader,
  inputs: [],
  outputs: [{ name: "lead", type: "data:lead@1" }],
  tools: ["read-page"],
  sites: ["alder.example"],
};
it("keeps exact page scope optional and exclusive to revision two", () => {
  const { catalog } = setup();
  const page = "https://alder.example/about";
  const scoped = catalog.get("agent@2")!.config;
  const valid = (allowedPages: string[]) =>
    scoped.safeParse({ ...config, allowedPages }).success;
  expect(valid([page])).toBe(true);
  expect(
    catalog.get("agent@1")!.config.safeParse({
      ...config,
      allowedPages: [page],
    }).success,
  ).toBe(false);
  for (const pages of [
    [],
    [page, page],
    Array.from({ length: 6 }, (_, i) => page + i),
    ["http://alder.example/"],
    ["https://alder.example"],
    ["https://alder.example:443/"],
    ["https://alder.example:1234/"],
    ["https://user@alder.example/"],
    ["https://127.0.0.1/"],
    ["https://host.internal/"],
    ["https://alder.example/a/../b"],
    [page + "?"],
    [page + "#"],
    [page + "?q=1"],
    [page + "#section"],
  ])
    expect(valid(pages)).toBe(false);
});
it("reports a model that is not connected before a run", () => {
  const agent = setup().catalog.get("agent@1")!;
  expect(agent.unready!(config)).toBeUndefined();
  expect(agent.unready!({ ...config, model: "other/model" })).toBe(
    "the model other/model is not connected",
  );
  expect(agent.pin!(config)).not.toBe(
    agent.pin!({ ...config, model: "other/model" }),
  );
});

it("fails on a wrong fixed setting even when another comes from an input", async () => {
  const { studio } = setup();
  await expect(
    studio.run(
      "tool",
      {
        lead: {
          service: { value: "Leeds", evidence: [] },
          staff: { value: null, evidence: [] },
        },
      },
      {
        tool: "search-companies-house",
        inputs: [{ name: "lead", type: "data:lead@1" }],
        settings: [
          { name: "industry", value: "wrong" },
          { name: "region", value: "{lead.service}" },
        ],
      },
    ),
  ).rejects.toThrow("Unknown SIC code");
});

it("says how many companies a capped search matched", async () => {
  const studio = harness(
    createOperationCatalog({
      searchRegister: async () => ({
        rows: [
          {
            company_name: "Alder",
            registration_number: "1",
            jurisdiction: "GB",
            status: "active",
            industry_code: "70229",
            region: "Leeds",
            source_ref: "https://register.example/1",
            observed_at: "2026-06-01T00:00:00.000Z",
          },
        ],
        original: [],
        total: 340,
        params: "",
        attempt: 1,
      }),
    }),
  );
  const result = await studio.emit(
    "tool",
    {},
    {
      tool: "search-companies-house",
      settings: [{ name: "industry", value: "70229" }],
    },
  );
  expect(result.value.total).toBe(340);
  expect(result.summary).toContain("1 of 340 documents");
});

it("asks only for the access its tools need", () => {
  const agent = setup().catalog.get("agent@1")!;
  const access = (tools: string[]) =>
    grantsOf(agent, agent.config.parse({ ...config, tools }));
  expect(access([])).toEqual(["model.call"]);
  expect(access(["read-page"])).toEqual(["model.call", "source.read"]);
});

it("runs a tool with a value from its input", async () => {
  const { studio, readPage } = setup();
  const run = (website: Json) =>
    studio.emit(
      "tool",
      {
        lead: {
          service: { value: website, evidence: [] },
          staff: { value: null, evidence: [] },
        },
      },
      {
        tool: "read-page",
        inputs: [{ name: "lead", type: "data:lead@1" }],
        settings: [{ name: "url", value: "https://{lead.service}/about" }],
      },
      { node: "tool-" + website },
    );
  expect(await run("alder.example")).toMatchObject({
    port: "found",
    value: { documents: [{ text: page }], problem: null },
  });
  expect(await run(null)).toMatchObject({
    port: "nothing",
    value: { problem: "The value for url is unknown" },
  });
  expect(await run("broken.example")).toMatchObject({
    port: "nothing",
    value: { problem: "Page unavailable" },
  });
  expect(await run("no such site")).toMatchObject({
    port: "nothing",
    value: { problem: expect.stringContaining("url") },
  });
  expect(readPage).toHaveBeenCalledTimes(2);
});

it("prices each connected model by its own rate", () => {
  const models = createAgentModels({
    apiKey: "k",
    configured: { model: "maker/model", price: { input: 2, output: 10 } },
  });
  expect(models.size).toBe(3);
  const model = models.get("maker/model")!;
  const small = model.worstCost({ system: "", input: "", schema: {} });
  const large = model.worstCost({
    system: "",
    input: "x".repeat(1000),
    schema: {},
  });
  expect(small).toBeGreaterThan(40_000);
  expect(large - small).toBe(2000);
});
