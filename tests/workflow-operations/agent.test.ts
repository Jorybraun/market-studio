import { expect, it, onTestFinished, vi } from "vitest";
import { createAgentModels } from "../../lib/agents/workflow-models/agents";
import { Ingest } from "../../lib/ingest/store";
import { Store } from "../../lib/store";
import { dataDefinition, grantsOf, type Json } from "../../lib/workflow";
import {
  createOperationCatalog,
  type AgentModel,
} from "../../lib/workflow-operations";
import { researchModelRefs } from "../../lib/workflow-operations/models";
import { testDependencies } from "../../lib/workflow-test-data";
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

function setup(
  replies: unknown[],
  { cost = 1000, worst = 1000 }: { cost?: number | null; worst?: number } = {},
) {
  const queue = [...replies];
  const complete = vi.fn<AgentModel["complete"]>(async () => ({
    text: JSON.stringify(queue.shift()),
    costMicros: cost,
    receipt: "r",
  }));
  const readPage = vi.fn(async (url: string) => {
    if (url.includes("broken")) throw Error("Page unavailable");
    return { url, text: page };
  });
  const catalog = createOperationCatalog({
    readPage,
    findData: (data, revision) =>
      data === "lead" && revision === 1 ? lead : undefined,
    agentModels: new Map([
      [
        "test/model",
        {
          version: {
            model: "test/model",
            revision: 1,
            maxInputBytes: 100_000,
            maxOutputTokens: 100,
            timeoutMs: 1000,
            price: { input: 1, output: 1 },
          },
          worstCost: () => worst,
          complete,
        },
      ],
    ]),
  });
  return { studio: harness(catalog), complete, readPage, catalog };
}
const config = {
  prompt: "Find what this company sells",
  model: "test/model",
  inputs: [],
  outputs: [{ name: "lead", type: "data:lead@1" }],
  tools: ["read-page"],
  sites: ["alder.example"],
};
const read = (url = "https://alder.example/about") => ({
  action: "tool",
  tool: "read-page",
  args: { url },
});
// The model copies the source and time from the document it was given.
function answering(quote: string) {
  const run = setup([read()]);
  run.complete.mockImplementationOnce(async () => ({
    text: JSON.stringify(read()),
    costMicros: 1000,
    receipt: "r",
  }));
  run.complete.mockImplementation(async ({ input }) => {
    const { history } = JSON.parse(input);
    const { text, ...source } = history[0].documents[0];
    expect(text).toBe(page);
    return {
      text: JSON.stringify({
        action: "answer",
        output: "lead",
        value: {
          service: { value: "Target search", evidence: [{ ...source, quote }] },
        },
      }),
      costMicros: 1000,
      receipt: "r",
    };
  });
  return run;
}

it("reads with an allowed tool and answers with an exact quote", async () => {
  const run = answering("Alder finds acquisition targets");
  const result = await run.studio.emit("agent", {}, config);
  expect(result.port).toBe("lead");
  expect(result.value).toMatchObject({
    service: {
      value: "Target search",
      evidence: [
        {
          source: "alder.example",
          url: "https://alder.example/about",
          quote: "Alder finds acquisition targets",
        },
      ],
    },
    staff: { value: null, evidence: [] },
  });
  expect(result.summary).toContain("2 steps, $0.0020");
  // A replay uses the journal and gives the same answer without new calls.
  expect((await run.studio.emit("agent", {}, config)).value).toEqual(
    result.value,
  );
  expect(run.readPage).toHaveBeenCalledTimes(1);
  expect(run.complete).toHaveBeenCalledTimes(2);
});

it("does not accept a quote that is not on the page", async () => {
  const run = answering("Alder has 300 staff");
  const result = await run.studio.emit("agent", {}, { ...config, maxSteps: 3 });
  expect(result).toMatchObject({
    port: "unanswered",
    value: { reason: "Reached the step limit" },
  });
  expect(run.complete.mock.calls[2][0].input).toContain(
    "it cites evidence it was not given",
  );
});

it("keeps exact page scope optional and exclusive to revision two", async () => {
  const { catalog, studio, complete } = answering(
    "Alder finds acquisition targets",
  );
  const page = read().args.url;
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
  const result = await studio.emit("agent", {}, config, { revision: 2 });
  expect(result.port).toBe("lead");
  expect(JSON.parse(complete.mock.calls[0][0].input)).not.toHaveProperty(
    "allowedPages",
  );
});

it("requires both exact page and site permission before any read", async () => {
  const page = read().args.url;
  const other = "https://other.example/";
  const allowedPages = [page, other];
  const run = setup([
    read(page + "/"),
    read(page + "?extra"),
    read(other),
    { action: "unanswered", reason: "No page in scope" },
  ]);
  const result = await run.studio.emit(
    "agent",
    {},
    { ...config, allowedPages },
    { revision: 2 },
  );
  expect(result.port).toBe("unanswered");
  expect(run.readPage).not.toHaveBeenCalled();
  const task = JSON.parse(run.complete.mock.calls[3][0].input);
  expect(task.allowedPages).toEqual(allowedPages);
  expect(task.history).toEqual([
    { problem: "That page is not allowed" },
    { problem: "That page is not allowed" },
    { problem: "That site is not allowed", request: { url: other } },
  ]);
});

it("withholds out-of-scope returned documents from the next model call", async () => {
  const run = setup([read(), { action: "unanswered", reason: "No evidence" }]);
  run.readPage.mockResolvedValueOnce({
    url: "https://alder.example/elsewhere",
    text: page,
  });
  await run.studio.emit(
    "agent",
    {},
    { ...config, allowedPages: [read().args.url] },
    { revision: 2 },
  );
  const input = run.complete.mock.calls[1][0].input;
  expect(input).not.toContain(page);
  expect(input).not.toContain("elsewhere");
  expect(JSON.parse(input).history[0]).toMatchObject({
    documents: [],
    problem: "The returned page is outside the allowed scope",
  });
});

it("the offline reader tries pages in order, stops on evidence and abstains after misses", async () => {
  const store = new Store(":memory:");
  onTestFinished(() => store.db.close());
  const deps = testDependencies(store, new Ingest(store));
  const readPage = vi.fn(deps.readPage!);
  const fields = ["company", "process", "clue"].map((name) => ({
    name,
    kind: "text",
  }));
  const data = dataDefinition.parse({ id: "process", name: "Process", fields });
  const studio = harness(
    createOperationCatalog({ ...deps, readPage, findData: () => data }),
  );
  const missed = "https://missing.example/";
  const found = "https://company-00000011.example/";
  const skipped = "https://company-00000012.example/";
  const run = (node: string, allowedPages: string[], tools = ["read-page"]) =>
    studio.emit(
      "agent",
      {},
      {
        ...config,
        sites: [],
        tools,
        allowedPages,
        model: researchModelRefs.reader,
        outputs: [{ name: "answer", type: "data:process@1" }],
      },
      { revision: 2, node },
    );
  const chosen = await run("choose", [missed, found, skipped]);
  expect(chosen.port).toBe("answer");
  expect(chosen.value.company).toMatchObject({
    value: "Drift Ice Cream",
    evidence: [{ url: found, quote: "Drift Ice Cream" }],
  });
  expect(readPage.mock.calls.map(([url]) => url)).toEqual([missed, found]);
  await run("choose", [missed, found, skipped]);
  expect(readPage).toHaveBeenCalledTimes(2);
  expect((await run("empty", [missed])).port).toBe("unanswered");
  expect((await run("disabled", [found], [])).port).toBe("unanswered");
  expect(readPage).toHaveBeenCalledTimes(3);
});

it("keeps the requested team tied to the cited linen page in both offline models", async () => {
  const store = new Store(":memory:");
  onTestFinished(() => store.db.close());
  const { agentModels, readPage } = testDependencies(store, new Ingest(store));
  const signal = new AbortController().signal;
  const call = async (
    role: keyof typeof researchModelRefs,
    inputs: object,
    team = true,
  ) => {
    const names = ["company", "process", "clue"];
    if (team) names.push("team");
    const outputs = [
      { name: "result", fields: names.map((name) => ({ name, kind: "text" })) },
    ];
    const model = agentModels!.get(researchModelRefs[role])!;
    const { text } = await model.complete({
      system: "Test",
      signal,
      schema: {},
      input: JSON.stringify({ inputs, outputs, tools: [], history: [] }),
    });
    return JSON.parse(text);
  };
  for (const [path, name] of [
    ["dispatch", "Dispatch team"],
    ["returns", "Returns desk"],
  ]) {
    const url = "https://linen.example/" + path;
    const page = await readPage!(url, signal);
    const documents = {
      documents: [
        {
          ...page,
          source: "linen.example",
          observedAt: "2026-09-01T00:00:00Z",
        },
      ],
    };
    const target = { company: { value: "Willow Linen" }, page: { value: url } };
    const proposal = (await call("reader", { documents })).value;
    expect(proposal.team).toMatchObject({
      value: name,
      evidence: [{ url, quote: name }],
    });
    expect(
      (await call("reader", { documents }, false)).value,
    ).not.toHaveProperty("team");
    expect(
      (await call("verifier", { target, proposal, documents })).value,
    ).toEqual(proposal);
    proposal.team.value = "Different team";
    expect(
      (await call("verifier", { target, proposal, documents })).action,
    ).toBe("unanswered");
  }
});

it("refuses values without evidence, other tools and other sites", async () => {
  const run = setup([
    { action: "answer", output: "lead", value: { staff: 12 } },
    { action: "tool", tool: "search-companies-house", args: {} },
    read("https://alder.example.evil.example/"),
    { action: "unanswered", reason: "Nothing found" },
  ]);
  const result = await run.studio.emit("agent", {}, config);
  expect(result.value).toEqual({ reason: "Nothing found" });
  const { history } = JSON.parse(run.complete.mock.calls[3][0].input);
  expect(history).toEqual([
    { problem: '"staff" has a value but no evidence' },
    { problem: "That tool is not allowed" },
    { problem: "That site is not allowed" },
  ]);
  expect(run.readPage).not.toHaveBeenCalled();
});

it("sends an answer with nothing supported to unanswered", async () => {
  const run = setup([{ action: "answer", output: "lead", value: {} }]);
  expect(await run.studio.emit("agent", {}, config)).toMatchObject({
    port: "unanswered",
    value: { reason: "Found no supported value" },
  });
});

it("reports a model that is not connected before a run", () => {
  const agent = setup([]).catalog.get("agent@1")!;
  expect(agent.unready!(config)).toBeUndefined();
  expect(agent.unready!({ ...config, model: "other/model" })).toBe(
    "the model other/model is not connected",
  );
  expect(agent.pin!(config)).not.toBe(
    agent.pin!({ ...config, model: "other/model" }),
  );
});

it("fails on a wrong fixed setting even when another comes from an input", async () => {
  const { studio } = setup([]);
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

it("stops before a call that could pass the spending limit", async () => {
  // An unreported cost counts as the most the call could have cost.
  const run = setup([{}, {}, {}, {}], { cost: null, worst: 4000 });
  const result = await run.studio.emit(
    "agent",
    {},
    { ...config, spendingLimitCents: 1 },
  );
  expect(result.value).toEqual({ reason: "Reached the spending limit" });
  expect(run.complete).toHaveBeenCalledTimes(2);
});

it("asks only for the access its tools need", () => {
  const agent = setup([]).catalog.get("agent@1")!;
  const access = (tools: string[]) =>
    grantsOf(agent, agent.config.parse({ ...config, tools }));
  expect(access([])).toEqual(["model.call"]);
  expect(access(["read-page"])).toEqual(["model.call", "source.read"]);
});

it("runs a tool with a value from its input", async () => {
  const { studio, readPage } = setup([]);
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
