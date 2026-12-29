import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, test, type Page } from "@playwright/test";

async function open(page: Page, graph: string) {
  await page.goto("/");
  await expect(page).toHaveURL(/graph-studio/);
  await page.getByLabel("Graph", { exact: true }).selectOption(graph);
}
async function run(page: Page) {
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await page.getByRole("button", { name: "Start run" }).click();
}
async function agent(baseURL: string | undefined) {
  const client = new Client({ name: "browser-test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/api/mcp", baseURL), {
      requestInit: {
        headers: {
          authorization: "Bearer browser-test-token-browser-test-token",
        },
      },
    }),
  );
  return async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const [{ text }] = result.content as { text: string }[];
    if (result.isError) throw Error(text);
    return text;
  };
}

test("Studio opens a general unsaved workflow without preloaded graphs and saves only on request", async ({
  page,
  baseURL,
}) => {
  const call = await agent(baseURL);
  const writes: string[] = [];
  page.on("request", (req) => {
    if (
      new URL(req.url()).pathname === "/api/workflow" &&
      req.method() === "POST"
    ) {
      const op = req.postDataJSON().op;
      if (["save", "saveData", "start", "propose"].includes(op))
        writes.push(op);
    }
  });
  await page.goto("/");
  const selector = page.getByLabel("Graph", { exact: true });
  const eve = page.getByRole("region", { name: "Eve", exact: true });
  await expect(selector.locator("option:checked")).toHaveText(
    "Untitled agent graph",
  );
  const id = await selector.inputValue();
  await expect(page.getByLabel("Save state")).toHaveText("Unsaved draft");
  await expect(
    page.getByRole("button", { name: "Run", exact: true }),
  ).toBeDisabled();
  await expect(eve.getByRole("group", { name: "Graph type" })).toHaveCount(0);
  await expect(
    eve.getByRole("button", { name: /^(Workflow|Agent graph)$/ }),
  ).toHaveCount(0);
  const goal = eve.getByRole("textbox", { name: "Goal for Eve" });
  await expect(goal).toHaveValue("");
  await expect(eve.getByRole("status")).toContainText("Eve is offline");
  await goal.fill("Which organisations should we research further and why?");
  await goal.press("Enter");
  await expect(eve.getByRole("button", { name: "Ask Eve" })).toBeDisabled();
  await expect(goal).toHaveValue(/organisations/);
  await expect(
    call("ask_eve", { goal: "Design a review graph" }),
  ).rejects.toThrow("model.call grant");
  await expect(page.getByLabel("Open example")).toHaveCount(0);
  await expect(eve.getByRole("button", { name: "Samples" })).toHaveCount(0);
  expect(JSON.parse(await call("list_graphs"))).toEqual([]);
  for (const [width, height] of [
    [390, 844],
    [1280, 800],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(
      eve.getByRole("button", { name: "Add agent", exact: true }),
    ).toBeInViewport({ ratio: 1 });
    await expect(eve.getByRole("button", { name: "Ask Eve" })).toBeInViewport({
      ratio: 1,
    });
    if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1")
      await page.screenshot({
        path: test.info().outputPath("blank-workflow-" + width + ".png"),
        animations: "disabled",
      });
  }
  await expect(goal).toHaveValue(/organisations/);
  expect(writes).toEqual([]);
  expect(JSON.parse(await call("list_graphs"))).not.toContainEqual(
    expect.objectContaining({ graph: id }),
  );
  await page.getByRole("button", { name: "Graph settings" }).click();
  await page.getByLabel("Graph name").fill("Routing sketch");
  await page.getByRole("button", { name: "Save r1", exact: true }).click();
  await expect(page.getByLabel("Save state")).toHaveText("Saved r1");
  expect(writes).toEqual(["save"]);
  await open(page, id);
  await expect(selector.locator("option:checked")).toHaveText("Routing sketch");
});

test("Studio and HTTP MCP offer Eve cards and reject direct model revisions without dispatch", async ({
  page,
  baseURL,
}) => {
  const call = await agent(baseURL);
  const list = JSON.parse(await call("list_operations")) as {
    id: string;
    revision: number;
  }[];
  const ids = list.map((o) => o.id + "@" + o.revision);
  expect(ids).toEqual(
    expect.arrayContaining([
      "agent@3",
      "agent@4",
      "company-specialist@2",
      "design-enrichment-test@2",
      "challenge-enrichment-test@2",
    ]),
  );
  for (const old of [
    "agent@1",
    "agent@2",
    "plan-sources@1",
    "decide-company@1",
    "read-facts@1",
    "read-facts@2",
    "verify-facts@1",
    "verify-facts@2",
    "design-enrichment-test@1",
    "challenge-enrichment-test@1",
  ])
    expect(ids).not.toContain(old);
  expect(
    JSON.parse(await call("get_operation", { operation: "agent" })),
  ).toMatchObject({ revision: 4 });
  await expect(
    call("get_operation", { operation: "agent", revision: 1 }),
  ).rejects.toThrow("unavailable for authoring");
  const definition = {
    schemaVersion: 1,
    id: "old-reader",
    name: "Old reader",
    inputs: {},
    outputs: {},
    nodes: [
      {
        id: "old",
        kind: "operation",
        title: "Read",
        operation: "read-facts",
        revision: 2,
        config: {},
      },
    ],
    edges: [],
  };
  const reason = "read-facts@2 is for historical review only";
  expect(await call("check_graph", { definition })).toContain(reason);
  await expect(
    call("save_graph", { definition, baseRevision: 0 }),
  ).rejects.toThrow(reason);
  await page.goto("/");
  await page.getByRole("button", { name: "Add step", exact: true }).click();
  const menu = page.getByRole("region", { name: "Add a step" });
  await expect(menu.getByText("Agent", { exact: true })).toHaveCount(1);
  await expect(
    menu.getByText("Enrichment researcher", { exact: true }),
  ).toHaveCount(1);
  await expect(
    menu.getByText(
      /Company decision|Propose sources with an agent|Read distinct evidence passages|Check facts in the supplied context/,
    ),
  ).toHaveCount(0);
  expect(await call("list_graphs")).not.toContain("old-reader");
});

test("a missing run link leaves an editable workspace without starting a replacement", async ({
  page,
}) => {
  const operations: string[] = [];
  page.on("request", (request) => {
    if (
      new URL(request.url()).pathname === "/api/workflow" &&
      request.method() === "POST"
    )
      operations.push(request.postDataJSON().op);
  });
  await page.goto(
    "/graph-studio?keep=studio&run=run-00000000-0000-4000-8000-000000000000",
  );
  await expect(page.locator(".gs-notice")).toContainText(
    "This run is unavailable",
  );
  await expect(page.getByRole("button", { name: "New graph" })).toBeEnabled();
  await expect
    .poll(() => new URL(page.url()).searchParams.has("run"))
    .toBe(false);
  expect(new URL(page.url()).searchParams.get("keep")).toBe("studio");
  expect(operations).toContain("snapshot");
  expect(operations).not.toContain("start");
});

test("a person can create and keep an unfinished custom graph", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New graph" }).click();
  await expect(
    page.getByLabel("Graph", { exact: true }).locator("option:checked"),
  ).toHaveText("New graph");
  // Draft names are editable and can repeat. Reopen this exact graph.
  const savedGraph = await page
    .getByLabel("Graph", { exact: true })
    .inputValue();
  await page.getByRole("button", { name: "Add step" }).click();
  await page
    .getByRole("region", { name: "Add a step" })
    .getByRole("button", { name: /^Company filter/ })
    .click();
  await expect(page.getByLabel("Code")).toHaveValue(/keep: true/);
  await page
    .getByLabel("Code")
    .fill(
      'return { keep: company.status === "active", reason: company.status };',
    );
  await page.getByRole("button", { name: "Add step" }).click();
  const menu = page.getByRole("region", { name: "Add a step" });
  await menu.getByLabel("Search steps").fill("Eve research specialist");
  await menu.getByRole("button", { name: /^Eve research specialist/ }).click();
  await expect(page.getByRole("textbox", { name: /^prompt$/i })).toHaveValue(
    /Test whether the documented process/,
  );
  const goal = page.getByRole("textbox", { name: /^goal$/i });
  await expect(goal).toHaveValue(
    "Identify the next defensible research question.",
  );
  await goal.fill("Check for independent evidence of a handoff.");
  await expect(page.getByLabel("Technical contract")).toContainText(
    "company-specialist@2",
  );
  await page
    .locator(".react-flow__node", { hasText: "Company filter" })
    .first()
    .click();
  await page.getByRole("button", { name: "Save as reusable function" }).click();
  await expect(page.locator(".gs-notice")).toContainText("Your functions");
  await page.getByRole("button", { name: /^Save r/ }).click();
  await expect(page.getByLabel("Save state")).toHaveText("Saved r2");
  await page.reload();
  await page.getByLabel("Graph", { exact: true }).selectOption(savedGraph);
  await expect(
    page.getByLabel("Graph", { exact: true }).locator("option:checked"),
  ).toHaveText("New graph");
  await expect(
    page.locator(".react-flow__node", { hasText: "Company filter" }),
  ).toBeVisible();
  await page
    .locator(".react-flow__node", { hasText: "Eve research specialist" })
    .click();
  await expect(goal).toHaveValue(
    "Check for independent evidence of a handoff.",
  );
  await page.getByRole("button", { name: "Add step" }).click();
  const functions = page.getByRole("region", { name: "Add a step" });
  await functions.getByLabel("Search steps").fill("Company filter");
  await expect(
    functions.getByRole("button", { name: "Add function: Company filter" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Run", exact: true }),
  ).toBeDisabled();
});

test("a person defines data, and an agent runs their function on it", async ({
  page,
  baseURL,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New graph" }).click();
  await expect(
    page.getByLabel("Graph", { exact: true }).locator("option:checked"),
  ).toHaveText("New graph");
  await page.locator(".react-flow__pane").click({ position: { x: 5, y: 300 } });
  const data = page.getByRole("region", { name: "Your data" });
  await data.getByRole("button", { name: "New data" }).click();
  await data.getByLabel("Data name").fill("Lead");
  await data.getByRole("button", { name: "Save data r1" }).click();
  await expect(data.getByRole("alert")).toContainText("Field 1");
  await data.getByLabel("Field name").fill("company");
  await data.getByRole("button", { name: "Save data r1" }).click();
  await expect(data.getByRole("button", { name: "Lead r1" })).toBeVisible();

  await page.getByRole("button", { name: "Add step" }).click();
  await page
    .getByRole("region", { name: "Add a step" })
    .getByRole("button", { name: /^Function Run/ })
    .click();
  const inputs = page.getByRole("group", { name: "inputs" });
  await inputs.getByLabel("name").fill("lead");
  await inputs.getByLabel("type").selectOption({ label: "Lead r1" });
  const outputs = page.getByRole("group", { name: "outputs" });
  await outputs.getByRole("button", { name: "Add" }).click();
  await outputs.getByLabel("name").fill("result");
  await outputs.getByLabel("type").selectOption({ label: "Lead r1" });
  await page
    .getByLabel("Code")
    .fill('return { output: "result", value: input.lead };');
  await expect(
    page.getByRole("region", { name: "How this step works" }),
  ).toContainText("result (Lead r1)");
  await page.getByRole("button", { name: "Save as reusable function" }).click();
  await expect(page.locator(".gs-notice")).toContainText("Your functions");

  const call = await agent(baseURL);
  const saved = JSON.parse(await call("list_graphs")).find(
    (g: { name: string }) => g.name === "Function",
  );
  const evidence = {
    source: "careers page",
    url: "https://alder.example/jobs",
    observedAt: "2026-05-01",
    quote: "Alder is hiring",
  };
  const { run } = JSON.parse(
    await call("start_run", {
      graph: saved.graph,
      revision: saved.revision,
      requestId: crypto.randomUUID(),
      inputs: { lead: { company: { value: "Alder", evidence: [evidence] } } },
    }),
  );
  await expect
    .poll(async () => JSON.parse(await call("get_run", { run })).status)
    .toBe("complete");
  await page.getByRole("button", { name: /^Save r/ }).click();
  await expect(page.getByLabel("Save state")).toContainText("Saved");
  await open(page, saved.graph);
  await page.getByLabel("Runs").selectOption({ index: 1 });
  await page.getByRole("tab", { name: "Live trace" }).click();
  const result = page.getByRole("region", { name: "Data: result" });
  await expect(result).toContainText("Alder is hiring");
  await expect(result.getByRole("link")).toHaveAttribute("href", evidence.url);
});

test("a person starts a graph from an event and fills in its data", async ({
  page,
  baseURL,
}) => {
  const call = await agent(baseURL);
  await call("save_data", {
    baseRevision: 0,
    definition: {
      id: "job",
      name: "Job",
      fields: [
        { name: "title", kind: "text" },
        { name: "openRoles", kind: "number" },
        { name: "salary", kind: "number" },
      ],
    },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "New graph" }).click();
  await expect(
    page.getByLabel("Graph", { exact: true }).locator("option:checked"),
  ).toHaveText("New graph");
  const pane = page.locator(".react-flow__pane");
  await pane.click({ position: { x: 5, y: 300 } });
  await page.getByLabel("Graph name").fill("New jobs");
  await page.getByRole("button", { name: "Add output" }).click();
  await page
    .getByRole("group", { name: "Outputs" })
    .getByLabel("Type")
    .selectOption({ label: "Job r1" });
  await page.getByRole("button", { name: "Add step" }).click();
  await page
    .getByRole("region", { name: "Add a step" })
    .getByRole("button", { name: /^Event Start/ })
    .click();
  await page.getByLabel("event", { exact: true }).fill("Job posted");
  await page
    .getByRole("combobox", { name: /^data/ })
    .selectOption({ label: "Job r1" });
  await expect(
    page.getByRole("region", { name: "How this step works" }),
  ).toContainText("data (Job r1)");
  await page
    .locator(".react-flow__node", { hasText: "Graph outputs" })
    .getByRole("heading")
    .click();
  await page
    .getByLabel("Connect result")
    .selectOption({ label: "Event, data" });
  await page.getByRole("button", { name: /^Save r/ }).click();
  await expect(page.getByLabel("Save state")).toContainText("Saved");

  await page.getByRole("button", { name: "Run", exact: true }).click();
  const form = page.getByRole("form", { name: "Start a run" });
  await expect(form.getByLabel("Event", { exact: true })).toHaveValue(
    "Job posted",
  );
  await form.getByLabel("title").fill("Analyst");
  await form.getByLabel("open roles").fill("3");
  await form.getByRole("button", { name: "Start run" }).click();
  const result = page.getByRole("region", { name: "Data: data" });
  await expect(result).toContainText("title: Analyst (no source)");
  await expect(result).toContainText("open roles: 3");
  await expect(result).toContainText("salary: Unknown");
});

test("your data stays reachable while a card is selected", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New graph" }).click();
  await expect(
    page.getByLabel("Graph", { exact: true }).locator("option:checked"),
  ).toHaveText("New graph");
  await page.getByRole("button", { name: "Add step" }).click();
  await page
    .getByRole("region", { name: "Add a step" })
    .getByRole("button", { name: /^Event Start/ })
    .click();
  await expect(
    page.getByLabel("Step details").getByRole("heading", { name: "Event" }),
  ).toBeVisible();
  const data = page.getByRole("region", { name: "Your data" });
  await expect(data).toBeVisible();
  await expect(data).toBeInViewport();
  await data.getByRole("button", { name: "New data" }).click();
  await data.getByLabel("Data name").fill("Canvas lead");
  await data.getByLabel("Field name").fill("company");
  await data.getByRole("button", { name: "Save data r1" }).click();
  await expect(
    data.getByRole("button", { name: "Canvas lead r1" }),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: /^data/ })
    .selectOption({ label: "Canvas lead r1" });
  await expect(
    page.getByRole("region", { name: "How this step works" }),
  ).toContainText("data (Canvas lead r1)");
});

test("a person builds event to function to output without leaving the card", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New graph" }).click();
  await expect(
    page.getByLabel("Graph", { exact: true }).locator("option:checked"),
  ).toHaveText("New graph");
  await page.getByLabel("Step details").getByLabel("Graph name").fill("Jobs");

  await page.getByRole("button", { name: "Add step" }).click();
  await page
    .getByRole("region", { name: "Add a step" })
    .getByRole("button", { name: /^Event Start/ })
    .click();
  const data = page.getByRole("region", { name: "Your data" });
  await expect(data).toBeVisible();
  await expect(data).toBeInViewport();
  await data.getByRole("button", { name: "New data" }).click();
  await data.getByLabel("Data name").fill("Posted job");
  await data.getByLabel("Field name").fill("title");
  await data.getByRole("button", { name: "Save data r1" }).click();
  await expect(
    data.getByRole("button", { name: "Posted job r1" }),
  ).toBeVisible();
  await page.getByLabel("event", { exact: true }).fill("Job posted");
  await page
    .getByRole("combobox", { name: /^data/ })
    .selectOption({ label: "Posted job r1" });
  await expect(
    page.getByRole("region", { name: "How this step works" }),
  ).toContainText("data (Posted job r1)");

  await page.getByRole("button", { name: "Add step" }).click();
  await page
    .getByRole("region", { name: "Add a step" })
    .getByRole("button", { name: /^Function Run/ })
    .click();
  const inputs = page.getByRole("group", { name: "inputs" });
  await inputs.getByLabel("name").fill("job");
  await inputs.getByLabel("type").selectOption({ label: "Posted job r1" });
  const outputs = page.getByRole("group", { name: "outputs" });
  await outputs.getByRole("button", { name: "Add" }).click();
  await outputs.getByLabel("name").fill("result");
  await outputs.getByLabel("type").selectOption({ label: "Posted job r1" });
  await page
    .getByLabel("Code")
    .fill('return { output: "result", value: input.job };');
  await expect(
    page.getByRole("region", { name: "How this step works" }),
  ).toContainText("result (Posted job r1)");
  await page.getByLabel("Connect job").selectOption({ label: "Event, data" });
  await page
    .getByRole("button", { name: "Add result as graph output" })
    .click();
  await expect(
    page.locator(".react-flow__node", { hasText: "Graph outputs" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Disconnect result from Graph outputs" }),
  ).toBeVisible();

  await page.getByRole("button", { name: /^Save r/ }).click();
  await expect(page.getByLabel("Save state")).toContainText("Saved");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  const form = page.getByRole("form", { name: "Start a run" });
  await form.getByLabel("title").fill("Analyst");
  await form.getByRole("button", { name: "Start run" }).click();
  const result = page.getByRole("region", { name: "Data: result" });
  await expect(result).toContainText("title: Analyst");
});

test("same-type card outputs become separate graph outputs", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New graph" }).click();
  await expect(
    page.getByLabel("Graph", { exact: true }).locator("option:checked"),
  ).toHaveText("New graph");
  await page.getByRole("button", { name: "Add step" }).click();
  await page
    .getByRole("region", { name: "Add a step" })
    .getByRole("button", { name: /^Event Start/ })
    .click();
  const data = page.getByRole("region", { name: "Your data" });
  await data.getByRole("button", { name: "New data" }).click();
  await data.getByLabel("Data name").fill("Split job");
  await data.getByLabel("Field name").fill("title");
  await data.getByRole("button", { name: "Save data r1" }).click();
  await expect(
    data.getByRole("button", { name: "Split job r1" }),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: /^data/ })
    .selectOption({ label: "Split job r1" });

  const addFunction = async (title: string, output: string) => {
    await page.getByRole("button", { name: "Add step" }).click();
    await page
      .getByRole("region", { name: "Add a step" })
      .getByRole("button", { name: /^Function Run/ })
      .click();
    await page.getByLabel("Title").fill(title);
    const inputs = page.getByRole("group", { name: "inputs" });
    await inputs.getByLabel("name").fill("job");
    await inputs.getByLabel("type").selectOption({ label: "Split job r1" });
    const outputs = page.getByRole("group", { name: "outputs" });
    await outputs.getByRole("button", { name: "Add" }).click();
    await outputs.getByLabel("name").fill(output);
    await outputs.getByLabel("type").selectOption({ label: "Split job r1" });
    await page
      .getByLabel("Code")
      .fill(`return { output: "${output}", value: input.job };`);
    await expect(
      page.getByRole("region", { name: "How this step works" }),
    ).toContainText(`${output} (Split job r1)`);
    await page.getByLabel("Connect job").selectOption({ label: "Event, data" });
    await page
      .getByRole("button", { name: `Add ${output} as graph output` })
      .click();
  };
  await addFunction("Original", "original");
  await expect(
    page.getByRole("button", {
      name: "Disconnect original from Graph outputs",
    }),
  ).toBeVisible();
  await addFunction("Summary", "summary");
  await expect(
    page.getByRole("button", {
      name: "Disconnect summary from Graph outputs",
    }),
  ).toBeVisible();

  await page.getByRole("button", { name: /^Save r/ }).click();
  await expect(page.getByLabel("Save state")).toContainText("Saved");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  const form = page.getByRole("form", { name: "Start a run" });
  await form.getByLabel("title").fill("Analyst");
  await form.getByRole("button", { name: "Start run" }).click();
  await expect(
    page.getByRole("region", { name: "Data: original" }),
  ).toContainText("title: Analyst");
  await expect(
    page.getByRole("region", { name: "Data: summary" }),
  ).toContainText("title: Analyst");
});

test("operators can attach exact passages to typed records, recheck edits and run a keyed list without fetching the source", async ({
  page,
  baseURL,
}) => {
  const call = await agent(baseURL);
  const id = "citation-" + crypto.randomUUID().slice(0, 8);
  const { type: one } = JSON.parse(
    await call("save_data", {
      baseRevision: 0,
      definition: {
        id,
        name: "Workshop rule",
        fields: [
          { name: "policy", kind: "text" },
          { name: "notes", kind: "text" },
        ],
      },
    }),
  );
  const type = "Item<" + one + ">[]";
  await call("save_graph", {
    baseRevision: 0,
    definition: {
      id,
      name: "Review terms",
      schemaVersion: 1,
      inputs: { terms: { type } },
      outputs: { result: { type } },
      nodes: [
        {
          kind: "operation",
          id: "copy",
          operation: "function",
          revision: 1,
          title: "Preserve the rules",
          config: {
            inputs: [{ name: "rules", type, required: true }],
            outputs: [{ name: "checked", type }],
            code: 'return {output:"checked",value:input.rules};',
          },
        },
      ],
      edges: [
        {
          id: "input-rules",
          from: { node: "input", port: "terms" },
          to: { node: "copy", port: "rules" },
        },
        {
          id: "return-rules",
          from: { node: "copy", port: "checked" },
          to: { node: "output", port: "result" },
        },
      ],
    },
  });
  const address = "https://workshop.example/terms";
  const passage = "Any delivery over three pallets needs a second signature.";
  const posted: unknown[] = [];
  let reads = 0;
  await page.route("https://workshop.example/**", (route) => {
    reads++;
    return route.abort();
  });
  page.on("request", (r) => {
    if (r.method() === "POST" && r.postData()?.includes(passage))
      posted.push(r.postDataJSON());
  });
  await open(page, id);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  const form = page.getByRole("form", { name: "Start a run" });
  const start = form.getByRole("button", { name: "Start run" });
  await form.getByLabel("Use JSON inputs").uncheck();
  await expect(form).toContainText("Only cited values");
  const first = form.getByRole("group", { name: "terms · row-1", exact: true });
  await first
    .getByLabel("notes", { exact: true })
    .fill("Ask at the loading desk.");
  await first.getByLabel("policy", { exact: true }).fill("Second signature");
  await expect(first.getByText("Uncited")).toHaveCount(2);
  await first.getByRole("button", { name: "Add source for policy" }).click();
  const source = first.getByRole("group", {
    name: "Source for policy",
    exact: true,
  });
  const attach = source.getByRole("button", { name: "Attach source" });
  await expect(start).toBeDisabled();
  await source.getByLabel("Source name").fill("Goods-in handbook");
  await source.getByLabel("Date observed").fill("2026-10-10");
  await source.getByLabel("Canonical URL").fill("file:///handbook");
  await source.getByLabel("Exact passage").fill(passage);
  await expect(attach).toBeDisabled();
  for (const url of [
    "https://www.linkedin.com/posts/fixture",
    "https://chatgpt.com/share/fixture",
  ]) {
    await source.getByLabel("Canonical URL").fill(url);
    await expect(source.getByRole("alert")).toContainText("independent source");
    await expect(attach).toBeDisabled();
    await expect(start).toBeDisabled();
    await expect(first.getByLabel("notes", { exact: true })).toHaveValue(
      "Ask at the loading desk.",
    );
  }
  if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1") {
    await source.getByRole("alert").scrollIntoViewIfNeeded();
    await page.screenshot({
      path: test.info().outputPath("lead-only.png"),
      animations: "disabled",
    });
  }
  await source.getByLabel("Canonical URL").fill(address);
  await expect(source.getByRole("alert")).toHaveCount(0);
  await expect(attach).toBeEnabled();
  await attach.click();
  await expect(source).toContainText("Citable");
  await first
    .getByLabel("policy", { exact: true })
    .fill("Second signature above three pallets");
  await expect(source).toContainText("value changed");
  await expect(start).toBeDisabled();
  await attach.click();
  await first.getByRole("button", { name: "Edit source" }).click();
  await expect(source.getByLabel("Exact passage")).toHaveValue(passage);
  await attach.click();
  await form.getByRole("button", { name: "Add row to terms" }).click();
  const second = form.getByRole("group", {
    name: "terms · row-2",
    exact: true,
  });
  await second.getByLabel("policy", { exact: true }).fill("Escalate");
  await second.getByRole("button", { name: "Add source for policy" }).click();
  await expect(start).toBeDisabled();
  await second.getByRole("button", { name: "Remove source" }).click();
  await expect(start).toBeEnabled();
  await expect(first).toContainText(passage);
  expect(posted).toEqual([]);
  if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1") {
    await form.evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.screenshot({
      path: test.info().outputPath("cited-records.png"),
      animations: "disabled",
    });
  }
  await start.click();
  const result = page.getByRole("region", { name: "Data: checked" }).first();
  await expect(result).toContainText(passage);
  await expect(result).toContainText("Goods-in handbook");
  await expect(result).toContainText("Escalate");
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatchObject({
    op: "start",
    inputs: {
      terms: [
        {
          key: "row-1",
          value: {
            policy: {
              value: "Second signature above three pallets",
              evidence: [
                {
                  source: "Goods-in handbook",
                  observedAt: "2026-10-10",
                  url: address,
                  quote: passage,
                },
              ],
            },
            notes: { value: "Ask at the loading desk.", evidence: [] },
          },
        },
        {
          key: "row-2",
          value: {
            policy: { value: "Escalate", evidence: [] },
            notes: { value: null, evidence: [] },
          },
        },
      ],
    },
  });
  const runId = new URL(page.url()).searchParams.get("run");
  expect(JSON.parse(await call("replay_run", { run: runId }))).toMatchObject({
    status: "same",
  });
  expect(reads).toBe(0);
});

test("a typed list file is checked locally, replaced safely and run with its original receipts", async ({
  page,
  baseURL,
}) => {
  const call = await agent(baseURL);
  await call("save_data", {
    baseRevision: 0,
    definition: {
      id: "import-item",
      name: "Import item",
      fields: [{ name: "item", kind: "text" }],
    },
  });
  const type = "Item<data:import-item@1>[]";
  const graph = "import-list";
  await call("save_graph", {
    baseRevision: 0,
    definition: {
      schemaVersion: 1,
      id: graph,
      name: "Check typed list",
      inputs: { items: { type, required: true } },
      outputs: { checked: { type, required: true } },
      nodes: [
        {
          id: "copy",
          kind: "operation",
          title: "Forward records",
          brief: "Preserve supplied citations",
          operation: "function",
          revision: 1,
          config: {
            inputs: [{ name: "items", type, required: true }],
            outputs: [{ name: "checked", type }],
            code: 'return {output:"checked",value:input.items};',
          },
        },
      ],
      edges: [
        {
          id: "receive",
          from: { node: "input", port: "items" },
          to: { node: "copy", port: "items" },
        },
        {
          id: "publish",
          from: { node: "copy", port: "checked" },
          to: { node: "output", port: "checked" },
        },
      ],
    },
  });
  await open(page, graph);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  const form = page.getByRole("form", { name: "Start a run" }),
    start = form.getByRole("button", { name: "Start run" });
  const input = form.getByLabel("Input JSON file");
  await expect(start).toBeDisabled();
  const downloading = page.waitForEvent("download");
  await form.getByRole("button", { name: "Download input template" }).click();
  expect((await downloading).suggestedFilename()).toBe(
    "import-list-inputs-r1.json",
  );
  const receipt = {
    source: "Approved test record",
    url: null,
    quote: "Proof from the fictional file",
    observedAt: "2026-09-01T00:00:00Z",
  };
  const row = {
    key: "ref01",
    value: { item: { value: "MINT", evidence: [receipt] } },
  };
  const upload = (payload: unknown) =>
    input.setInputFiles({
      name: "input.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(payload)),
    });
  const submitted: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.postData()?.includes(receipt.quote))
      submitted.push(new URL(r.url()).pathname);
  });
  await upload({
    items: [
      {
        ...row,
        value: {
          item: {
            value: "MINT",
            evidence: [{ ...receipt, url: "https://x.com/test/fixture" }],
          },
        },
      },
    ],
  });
  await expect(form.getByRole("alert")).toContainText("independent source");
  await expect(start).toBeDisabled();
  await upload({ items: [row] });
  await expect(form.getByRole("status")).toContainText("Ready to run");
  await expect(start).toBeEnabled();
  for (const unsafe of [
    { items: [row, row] },
    { items: [row], grants: ["model.call"] },
  ]) {
    await upload(unsafe);
    await expect(form.getByRole("alert")).toBeVisible();
    await expect(start).toBeDisabled();
  }
  await upload({ items: [row] });
  await expect(start).toBeEnabled();
  expect(submitted).toEqual([]);
  await start.click();
  const result = page.getByRole("region", { name: "Data: checked" }).first();
  await expect(result).toContainText("MINT");
  await expect(result).toContainText(receipt.quote);
  expect(submitted).toEqual(["/api/workflow"]);
});

test("Versions compares listeners and child pins and loads a prior graph only as an undoable draft on the latest base", async ({
  page,
  baseURL,
}) => {
  const call = await agent(baseURL);
  const id = "roster-" + crypto.randomUUID().slice(0, 8);
  const child = id + "-check";
  const { type } = JSON.parse(
    await call("save_data", {
      baseRevision: 0,
      definition: {
        id,
        name: "Rotation",
        fields: [{ name: "shift", kind: "text" }],
      },
    }),
  );
  const wire = (
    id: string,
    from: string,
    port: string,
    to: string,
    input: string,
  ) => ({ id, from: { node: from, port }, to: { node: to, port: input } });
  const body = (title: string) => ({
    schemaVersion: 1,
    id: child,
    name: "Check rotation",
    inputs: { job: { type } },
    outputs: { result: { type } },
    nodes: [
      {
        id: "check",
        title,
        kind: "operation",
        operation: "function",
        revision: 1,
        config: {
          inputs: [{ name: "job", type, required: true }],
          outputs: [{ name: "result", type }],
          code: 'return {output:"result",value:input.job};',
        },
      },
    ],
    edges: [
      wire("in", "input", "job", "check", "job"),
      wire("out", "check", "result", "output", "result"),
    ],
  });
  const root = (event: string, revision: number, exit: string) => ({
    schemaVersion: 1,
    id,
    name: "Allocate shifts",
    inputs: {},
    outputs: { [exit]: { type } },
    nodes: [
      {
        id: "trigger",
        title: "Receive shift",
        kind: "operation",
        operation: "event",
        revision: 1,
        config: { event, data: type },
      },
      {
        id: "rotation",
        title: "Review rotation",
        kind: "subgraph",
        body: { graph: child, revision },
      },
    ],
    edges: [
      wire("dispatch", "trigger", "data", "rotation", "job"),
      wire("finish", "rotation", "result", "output", exit),
    ],
  });
  const get = async (graph: string, revision?: number) =>
    JSON.parse(await call("get_graph", { graph, revision }));
  const save = async (definition: object, baseRevision: number) =>
    call("save_graph", { definition, baseRevision });
  await save(body("Check availability"), 0);
  await save(root("Shift requested", 1, "allocated"), 0);
  const first = await get(id);
  await open(page, id);
  const trigger = page.getByRole("article", {
    name: "Receive shift",
    exact: true,
  });
  await expect(trigger).toContainText("Event trigger");
  await expect(trigger).toContainText("Shift requested");
  await expect(trigger).not.toContainText("Function");
  await expect(trigger.getByRole("button", { name: /Add agent/ })).toHaveCount(
    0,
  );
  await expect(page.getByRole("article", { name: "Graph inputs" })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "Run", exact: true }).click();
  const form = page.getByRole("form", { name: "Start a run" });
  await form.getByLabel("shift", { exact: true }).fill("Morning");
  await form.getByRole("button", { name: "Start run" }).click();
  await expect(page.locator(".gs-crumbs")).toContainText("Complete");
  const runId = new URL(page.url()).searchParams.get("run")!;
  await save(body("Check capacity"), 1);
  await save(root("Shift rescheduled", 2, "allocated"), 1);
  await save(root("Shift assigned", 2, "assigned"), 2);
  const latest = await get(id);
  const effects: { op: string; baseRevision?: number }[] = [];
  page.on("request", (request) => {
    if (
      new URL(request.url()).pathname !== "/api/workflow" ||
      request.method() !== "POST"
    )
      return;
    const { op, baseRevision } = request.postDataJSON();
    if (["save", "start", "stop", "propose", "retry", "decide"].includes(op))
      effects.push({ op, baseRevision });
  });
  await open(page, id);
  const versions = page.getByRole("tab", { name: "Versions" });
  const panel = page.getByRole("region", { name: "Saved versions" });
  const choose = panel.getByLabel("Compare latest r3 with");
  const load = panel.getByRole("button", { name: "Load r1 as draft" });
  const state = page.getByLabel("Save state");
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  await page.getByLabel("Graph name").fill("Pending edit");
  await versions.press("Enter");
  await expect(choose).toHaveValue("2");
  await expect(panel).toContainText("Shift rescheduled");
  await choose.selectOption("1");
  await expect(load).toBeDisabled();
  await expect(panel).toContainText("Save or undo");
  await undo.click();
  await expect(load).toBeEnabled();
  await expect(load).toBeInViewport();
  await expect(panel).toContainText("Check event listeners before saving");
  await expect(panel).toContainText("Latest r3 · Shift assigned");
  await expect(panel).toContainText("Draft from r1 · Shift requested");
  await expect(panel).toContainText("Check rotation r1");
  await expect(panel).toContainText("Check rotation r2");
  await expect(panel).toContainText(
    "Connections · 0 added · 1 rewired · 0 removed",
  );
  await expect(panel).toContainText("Out · allocated");
  await expect(panel).toContainText("Out · assigned");
  if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1")
    await page.screenshot({
      path: test.info().outputPath("versions.png"),
      animations: "disabled",
    });
  await load.press("Enter");
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Loaded r1 as a draft",
  );
  const finish = page.locator(".react-flow__edge[data-id='finish']");
  await expect(finish).toHaveAttribute(
    "aria-label",
    /to Graph outputs allocated$/,
  );
  await expect(finish.locator(".react-flow__edge-path")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Run", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Save r4", exact: true }),
  ).toBeEnabled();
  expect(await get(id)).toEqual(latest);
  await undo.click();
  await expect(state).toHaveText("Saved r3");
  await expect(finish).toHaveAttribute(
    "aria-label",
    /to Graph outputs assigned$/,
  );
  await expect(finish.locator(".react-flow__edge-path")).toBeVisible();
  await page.getByLabel("Runs", { exact: true }).selectOption(runId);
  await versions.click();
  await choose.selectOption("1");
  await expect(load).toBeDisabled();
  await expect(state).toContainText("Showing r1 from run");
  await page.getByRole("button", { name: "Back to editing" }).click();
  await expect(load).toBeEnabled();
  await load.click();
  expect(effects).toEqual([]);
  await page.getByRole("button", { name: "Save r4", exact: true }).click();
  await expect(state).toHaveText("Saved r4");
  expect(effects).toEqual([{ op: "save", baseRevision: 3 }]);
  expect((await get(id)).definition).toEqual(first.definition);
  expect((await get(id, 3)).definition).toEqual(latest.definition);
  expect((await get(child)).revision).toBe(2);
  expect(
    JSON.parse(await call("list_events")).filter(
      (entry: { graph: string }) => entry.graph === id,
    ),
  ).toEqual([{ graph: id, revision: 4, event: "Shift requested", data: type }]);
  expect(JSON.parse(await call("replay_run", { run: runId }))).toMatchObject({
    status: "same",
  });
});

test("Graph settings clears a previous card or keyboard-selected wire", async ({
  page,
  baseURL,
}) => {
  const { id } = await routingGraph(baseURL);
  await open(page, id);
  const details = page.getByLabel("Step details");
  const title = await details.getByLabel("Graph name").inputValue();
  const showSettings = async () => {
    await details.getByRole("button", { name: "Close details" }).click();
    await page.getByRole("button", { name: "Graph settings" }).click();
    await expect(details.getByLabel("Graph name")).toHaveValue(title);
    await expect(page.getByText(/Changing “/)).toHaveCount(0);
  };
  await page.locator(".gs-card:not([data-boundary]) h3").first().click();
  await expect(details.getByLabel("Title", { exact: true })).toBeVisible();
  await showSettings();
  await page.locator(".react-flow__edge").first().press("Enter");
  await expect(
    details.getByRole("button", { name: "Remove connection" }),
  ).toBeVisible();
  await showSettings();
});

async function routingGraph(baseURL: string | undefined) {
  const call = await agent(baseURL);
  const id = "review-" + crypto.randomUUID();
  const { type } = JSON.parse(
    await call("save_data", {
      baseRevision: 0,
      definition: {
        id,
        name: "Routing note",
        fields: [{ name: "note", kind: "text" }],
      },
    }),
  );
  const step = (
    id: string,
    title: string,
    outputs: string[],
    code: string,
    needsInput = false,
  ) => ({
    kind: "operation",
    id,
    title,
    operation: "function",
    revision: 1,
    config: {
      inputs: needsInput ? [{ name: "source", type, required: true }] : [],
      outputs: outputs.map((name) => ({ name, type })),
      code,
    },
  });
  const edge = (
    id: string,
    node: string,
    port: string,
    receiver: string,
    input: string,
  ) => ({ id, from: { node, port }, to: { node: receiver, port: input } });
  await call("save_graph", {
    baseRevision: 0,
    definition: {
      id,
      schemaVersion: 1,
      name: "Routing check",
      inputs: {},
      outputs: {
        result: { type, required: false },
        exception: { type, required: false },
      },
      nodes: [
        step(
          "route",
          "Choose path",
          ["valid", "other"],
          'return {output:"valid",value:{note:"A matching entry"}};',
        ),
        step(
          "extra",
          "Extra check",
          ["check"],
          'return {output:"check",value:input.source};',
          true,
        ),
      ],
      edges: [
        edge("valid", "route", "valid", "output", "result"),
        edge("other", "route", "other", "extra", "source"),
        edge("exception", "extra", "check", "output", "exception"),
      ],
    },
  });
  return { call, id };
}

test("operators compare two completed runs without editing the graph or accepting a stale or truncated route history", async ({
  page,
  baseURL,
}) => {
  const { call, id } = await routingGraph(baseURL);
  async function record(port: string) {
    await open(page, id);
    await run(page);
    await expect(
      page.getByRole("region", { name: "Data: " + port }),
    ).toBeVisible();
    await expect(page.locator(".gs-crumbs")).toContainText("Complete");
    return page.getByLabel("Runs", { exact: true }).inputValue();
  }
  const earlier = await record("valid");
  const before = await record("valid");
  const { definition } = JSON.parse(await call("get_graph", { graph: id }));
  definition.nodes[0].config.code =
    'return {output:"other",value:{note:"A different entry"}};';
  definition.nodes[0].title = "Choose exception";
  await call("save_graph", { baseRevision: 1, definition });
  const after = await record("check");
  const reads: string[] = [];
  page.on("request", (r) => {
    if (
      r.method() === "POST" &&
      new URL(r.url()).pathname === "/api/workflow"
    ) {
      reads.push(r.postDataJSON().op);
    }
  });
  await page.getByRole("button", { name: "Inspect run history" }).click();
  const history = page.getByRole("region", { name: "Run history" });
  const baseline = history.getByRole("combobox", { name: /Compare with run/ });
  const compare = history.getByRole("button", { name: "Compare runs" });
  const diff = history.getByRole("region", { name: "Run comparison" });
  await expect(compare).toBeDisabled();
  await expect(baseline.locator("option")).toHaveCount(3);
  await baseline.selectOption(before);
  expect(reads).toEqual(["inspectRun"]);

  await page.route(
    "**/api/workflow",
    (route) =>
      route.fulfill({
        status: 503,
        json: { error: "Comparison unavailable." },
      }),
    { times: 1 },
  );
  await compare.click();
  await expect(history.getByRole("alert")).toHaveText(
    "Comparison unavailable.",
  );
  await expect(baseline).toHaveValue(before);
  const compared = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/workflow" &&
      response.request().postDataJSON().op === "compareRuns",
  );
  await compare.click();
  const response = await compared;
  expect(response.request().postDataJSON()).toMatchObject({
    op: "compareRuns",
    before,
    after,
  });
  const report = await response.json();
  await expect(diff).toContainText(/Run \d+ · r1 → Run \d+ · r2/);
  await expect(diff).toContainText("Changed · Choose path → Choose exception");
  await expect(diff).toContainText(
    "Recorded grants and spending limits unchanged.",
  );
  await expect(diff).toContainText("Recorded steps");
  await expect(diff).not.toContainText(
    "Recorded operations or dependencies changed.",
  );
  const paths = diff.getByRole("list", { name: "Changed paths" });
  await expect(paths).toContainText("complete · valid × 1");
  await expect(paths).toContainText("complete · other × 1");
  const extra = paths.locator(":scope > li").filter({ hasText: "Extra check" });
  await expect(extra).toContainText("skipped × 1");
  await expect(extra).toContainText("complete · check × 1");
  await expect(diff).not.toContainText("A matching entry");
  await expect(diff).not.toContainText("A different entry");
  if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1") {
    await diff.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: test.info().outputPath("run-comparison.png"),
      animations: "disabled",
    });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await history.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true);
  // Simulate truncation even if a server retains some visible route groups.
  await baseline.selectOption("");
  await expect(diff).toHaveCount(0);
  await baseline.selectOption(before);
  await page.route(
    "**/api/workflow",
    (route) =>
      route.fulfill({
        json: {
          ...report,
          partial: true,
          runtimePinsChanged: true,
          grantChanges: null,
          before: { ...report.before, omittedGroups: 3 },
        },
      }),
    { times: 1 },
  );
  await compare.click();
  await expect(diff).toContainText(
    "Route comparison unavailable for truncated traces.",
  );
  await expect(diff).toContainText(
    "Recorded grants and spending limits unavailable",
  );
  await expect(paths).toHaveCount(0);
  await expect(diff).not.toContainText("complete · valid");
  await expect(diff).toContainText(
    "Recorded operations or dependencies changed.",
  );
  await expect(diff.getByRole("definition").last()).toHaveText(
    `${report.before.invocations} → ${report.after.invocations}`,
  );

  // Switch directly to another eligible run of the same revision. A stale
  // response would still have the right graph, revision and mode.
  await baseline.selectOption("");
  await baseline.selectOption(before);
  const release = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const stale = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === "/api/workflow" &&
      r.request().postDataJSON().op === "compareRuns",
  );
  await page.route("**/api/workflow", async (route) => {
    started.resolve();
    await release.promise;
    await route.fulfill({ json: report });
  });
  try {
    await compare.click();
    await started.promise;
    await baseline.selectOption(earlier);
  } finally {
    release.resolve();
    await page.unrouteAll({ behavior: "wait" });
  }
  await (await stale).finished();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await expect(baseline).toHaveValue(earlier);
  await expect(compare).toBeEnabled();
  await expect(diff).toHaveCount(0);
  await compare.click();
  await expect(diff).toBeVisible();
  expect(new URL(page.url()).searchParams.get("run")).toBe(after);
  expect(reads).toEqual([
    "inspectRun",
    "compareRuns",
    "compareRuns",
    "compareRuns",
    "compareRuns",
    "compareRuns",
  ]);
});

test("an operator wires a collector to saved page limits and two focused Eve cards without dispatch", async ({
  page,
}) => {
  const actions: string[] = [];
  let edgeCount = 0;
  page.on("request", (request) => {
    if (
      request.method() !== "POST" ||
      new URL(request.url()).pathname !== "/api/workflow"
    )
      return;
    const { op, definition } = request.postDataJSON();
    if (op === "check") edgeCount = definition.edges.length;
    else if (op !== "open") actions.push(op);
  });
  await page.setViewportSize({ width: 1540, height: 1140 });
  await page.goto("/");
  await expect(page.getByLabel("Save state")).toHaveText("Unsaved draft");
  const details = page.getByLabel("Step details");
  const menu = page.getByRole("region", { name: "Add a step" });
  const add = async (title: string) => {
    await page.getByRole("button", { name: "Add step", exact: true }).click();
    await menu.getByLabel("Search steps").fill(title);
    await menu.getByText(title, { exact: true }).click();
    await expect(details.getByLabel("Title", { exact: true })).toHaveValue(
      title,
    );
  };
  const reader = "Read collected website pages";
  await add("Collect from sources");
  await add(reader);
  const needs = details.getByLabel("Needs setup");
  await expect(needs).toContainText("Connect run directly");
  const pages = details.getByLabel("max pages", { exact: true });
  const length = details.getByLabel("characters per page", { exact: true });
  await pages.fill("4");
  await length.fill("650");
  for (const exit of ["collected", "partial", "unknown"]) {
    await details
      .getByLabel("Connect run", { exact: true })
      .selectOption({ label: "Collect from sources, " + exit });
  }
  await expect(details).not.toContainText("Connect run directly");
  const agents = [
    ["Notice reader", "Quote each dated change in the collected notices."],
    [
      "Independent checker",
      "Look for a dated counterexample or leave the claim unanswered.",
    ],
  ];
  for (const [name, goal] of agents) {
    await add("Agent");
    await details.getByLabel("Title", { exact: true }).fill(name);
    await details
      .getByRole("textbox", { name: "goal", exact: true })
      .fill(goal);
    const inputs = details.getByRole("group", { name: "inputs", exact: true });
    await inputs.getByRole("button", { name: "Add", exact: true }).click();
    await inputs.getByLabel("name").fill("evidence");
    await inputs.getByLabel("type").selectOption("documents");
    for (const exit of ["complete", "partial"]) {
      await details
        .getByLabel("Connect evidence", { exact: true })
        .selectOption({ label: reader + ", " + exit });
    }
    await expect(
      details.getByRole("button", {
        name: "Disconnect " + reader + " from evidence",
      }),
    ).toHaveCount(2);
  }
  const card = (name: string) =>
    page.locator(".gs-card").getByRole("heading", { name, exact: true });
  await expect.poll(() => edgeCount).toBe(7);
  await expect(page.locator(".react-flow__edge")).toHaveCount(7);
  for (const [name, goal] of agents) {
    await card(name).click();
    await expect(
      details.getByRole("textbox", { name: "goal", exact: true }),
    ).toHaveValue(goal);
    await expect(
      details.getByRole("button", {
        name: "Disconnect " + reader + " from evidence",
      }),
    ).toHaveCount(2);
  }
  if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1") {
    // Put the two agents on separate rows before the canvas fits the output.
    const first = (await card(agents[0][0]).boundingBox())!;
    for (const [i, [name]] of agents.entries()) {
      const box = (await card(name).boundingBox())!;
      await page.mouse.move(box.x + 15, box.y + 8);
      await page.mouse.down();
      await page.mouse.move(first.x + 15, first.y + (i ? 90 : -168), {
        steps: 12,
      });
      await page.mouse.up();
    }
  }
  await card(reader).click();
  await details
    .getByRole("button", { name: "Add unavailable as graph output" })
    .click();
  await expect.poll(() => edgeCount).toBe(8);
  await expect(page.locator(".react-flow__edge")).toHaveCount(8);
  await expect(needs).toHaveCount(0);
  await details.getByLabel("Title", { exact: true }).scrollIntoViewIfNeeded();
  await expect(pages).toHaveValue("4");
  await expect(length).toHaveValue("650");
  await expect(
    details.getByRole("button", {
      name: "Disconnect Collect from sources from run",
    }),
  ).toHaveCount(3);
  await expect(
    page.getByRole("button", { name: "Run", exact: true }),
  ).toBeDisabled();
  await expect(details).not.toContainText("Connect run directly");
  if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1") {
    await page.screenshot({
      path: test.info().outputPath("saved-page-handoffs.png"),
      animations: "disabled",
    });
  }
  expect(actions).toEqual([]);
});

test("manual agent cards connect supplied records, edit a typed handoff and keep alternate routes without dispatch", async ({
  page,
  baseURL,
}) => {
  const call = await agent(baseURL);
  const actions: string[] = [];
  page.on("request", (request) => {
    if (
      new URL(request.url()).pathname !== "/api/workflow" ||
      request.method() !== "POST"
    )
      return;
    const { op } = request.postDataJSON();
    if (!["open", "check"].includes(op)) actions.push(op);
  });
  await page.goto("/");
  const add = page.getByRole("button", { name: "Add agent", exact: true });
  await add.press("Enter");
  const id = await page.getByLabel("Graph", { exact: true }).inputValue();
  const details = page.getByLabel("Step details");
  const cards = page.locator('.gs-card[data-agent="true"]');
  const title = details.getByLabel("Title", { exact: true });
  const goal = details.getByRole("textbox", { name: "goal", exact: true });
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  const wire = page.locator(".react-flow__edge");
  const type = "data:intake-note@1";
  const list = "Item<" + type + ">[]";
  const port = async (
    side: "inputs" | "outputs",
    name: string,
    kind: string,
  ) => {
    const group = details.getByRole("group", { name: side, exact: true });
    await group.getByRole("button", { name: "Add", exact: true }).click();
    await group.getByLabel("name").last().fill(name);
    if (side === "inputs")
      await group.getByRole("checkbox", { name: "required" }).uncheck();
    await group.getByLabel("type").last().selectOption(kind);
  };
  const returnPort = (name: string) =>
    details
      .getByRole("button", { name: "Add " + name + " as graph output" })
      .click();
  await expect(cards).toHaveCount(1);
  await expect(goal).toBeInViewport();
  await title.fill("Triage");
  await goal.fill("Choose a cited entry or flag the exception.");
  const data = details.getByRole("region", { name: "Your data" });
  await data.getByRole("button", { name: "New data" }).click();
  await data.getByLabel("Data name").fill("Intake note");
  await data.getByLabel("Field name").fill("entry");
  expect(actions).toEqual([]);
  await data.getByRole("button", { name: "Save data r1" }).click();
  await port("inputs", "notes", list);
  await expect(cards.first()).toContainText("optional");
  // Delay the check for a newly required input. Supply must use the
  // current card setting even while the canvas still has the old handles.
  const release = Promise.withResolvers<void>();
  let delayed = false;
  let supplied: boolean | undefined;
  await page.route("**/api/workflow", async (route) => {
    const { op, definition } = route.request().postDataJSON();
    if (op === "check" && definition.inputs.notes)
      supplied = definition.inputs.notes.required;
    if (
      op === "check" &&
      !definition.inputs.notes &&
      definition.nodes[0]?.config.inputs[0]?.required === true
    ) {
      delayed = true;
      await release.promise;
    }
    await route.continue();
  });
  try {
    await details
      .getByRole("group", { name: "inputs", exact: true })
      .getByRole("checkbox", { name: "required" })
      .check();
    await expect.poll(() => delayed).toBe(true);
    await details
      .getByRole("button", { name: "Supply notes at run time" })
      .click();
    await expect.poll(() => supplied).toBeDefined();
  } finally {
    release.resolve();
    await page.unrouteAll({ behavior: "wait" });
  }
  expect(supplied).toBe(true);
  await expect(wire).toHaveCount(1);
  await expect(
    details.getByRole("button", { name: "Supply notes at run time" }),
  ).toHaveCount(0);
  const tools = details.getByRole("group", { name: "Tools and sources" });
  await tools.getByRole("button", { name: "Add lookup" }).click();
  await tools.getByLabel("Tool name").fill("find_notes");
  await tools.getByLabel("Tool description").fill("Find cited entries");
  await port("outputs", "matched", type);
  await port("outputs", "exception", type);
  await returnPort("exception");
  await returnPort("unanswered");
  await expect(
    details.getByRole("button", { name: /Hand off unanswered/ }),
  ).toHaveCount(0);
  const handoff = details.getByRole("button", {
    name: "Hand off matched to a new agent",
  });
  const cardAction = cards
    .first()
    .getByRole("button", { name: "Add agent after Triage via matched" });
  await expect(
    cards.first().getByRole("button", { name: /via unanswered/ }),
  ).toHaveCount(0);
  // A long list type on the input must leave room for the route names.
  for (const label of [
    cardAction,
    cards.first().getByText("unanswered", { exact: true }),
  ]) {
    await expect(label).toBeVisible();
    const lines = await label.evaluate((element) => {
      const text = Array.from(element.childNodes).find(
        (n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim(),
      )!;
      const range = document.createRange();
      range.selectNodeContents(text);
      return Array.from(range.getClientRects()).filter((r) => r.width).length;
    });
    expect(lines).toBe(1);
  }
  if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1")
    await page.screenshot({
      path: test.info().outputPath("manual-agent-source.png"),
      animations: "disabled",
    });
  await cardAction.press("Enter");
  await expect(cards).toHaveCount(2);
  await expect(wire).toHaveCount(4);
  await expect(cardAction).toHaveCount(0);
  await undo.click();
  await expect(cards).toHaveCount(1);
  await expect(wire).toHaveCount(3);
  await cards.first().getByRole("heading").click();
  await handoff.click();
  await expect(goal).toBeInViewport();
  await title.fill("Review");
  await goal.fill("Check the quoted text before returning an entry.");
  await expect(tools.getByLabel("Tool name")).toHaveCount(0);
  await expect(tools.getByLabel("read-page")).not.toBeChecked();
  await port("outputs", "checked", type);
  await returnPort("checked");
  await returnPort("unanswered");
  await expect(wire).toHaveCount(6);

  // A branch sharing a port needs separate review. Undo removes only the extra exit.
  const source = cards.first().getByRole("heading");
  const edit = details.getByRole("button", { name: "Edit handoff to Review" });
  await source.click();
  await returnPort("matched");
  await edit.click();
  await expect(details).toContainText("Other connections use this port");
  const select = details.getByLabel("Handoff type");
  await expect(select).toHaveCount(0);
  await undo.click();
  await source.click();
  await edit.click();
  await expect(select).toHaveValue(type);
  await select.selectOption(list);
  await expect(cards.last()).toContainText("list of Intake note r1");
  await expect(wire).toHaveCount(6);
  await expect(details.getByLabel("Needs setup")).toHaveCount(0);
  expect(actions).toEqual(["saveData"]);
  await page.getByRole("button", { name: "Save r1", exact: true }).click();
  await expect(page.getByLabel("Save state")).toHaveText("Saved r1");
  expect(actions).toEqual(["saveData", "save"]);
  const saved = JSON.parse(await call("get_graph", { graph: id })).definition;
  expect(saved.inputs).toEqual({ notes: { type: list, required: true } });
  expect(saved.nodes).toMatchObject([
    {
      title: "Triage",
      operation: "agent",
      revision: 4,
      config: {
        inputs: [{ name: "notes", type: list, required: true }],
        outputs: [
          { name: "matched", type: list },
          { name: "exception", type },
        ],
        tools: [],
        lookups: [{ input: "notes", name: "find_notes" }],
      },
    },
    {
      title: "Review",
      operation: "agent",
      revision: 4,
      config: {
        inputs: [{ name: "matched", type: list, required: true }],
        outputs: [{ name: "checked", type }],
        tools: [],
        lookups: [],
      },
    },
  ]);
  expect(saved.outputs).toEqual({
    exception: { type, required: false },
    checked: { type, required: false },
    unanswered: { type: "unanswered", required: false },
    unanswered2: { type: "unanswered", required: false },
  });
  await open(page, id);
  await expect(wire).toHaveCount(6);
  await source.click();
  await edit.click();
  await expect(select).toHaveValue(list);
  await expect(cards.first()).toContainText("find_notes");
  await expect(cards.last()).toContainText("Inputs only");
  await expect(
    page.locator(".react-flow__edge-text").filter({ hasText: "notes" }),
  ).toHaveCount(0);
  if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1")
    await page.screenshot({
      path: test.info().outputPath("manual-agent-handoff.png"),
      animations: "disabled",
    });
  expect(actions).toEqual(["saveData", "save"]);
});

test("a card can search supplied records without public access and keeps that choice when reopened", async ({
  page,
  baseURL,
}) => {
  const call = await agent(baseURL);
  const { type } = await call("save_data", {
    baseRevision: 0,
    definition: {
      id: "terms-" + crypto.randomUUID(),
      name: "Studio policy terms",
      fields: [{ name: "term", kind: "text" }],
    },
  }).then(JSON.parse);
  await page.goto("/");
  const selector = page.getByLabel("Graph", { exact: true });
  await expect(selector.locator("option:checked")).toHaveText(
    "Untitled agent graph",
  );
  const id = await selector.inputValue();
  await page.getByRole("button", { name: "Graph settings" }).click();
  const details = page.getByLabel("Step details");
  await details.getByLabel("Graph name").fill("Policy check");
  await details.getByRole("button", { name: "Add input", exact: true }).click();
  await details
    .getByRole("group", { name: "Inputs", exact: true })
    .getByLabel("Type")
    .selectOption("Item<" + type + ">[]");
  await page.getByRole("button", { name: "Add step" }).click();
  await page
    .getByRole("region", { name: "Add a step" })
    .getByRole("button", { name: /^Agent Give/ })
    .click();
  const tools = details.getByRole("group", { name: "Tools and sources" });
  const reader = tools.getByLabel("read-page");
  await reader.check();
  await tools
    .getByRole("textbox", { name: "Exact page 1", exact: true })
    .fill("https://desk.example/rules");
  await expect(page.locator('.gs-card[data-agent="true"]')).toContainText(
    "desk.example/rules",
  );
  await tools.getByRole("button", { name: "Remove exact page 1" }).click();
  await expect(reader).not.toBeChecked();
  await expect(
    tools.getByRole("button", { name: "Add lookup" }),
  ).toBeDisabled();
  const inputs = details.getByRole("group", { name: "inputs", exact: true });
  await inputs.getByRole("button", { name: "Add", exact: true }).click();
  await inputs.getByLabel("name").fill("terms");
  await inputs.getByLabel("type").selectOption("Item<" + type + ">[]");
  const outputs = details.getByRole("group", { name: "outputs", exact: true });
  await outputs.getByRole("button", { name: "Add", exact: true }).click();
  await outputs.getByLabel("name").fill("finding");
  await outputs.getByLabel("type").selectOption(type);
  await details
    .getByLabel("Connect terms")
    .selectOption({ label: "Graph inputs, value" });
  for (const port of ["finding", "unanswered"])
    await details
      .getByRole("button", { name: "Add " + port + " as graph output" })
      .click();
  await tools.getByRole("button", { name: "Add lookup" }).click();
  await tools.getByLabel("Tool name").fill("find_terms");
  await tools.getByLabel("Tool description").fill("Find a matching cited term");
  await expect(tools.getByLabel("Lookup input")).toHaveValue("terms");
  await expect(page.locator('.gs-card[data-agent="true"]')).toContainText(
    "find_terms",
  );
  await expect(
    details.getByRole("region", { name: "Technical contract" }),
  ).not.toContainText("source.read");
  await page.getByRole("button", { name: "Save r1", exact: true }).click();
  await expect(page.getByLabel("Save state")).toHaveText("Saved r1");
  const saved = JSON.parse(await call("get_graph", { graph: id })).definition;
  expect(saved.nodes[0]).toMatchObject({
    revision: 4,
    config: { tools: [], lookups: [{ input: "terms", name: "find_terms" }] },
  });
  expect(saved.nodes[0].config.allowedPages).toBeUndefined();
  const positions = await page
    .locator(".gs-card")
    .evaluateAll((cards) =>
      Object.fromEntries(
        cards.map((c) => [
          c.querySelector("h3")?.textContent,
          c.getBoundingClientRect().left,
        ]),
      ),
    );
  expect(positions["Graph inputs"]).toBeLessThan(positions.Agent);
  expect(positions.Agent).toBeLessThan(positions["Graph outputs"]);
  await open(page, id);
  await page.locator('.gs-card[data-agent="true"] h3').click();
  await expect(tools.getByLabel("Tool name")).toHaveValue("find_terms");
  await tools.getByLabel("Tool description").scrollIntoViewIfNeeded();
  await expect(reader).not.toBeChecked();
  if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1")
    await page.screenshot({
      path: test.info().outputPath("supplied-lookup.png"),
      animations: "disabled",
    });
  await page.getByRole("tab", { name: "Agents" }).click();
  await expect(page.getByRole("region", { name: "Agent cards" })).toContainText(
    "find_terms",
  );
});
