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
const post = (page: Page, body: object) =>
  page.evaluate(async (body) => {
    const r = await fetch("/api/workflow", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace: crypto.randomUUID(), ...body }),
    });
    return { status: r.status, body: await r.json() };
  }, body);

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

test("Studio opens a general unsaved workflow before samples and saves it only on request", async ({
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
    "Untitled workflow",
  );
  const id = await selector.inputValue();
  await expect(page.getByLabel("Save state")).toHaveText("Unsaved draft");
  await expect(
    page.getByRole("button", { name: "Run", exact: true }),
  ).toBeDisabled();
  await expect(
    eve.getByRole("button", { name: "Workflow", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(eve.getByRole("textbox")).toHaveAttribute(
    "placeholder",
    /workflow/,
  );
  await expect(eve.getByText("Ice cream orders")).toHaveCount(0);
  const samples = eve.getByRole("button", { name: "Samples", exact: true });
  for (const [width, height] of [
    [390, 844],
    [1280, 800],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(samples).toBeInViewport({ ratio: 1 });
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
  await samples.click();
  await eve.getByRole("button", { name: "Ice cream orders" }).click();
  await eve.getByRole("button", { name: "Workflow", exact: true }).click();
  await expect(eve.getByRole("textbox")).toHaveValue("");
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

test("Eve keeps the graph and review actions visible on small and large screens", async ({
  page,
}) => {
  await open(page, "market-plan");
  await page.getByRole("button", { name: "New graph" }).click();
  const eve = page.getByRole("region", { name: "Eve", exact: true });
  await expect(
    eve.getByRole("heading", { name: "What should Eve build?" }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Research brief" }),
  ).toHaveCount(0);
  await expect(page.getByLabel("Needs setup")).toHaveCount(0);
  await eve.getByRole("button", { name: "Samples", exact: true }).click();
  await eve.getByRole("button", { name: "Ice cream orders" }).click();
  await eve.getByRole("textbox").press("Enter");
  const apply = eve.getByRole("button", { name: "Apply", exact: true });
  for (const [width, height] of [
    [1280, 720],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(apply).toBeInViewport({ ratio: 1 });
    await expect(eve.getByRole("button", { name: "Dismiss" })).toBeInViewport({
      ratio: 1,
    });
    await expect(page.getByLabel("Step details")).toHaveCount(0);
    await expect(page.locator(".gs-step")).toHaveCount(7);
    await expect
      .poll(
        async () =>
          (
            await page
              .locator(".gs-step")
              .filter({ hasText: "Research each company" })
              .boundingBox()
          )?.width ?? 0,
      )
      .toBeGreaterThan(185);
    await expect(
      page.locator(".react-flow__node", { hasText: "Research each company" }),
    ).toBeInViewport({ ratio: 0.999 });
    await expect
      .poll(async () => {
        const graph = await page.getByRole("application").boundingBox();
        const proposal = await eve.boundingBox();
        return (
          graph &&
          proposal &&
          graph.width > 240 &&
          graph.height > 180 &&
          (width > 820
            ? graph.x + graph.width <= proposal.x + 1
            : graph.y + graph.height <= proposal.y + 1)
        );
      })
      .toBe(true);
    await eve
      .getByRole("region", { name: "Proposed changes" })
      .evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect(apply).toBeInViewport({ ratio: 1 });
  }
  await page.getByRole("button", { name: "Show connections" }).click();
  await expect(page.locator(".gs-card").first()).toBeVisible();
  await page.getByRole("button", { name: "Show steps" }).click();
  await expect(page.locator(".gs-step")).toHaveCount(7);
  await eve.getByRole("button", { name: "Dismiss" }).click();
  await expect(eve.getByRole("textbox")).toHaveValue(/ice cream makers/);
  await expect(page.getByLabel("Step details")).toBeVisible();
});

for (const pilot of [
  {
    name: "Food manufacturing",
    market: "Ice cream makers",
    company: "Drift Ice Cream",
    contrary: "automatically sync revised orders",
    gap: "Summit Scoops",
    identifier: "00000011",
  },
  {
    name: "Field service",
    market: "Field service teams",
    company: "Oakline Heating",
    contrary: "automatically sync signed jobs",
    gap: "Vale Service",
    identifier: "00000021",
  },
])
  test(
    "A sample builds, checks and reopens a reviewed " + pilot.name + " plan",
    async ({ page, baseURL }) => {
      await open(page, "market-plan");
      await page.getByRole("button", { name: "New graph" }).click();
      await expect(page.getByRole("button", { name: "Add step" })).toHaveCount(
        1,
      );
      await page.getByRole("button", { name: "Samples", exact: true }).click();
      await page
        .getByRole("button", {
          name:
            pilot.name === "Field service"
              ? "Field service billing"
              : "Ice cream orders",
        })
        .click();
      await page
        .getByRole("button", { name: "Preview sample", exact: true })
        .click();
      await expect(
        page.getByText(/Apply creates three reusable graphs/),
      ).toBeVisible();
      await page.getByRole("button", { name: "Dismiss" }).click();
      await page.getByRole("button", { name: "Search criteria" }).click();
      const brief = page.getByRole("region", { name: "Research brief" });
      await brief.getByRole("button", { name: pilot.name }).click();
      await expect(brief.getByLabel("Market name")).toHaveValue(pilot.market);
      const no = brief.getByLabel("Search for an alternative");
      const original = await no.inputValue();
      await no.fill(
        await brief.getByLabel("Search for the process").inputValue(),
      );
      await brief.getByRole("button", { name: "Preview plan" }).click();
      await expect(
        page
          .getByRole("region", { name: "Eve", exact: true })
          .getByRole("alert"),
      ).toContainText("distinct search");
      await no.fill(original);
      const depth = brief.getByLabel("Passages per company");
      await expect(depth).toHaveValue("1");
      await depth.selectOption("3");
      await brief.getByRole("button", { name: "Preview plan" }).click();
      const eve = page.getByRole("region", { name: "Eve", exact: true });
      await expect(eve).toContainText("Apply creates three reusable graphs");
      await expect(eve).toContainText("up to 3 matching passages");
      await expect(eve).toContainText("$0.30");
      await eve.getByRole("button", { name: "Dismiss" }).click();
      await expect(no).toHaveValue(original);
      await expect(depth).toHaveValue("3");
      await brief.getByRole("button", { name: "Preview plan" }).click();
      await eve.getByRole("button", { name: "Apply" }).click();
      await page.getByRole("button", { name: "Save r2", exact: true }).click();
      await expect(page.getByLabel("Save state")).toContainText("Saved r2");
      const id = await page.getByLabel("Graph", { exact: true }).inputValue();
      const call = await agent(baseURL);
      const report = JSON.parse(
        await call("preflight_graph", { graph: id, revision: 2 }),
      );
      expect(report.checks).toHaveLength(4);
      for (const check of report.checks)
        expect(check).toMatchObject({ issues: [], missingDependencies: [] });
      await run(page);
      const match = page.getByRole("button", { name: "Link exact numbers" });
      const packet = page.getByLabel("Companies to review");
      await expect(match.or(packet)).toBeVisible({ timeout: 12000 });
      if (await match.isVisible()) await match.click();
      await expect(packet).toContainText(pilot.company);
      await expect(packet).toContainText(pilot.gap);
      await expect(packet).toContainText(pilot.contrary);
      await expect(packet).toContainText("GB:" + pilot.identifier);
      await page.getByRole("button", { name: /^approved$/i }).click();
      await expect(page.getByLabel("Reviewed companies")).toContainText(
        pilot.contrary,
      );
      await page.getByRole("button", { name: "Open company list" }).click();
      const dialog = page.getByRole("dialog", { name: "Company evidence" });
      const results = dialog.getByRole("list", { name: "Matching companies" });
      await expect(dialog).toContainText("Fictional test data");
      await expect(results.getByRole("button")).toHaveCount(3);
      await dialog.getByRole("button", { name: "Contradicted 1" }).click();
      await expect(results.getByRole("button")).toHaveCount(1);
      await expect(dialog.getByLabel("Selected evidence")).toContainText(
        pilot.contrary,
      );
      const search = dialog.getByRole("searchbox");
      await search.fill("no matching row");
      await expect(
        dialog.getByRole("button", { name: "Download CSV (0)" }),
      ).toBeDisabled();
      await search.clear();
      const downloading = page.waitForEvent("download");
      await dialog.getByRole("button", { name: "Download CSV (1)" }).click();
      const download = await downloading;
      expect(download.suggestedFilename()).toContain(id + "-r2");
      expect(download.suggestedFilename()).toMatch(/^fictional-/);
      const stream = await download.createReadStream();
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(chunk);
      const csv = Buffer.concat(chunks).toString("utf8");
      expect(csv).toContain(pilot.contrary);
      expect(csv).toContain("Fictional test data");
      expect(csv).not.toContain(pilot.company);
      expect(csv).not.toContain(pilot.gap);
      await page.keyboard.press("Escape");
      await expect(dialog).not.toBeVisible();
      const runId = await page.getByLabel("Runs").inputValue();
      await expect
        .poll(() => new URL(page.url()).searchParams.get("run"))
        .toBe(runId);
      await page.reload();
      await expect(page.getByLabel("Runs")).toHaveValue(runId);
      await expect(page.getByLabel("Save state")).toContainText("Showing r2");
      await expect(page.getByLabel("Reviewed companies")).toContainText(
        pilot.company,
      );
      await page.getByRole("button", { name: "Back to editing" }).click();
      await expect
        .poll(() => new URL(page.url()).searchParams.has("run"))
        .toBe(false);
      const score = JSON.parse(
        await call("evaluate_research", {
          run: runId,
          kind: "workflow_step",
          labels: [
            { accountId: "GB:" + pilot.identifier, expected: "supported" },
            {
              accountId: "GB:" + pilot.identifier.slice(0, -1) + "2",
              expected: "contradicted",
            },
            {
              accountId: "GB:" + pilot.identifier.slice(0, -1) + "3",
              expected: "unknown",
            },
          ],
        }),
      );
      expect(score.coverage).toMatchObject({
        supported: 1,
        contradicted: 1,
        unknown: 1,
        labelled: 3,
      });
      expect(score.differences).toEqual([]);
      await open(page, id);
      await page.getByLabel("Runs").selectOption(runId);
      await expect(page.getByLabel("Reviewed companies")).toContainText(
        pilot.company,
      );
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole("button", { name: "Open company list" }).click();
      await expect(dialog).toBeVisible();
      expect(
        await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      ).toBe(true);
      await dialog.getByRole("button", { name: "Unknown 1" }).click();
      await expect(dialog.getByLabel("Selected evidence")).toContainText(
        pilot.gap,
      );
      await dialog.getByRole("button", { name: "Close company list" }).click();
      await expect(
        page.getByRole("button", { name: /^approved$/i }),
      ).toHaveCount(0);
    },
  );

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

test("an enrichment goal exposes editable specialists and links the reviewed company history to its run", async ({
  page,
}) => {
  await open(page, "market-plan");
  await page.getByRole("button", { name: "New graph" }).click();
  await page.getByRole("button", { name: "Samples", exact: true }).click();
  await page.getByRole("button", { name: "Search criteria" }).click();
  const brief = page.getByRole("region", { name: "Research brief" });
  await brief
    .getByLabel("Enrichment goal")
    .fill("Which sources would resolve an unknown handoff?");
  await brief.getByRole("button", { name: "Preview plan" }).click();
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await page.getByRole("button", { name: "Save r2", exact: true }).click();
  await expect(page.getByLabel("Save state")).toContainText("Saved r2");
  await page.getByRole("tab", { name: "Agents", exact: true }).click();
  const cards = page.getByRole("region", { name: "Agent cards" });
  await expect(cards).toContainText("Independent research critic");
  await cards.getByRole("button", { name: /Enrichment researcher/ }).click();
  await expect(
    page
      .getByLabel("Step details")
      .getByRole("heading", { name: "Enrichment researcher", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: /Ice cream makers · review the evidence/ })
    .first()
    .click();
  await run(page);
  const link = page.getByRole("button", { name: "Link exact numbers" });
  const packet = page.getByLabel("Companies to review");
  await expect(link.or(packet)).toBeVisible({ timeout: 12000 });
  if (await link.isVisible()) await link.click();
  await expect(packet).toContainText("Drift Ice Cream");
  await page.getByRole("button", { name: /^approved$/i }).click();
  const plans = page.getByRole("region", { name: "Enrichment experiments" });
  await expect(plans).toContainText("3 reviewed");
  await expect(plans).toContainText("3 companies");
  await expect(plans).toContainText("Named integration");
  await page.getByRole("button", { name: "Companies", exact: true }).click();
  await page.getByLabel("Search company history").fill("Drift");
  const history = page.getByRole("region", {
    name: "Company history",
    exact: true,
  });
  await expect(history).toContainText("Drift Ice Cream");
  await expect(history).toContainText("amended orders by hand");
  await history
    .getByRole("button", { name: /Open run/ })
    .first()
    .click();
  await expect(plans).toContainText("3 reviewed");
  await page.reload();
  await expect(plans).toContainText("3 reviewed");
});

test("a region with no fixture matches shows source coverage, not a confirmed empty market", async ({
  page,
}) => {
  await open(page, "market-plan");
  await page.getByRole("button", { name: "New graph" }).click();
  await page.getByRole("button", { name: "Samples", exact: true }).click();
  await page.getByRole("button", { name: "Search criteria" }).click();
  await page.getByLabel("Region", { exact: true }).fill("Bristol");
  await page.getByRole("button", { name: "Preview plan" }).click();
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await page.getByRole("button", { name: "Save r2", exact: true }).click();
  await run(page);
  const link = page.getByRole("button", { name: "Link exact numbers" });
  const summary = page.getByRole("region", { name: "Incomplete company list" });
  await expect(link.or(summary)).toBeVisible({ timeout: 12000 });
  if (await link.isVisible()) await link.click();
  await expect(summary).toContainText("companies-house");
  await expect(page.getByLabel("Reviewed companies")).toHaveCount(0);
});

test("the server runs the saved revision and an edited industry changes the companies", async ({
  page,
}) => {
  await open(page, "market-plan");
  await run(page);
  await expect(page.getByLabel("Identities to review")).toContainText(
    "Alder Search",
  );
  await page.getByRole("button", { name: "Link exact numbers" }).click();
  const review = page.getByLabel("Companies to review");
  await expect(review).toContainText("Alder Search");
  await expect(review).toContainText("Cedar Advisory");
  await page.getByRole("button", { name: /^approved$/i }).click();

  const opened = await post(page, { op: "open" });
  const saved = opened.body.graphs.find(
    (g: { definition: { id: string } }) => g.definition.id === "market-plan",
  );
  const definition = structuredClone(saved.definition);
  definition.nodes.find(
    (n: { id: string }) => n.id === "market",
  ).config.industries = ["62020"];
  const change = {
    op: "save",
    baseRevision: saved.revision,
    baseLayoutRevision: saved.layoutRevision,
    definition,
    layout: saved.layout,
  };
  expect((await post(page, change)).body.revision).toBe(saved.revision + 1);
  expect((await post(page, change)).status).toBe(409);

  await open(page, "market-plan");
  await run(page);
  await page.getByRole("button", { name: "Link exact numbers" }).click();
  await expect(review).toContainText("Dogwood Digital");
  await expect(review).not.toContainText("Alder Search");
});

test("an agent edits the graph over MCP and sends only the draft a person approved", async ({
  page,
  baseURL,
}) => {
  const call = await agent(baseURL);
  const saved = JSON.parse(await call("get_graph", { graph: "campaign" }));
  await call("save_graph", {
    definition: { ...saved.definition, name: "Campaign from an agent" },
    baseRevision: saved.revision,
    layout: saved.layout,
  });

  await open(page, "campaign");
  await expect(
    page.getByLabel("Graph", { exact: true }).locator("option:checked"),
  ).toHaveText("Campaign from an agent");
  await run(page);
  await page.getByRole("button", { name: "Link exact numbers" }).click();
  await expect(page.getByLabel("Companies to review")).toBeVisible();
  await expect(
    page.getByRole("list", { name: "Source coverage" }),
  ).toContainText("returned");
  await page.getByRole("button", { name: /^approved$/i }).click();
  await expect(page.getByLabel("Message to approve")).toContainText(
    "Question for Alder Search",
  );
  expect(JSON.parse(await call("list_drafts"))).toEqual([]);
  await page.getByRole("button", { name: /^approved$/i }).click();
  await expect(
    page.getByText(/^Ready for a sending agent/).first(),
  ).toBeVisible();

  const [{ draftId }] = JSON.parse(await call("list_drafts"));
  const claim = { draftId, claimId: "browser-claim", agent: "Mailer" };
  await call("claim_draft", claim);
  await call("record_send", { ...claim, outcome: "sent", receipt: "msg-1" });
  await call("record_reply", { ...claim, reply: "Call me" });
  await expect(page.getByText("replied: 1")).toBeVisible();
  await page.getByRole("button", { name: "Inspect run history" }).click();
  const history = page.getByRole("region", { name: "Run history" });
  await expect(history).toContainText("1 reported sent");
  await expect(history).toContainText("Delivery is unconfirmed");
  await history.getByText(/Recent decisions/).click();
  await expect(history).toContainText("agent · reply reported");
  await expect(history).toContainText("agent · draft handoff · reported sent");
  await expect(history).not.toContainText("msg-1");
});

test("an unfinished graph can be saved but not run", async ({ page }) => {
  await open(page, "outbound");
  const opened = await post(page, { op: "open" });
  const saved = opened.body.graphs.find(
    (g: { definition: { id: string } }) => g.definition.id === "outbound",
  );
  const save = await post(page, {
    op: "save",
    baseRevision: saved.revision,
    baseLayoutRevision: saved.layoutRevision,
    definition: { ...saved.definition, edges: [] },
    layout: saved.layout,
  });
  expect(save.status).toBe(200);
  const start = await post(page, {
    op: "start",
    requestId: crypto.randomUUID(),
    graph: "outbound",
    revision: save.body.revision,
    event: "test",
    grants: [],
  });
  expect(start.status).toBe(422);
  expect(start.body.error).toContain("connect");
});

test("a person can create and keep an unfinished custom graph", async ({
  page,
}) => {
  await open(page, "market-plan");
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
  await menu.getByLabel("Search steps").fill("Company decision");
  await menu.getByRole("button", { name: /^Company decision/ }).click();
  await expect(page.getByLabel("Prompt")).toHaveValue(
    /Decide only from the verified facts/,
  );
  await expect(page.getByLabel("Question")).toHaveValue(
    /Does the evidence show/,
  );
  await expect(
    page.getByRole("textbox", { name: "agent", exact: true }),
  ).toHaveValue("jev");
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

test("a step shows its source, behavior and technical contract", async ({
  page,
}) => {
  await open(page, "find-companies");
  await page
    .locator(".react-flow__node", { hasText: "Search Companies House" })
    .click();
  const how = page.getByRole("region", { name: "How this step works" });
  await expect(how).toContainText("Uses");
  await expect(how).toContainText("market");
  await expect(how).toContainText("Using Companies House");
  await expect(how).toContainText("company-list");
  const contract = page.getByRole("region", { name: "Technical contract" });
  await expect(contract).toContainText("discover-companies@1");
  await expect(contract).toContainText("companies-house.read");

  await page.getByLabel("Graph", { exact: true }).selectOption("market-plan");
  await page
    .locator(".react-flow__node", { hasText: "Find companies" })
    .getByRole("heading")
    .click();
  await expect(contract).toContainText("find-companies@");
  await expect(contract).toContainText("discover-companies@1");
  await expect(contract).toContainText("companies-house.read");
});

test("a stopped run keeps its packet but offers no decisions", async ({
  page,
}) => {
  await open(page, "market-plan");
  await run(page);
  await page.getByRole("button", { name: "Link exact numbers" }).click();
  const decision = page.getByRole("button", { name: /^approved$/i });
  await expect(decision).toBeVisible();
  await page.getByRole("button", { name: "Stop run" }).click();
  await expect(decision).toBeHidden();
  await expect(page.getByLabel("Companies to review")).toBeVisible();
});

test("a person defines data, and an agent runs their function on it", async ({
  page,
  baseURL,
}) => {
  await open(page, "market-plan");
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

test("a person builds an agent with a tool, and it answers with quotes", async ({
  page,
  baseURL,
}) => {
  const call = await agent(baseURL);
  await call("save_data", {
    baseRevision: 0,
    definition: {
      id: "firm",
      name: "Firm",
      fields: [{ name: "title", kind: "text" }],
    },
  });
  await open(page, "market-plan");
  await page.getByRole("button", { name: "New graph" }).click();
  await expect(
    page.getByLabel("Graph", { exact: true }).locator("option:checked"),
  ).toHaveText("New graph");
  await page.getByRole("button", { name: "Add step" }).click();
  await page
    .getByRole("region", { name: "Add a step" })
    .getByRole("button", { name: /^Agent Give/ })
    .click();
  await page.getByLabel("Prompt").fill("List advisory firms");
  await expect(
    page.getByRole("button", { name: "Remove inputs 1" }),
  ).toHaveCount(0);
  const outputs = page.getByRole("group", { name: "outputs" });
  await outputs.getByRole("button", { name: "Add" }).click();
  await outputs.getByLabel("name").fill("firms");
  await outputs.getByLabel("type").selectOption({ label: "list of Firm r1" });
  const contract = page.getByRole("region", { name: "Technical contract" });
  await expect(contract).toContainText("model.call");
  await expect(contract).not.toContainText("companies-house.read");
  await page.getByLabel("search-companies-house").check();
  await expect(contract).toContainText("companies-house.read");
  await page.getByRole("button", { name: "Save as reusable agent" }).click();
  await expect(page.locator(".gs-notice")).toContainText("Your agents");

  const saved = JSON.parse(await call("list_graphs")).find(
    (g: { name: string }) => g.name === "Agent",
  );
  await page.getByRole("button", { name: /^Save r/ }).click();
  await expect(page.getByLabel("Save state")).toContainText("Saved");
  await open(page, saved.graph);
  await run(page);
  await page.getByRole("tab", { name: "Live trace" }).click();
  const result = page.getByRole("region", { name: "Data: firms" });
  await expect(result).toContainText("title: Name: Alder Search");
  await expect(result.getByRole("link").first()).toHaveAttribute(
    "href",
    /register\.example/,
  );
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
  await open(page, "market-plan");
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
  await open(page, "market-plan");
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
  await open(page, "market-plan");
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
  await open(page, "market-plan");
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

test("an agent can return either its answer or unanswered", async ({
  page,
  baseURL,
}) => {
  const call = await agent(baseURL);
  await call("save_data", {
    baseRevision: 0,
    definition: {
      id: "route-firm",
      name: "Route firm",
      fields: [{ name: "title", kind: "text" }],
    },
  });
  await open(page, "market-plan");
  await page.getByRole("button", { name: "New graph" }).click();
  await expect(
    page.getByLabel("Graph", { exact: true }).locator("option:checked"),
  ).toHaveText("New graph");
  await page.getByRole("button", { name: "Add step" }).click();
  await page
    .getByRole("region", { name: "Add a step" })
    .getByRole("button", { name: /^Agent Give/ })
    .click();
  await page.getByLabel("Prompt").fill("List advisory firms");
  const outputs = page.getByRole("group", { name: "outputs" });
  await outputs.getByRole("button", { name: "Add" }).click();
  await outputs.getByLabel("name").fill("firms");
  await outputs
    .getByLabel("type")
    .selectOption({ label: "list of Route firm r1" });
  await page.getByLabel("search-companies-house").check();
  await expect(
    page.getByRole("region", { name: "How this step works" }),
  ).toContainText("firms (list of Route firm r1)");
  await page.getByRole("button", { name: "Add firms as graph output" }).click();
  await page
    .getByRole("button", { name: "Add unanswered as graph output" })
    .click();
  await page.locator(".react-flow__pane").click({ position: { x: 5, y: 300 } });
  const graphOutputs = page.getByRole("group", { name: "Outputs" });
  await expect(graphOutputs.getByLabel("Required")).toHaveCount(2);
  await expect(graphOutputs.getByLabel("Required").nth(0)).not.toBeChecked();
  await expect(graphOutputs.getByLabel("Required").nth(1)).not.toBeChecked();

  await page.getByRole("button", { name: /^Save r/ }).click();
  await expect(page.getByLabel("Save state")).toContainText("Saved");
  await run(page);
  await expect(page.getByRole("region", { name: "Data: firms" })).toContainText(
    "title: Name: Alder Search",
  );
});

test("a tool-only agent starts with no required company input", async ({
  page,
}) => {
  await open(page, "market-plan");
  await page.getByRole("button", { name: "New graph" }).click();
  await expect(
    page.getByLabel("Graph", { exact: true }).locator("option:checked"),
  ).toHaveText("New graph");
  await page.getByRole("button", { name: "Add step" }).click();
  await page
    .getByRole("region", { name: "Add a step" })
    .getByRole("button", { name: /^Agent Give/ })
    .click();
  await expect(
    page.getByLabel("Step details").getByRole("heading", { name: "Agent" }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "How this step works" }),
  ).toContainText("Nothing");
  await expect(
    page.getByRole("button", { name: "Remove inputs 1" }),
  ).toHaveCount(0);
  await expect(
    page.locator(".react-flow__node", { hasText: "Agent" }),
  ).not.toContainText("company");
  await page.getByLabel("Prompt").fill("List advisory firms");
  await page.getByLabel("search-companies-house").check();
  await expect(
    page.getByRole("region", { name: "Technical contract" }),
  ).toContainText("companies-house.read");
});

test("scripted Eve edits a draft from conversation and MCP without treating a typed example as a sample", async ({
  page,
  baseURL,
}) => {
  await open(page, "market-plan");
  await page.getByRole("button", { name: "New graph" }).click();
  const eve = page.getByRole("region", { name: "Eve", exact: true });
  const ask = eve.getByRole("textbox");
  await expect(
    eve.getByRole("heading", { name: "What should Eve build?" }),
  ).toBeVisible();
  await expect(eve).toContainText("scripted model");
  await expect(page.getByLabel("Graph", { exact: true })).not.toHaveValue(
    "market-plan",
  );
  const id = await page.getByLabel("Graph", { exact: true }).inputValue();
  const call = await agent(baseURL);
  const before = JSON.parse(await call("get_graph", { graph: id }));
  expect(before.definition.nodes).toEqual([]);
  await ask.fill("Fictional orbital spacetime couriers");
  await ask.press("Enter");
  await expect(eve).toContainText("one unambiguous GB registry label");
  await expect(
    eve.getByRole("button", { name: "Apply", exact: true }),
  ).toHaveCount(0);
  const question =
    "Find UK ice cream makers and check how wholesale order changes reach the packing team.";
  await ask.fill(question);
  await ask.press("Enter");
  await expect(eve).toContainText("Eve · Simulated model · Preview");
  await expect(eve).toContainText("Simulated market question");
  await eve.getByText(/0 specialists · .*missing research steps/).click();
  await expect(eve.getByText("Find companies from the market.")).toBeVisible();
  await expect(eve).toContainText("10520 Manufacture of ice cream");
  await expect(eve).not.toContainText("70229");
  await eve.getByRole("button", { name: "Revise", exact: true }).click();
  await eve
    .getByLabel("What should Eve change?")
    .fill("Change the scope to include deliveries.");
  await eve.getByRole("button", { name: "Update preview" }).click();
  await expect(eve.getByRole("alert")).toContainText(
    "The preview is unchanged.",
  );
  await expect(eve).toContainText("10520 Manufacture of ice cream");
  await eve.getByRole("button", { name: "Back", exact: true }).click();
  await expect(
    eve.getByText("Return the findings for human review."),
  ).toBeVisible();
  expect(JSON.parse(await call("get_graph", { graph: id }))).toEqual(before);
  await eve.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(eve).toContainText("scripted model");
  await ask.fill("How are adjustments checked at the dispatch site?");
  await ask.press("Enter");
  await expect(eve).toContainText("Changes Example market");
  const revision = eve
    .locator(".gs-compare")
    .filter({ hasText: "config.question" });
  await expect(revision).toContainText(question);
  await expect(revision).toContainText(
    "How are adjustments checked at the dispatch site?",
  );
  await eve.getByRole("button", { name: "Apply", exact: true }).click();
  await page.getByRole("button", { name: "Save r2", exact: true }).click();
  await expect(page.getByLabel("Save state")).toContainText("Saved r2");
  const saved = JSON.parse(await call("get_graph", { graph: id }));
  expect(saved.definition.nodes[0].config.question).toBe(
    "How are adjustments checked at the dispatch site?",
  );
  const update = JSON.parse(
    await call("ask_eve", {
      definition: saved.definition,
      selected: "market",
      goal: "Who checks returned jobs?",
    }),
  );
  expect(update.source).toBe("simulation");
  expect(update.preview.nodes[0].config.question).toBe(
    "Who checks returned jobs?",
  );
  expect(JSON.parse(await call("get_graph", { graph: id }))).toEqual(saved);
});

test("a scripted Eve specialist handoff is editable, reviewed and replayed on a pinned market", async ({
  page,
  baseURL,
}) => {
  const call = await agent(baseURL);
  const { definitions } = JSON.parse(
    await call("plan_research", {
      prefix: "dispatch-" + crypto.randomUUID().slice(0, 8),
      name: "Fictional dispatch check",
      question: "What changes between order intake and packing?",
      industries: ["10520"],
      region: null,
      clues: ["amended orders by hand"],
      against: ["automatically sync revised orders"],
      supportingQuery:
        "UK ice cream manufacturer wholesale order changes phone cutoff",
      contraryQuery:
        "UK ice cream wholesale amend order online portal dispatch",
      kind: "workflow_step",
    }),
  );
  const [sources, discovery, body, root] = definitions;
  for (const definition of [sources, discovery, body])
    await call("save_graph", { definition, baseRevision: 0 });
  await open(page, body.id);
  const eve = page.getByRole("region", { name: "Eve", exact: true });
  await eve
    .getByRole("textbox")
    .fill("Test a handoff against the current order evidence.");
  await eve.getByRole("textbox").press("Enter");
  await expect(eve).toContainText(
    "Simulated handoff with two editable Eve specialists",
  );
  await expect(eve.getByText("2 specialists", { exact: true })).toBeVisible();
  await eve.getByText("Process triage", { exact: true }).click();
  const route = eve.getByRole("button", {
    name: "Inspect Exception reviewer from exceptions",
  });
  await expect(eve.getByLabel("Routes from Process triage")).toContainText(
    "Graph output · result",
  );
  await route.focus();
  await page.keyboard.press("Enter");
  await expect(
    eve.locator("summary").filter({ hasText: "Exception reviewer" }),
  ).toBeFocused();
  await expect(eve.getByText(/Skills · challenge-v1/)).toBeVisible();
  await expect(eve.getByText(/Tools · .*inspect_handoff/)).toBeVisible();
  const beforeRevision = JSON.parse(
    await call("get_graph", { graph: body.id }),
  );
  await eve.getByRole("button", { name: "Revise", exact: true }).click();
  const revision = "Check failed order imports with the dispatch supervisor.";
  await eve.getByLabel("What should Eve change?").fill(revision);
  await eve.getByRole("button", { name: "Update preview" }).click();
  await expect(eve.getByText(revision)).toBeVisible();
  await expect(eve.getByText("2 specialists", { exact: true })).toBeVisible();
  expect(JSON.parse(await call("get_graph", { graph: body.id }))).toEqual(
    beforeRevision,
  );
  if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1")
    await page.screenshot({
      path: test.info().outputPath("synthetic-assignment-preview.png"),
      animations: "disabled",
    });
  await eve.getByRole("button", { name: "Apply", exact: true }).click();
  const agents = page.getByRole("tab", { name: "Agents", exact: true });
  await agents.click();
  const cards = page.getByRole("region", { name: "Agent cards" });
  await expect(cards).toContainText("Process triage");
  await expect(cards).toContainText("inspect_contrary");
  await cards.getByRole("button", { name: /Exception reviewer/ }).click();
  const step = page.getByLabel("Step details");
  await expect(
    step.getByRole("textbox", { name: "goal", exact: true }),
  ).toHaveValue(revision);
  await step
    .getByRole("textbox", { name: "goal", exact: true })
    .fill("Find who owns exceptions at the packing station.", {
      timeout: 5000,
    });
  await expect(step.getByLabel("inspect_handoff")).toBeChecked();
  const skills = step.getByRole("group", { name: "Research skills" });
  const catalogue = JSON.parse(await call("list_research_skills"));
  await expect(
    skills.getByRole("checkbox", { name: "challenge-v1" }),
  ).toBeChecked();
  const challenge = catalogue.find(
    (entry: { name: string }) => entry.name === "challenge-v1",
  );
  await skills.getByText(challenge.purpose).click();
  await expect(skills).toContainText(challenge.evaluation);
  await skills.getByRole("checkbox", { name: "handoff-v1" }).check();
  await expect(
    step.getByRole("textbox", { name: "stop conditions 1", exact: true }),
  ).toHaveValue(/Abstain/);
  await page.getByRole("button", { name: "Save r2", exact: true }).click();
  await expect(page.getByLabel("Save state")).toContainText("Saved r2");
  const updated = JSON.parse(
    await call("get_graph", { graph: body.id, revision: 2 }),
  );
  expect(
    updated.definition.nodes.find((n: { id: string }) => n.id === "reviewer")
      .config.goal,
  ).toContain("packing station");
  expect(
    updated.definition.nodes.find((n: { id: string }) => n.id === "reviewer"),
  ).toMatchObject({
    revision: 2,
    config: { skills: ["challenge-v1", "handoff-v1"] },
  });
  root.nodes.find((n: { kind: string }) => n.kind === "foreach").body.revision =
    2;
  await call("save_graph", { definition: root, baseRevision: 0 });
  await open(page, root.id);
  await run(page);
  const link = page.getByRole("button", { name: "Link exact numbers" });
  const packet = page.getByLabel("Companies to review");
  await expect(link.or(packet)).toBeVisible({ timeout: 15000 });
  if (await link.isVisible()) await link.click();
  await expect(packet).toContainText("Drift Ice Cream", { timeout: 18000 });
  await page.getByRole("button", { name: /^approved$/i }).click();
  await expect(page.getByLabel("Reviewed companies")).toBeVisible();
  await agents.click();
  const handoffs = cards.getByRole("region", { name: "Specialist handoffs" });
  await expect(handoffs).toContainText(/Drift Ice Cream.*manual/i);
  await expect(handoffs).toContainText(/Summit Scoops.*Abstained/);
  const exception = handoffs
    .locator("details")
    .filter({ hasText: /Glacier Kitchen.*reviewer/i });
  await exception.locator("summary").click();
  await expect(exception).toContainText("automatically sync revised orders");
  await expect(exception).toContainText("Check which exceptions");
  await expect(exception).toContainText("Fixture");
  if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1") {
    await exception.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: test.info().outputPath("synthetic-handoffs.png"),
      animations: "disabled",
    });
  }
  const nested = page.getByRole("button", {
    name: /^Open Research each company · r2 · 4 agents · Process triage, Exception reviewer/,
  });
  await expect(nested).toBeVisible();
  await nested.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.locator(".gs-card").filter({ hasText: "Process triage" }),
  ).toBeVisible();
  await expect(
    page.locator(".gs-card").filter({ hasText: "Exception reviewer" }),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Graph path" }),
  ).toContainText("Research each company");
  const company = page.getByLabel("Shown part of Research each company");
  await company.selectOption("item:GB:00000011");
  await expect(handoffs).toContainText("Drift Ice Cream");
  await expect(handoffs).not.toContainText("Glacier Kitchen");
  await company.selectOption("item:GB:00000012");
  await expect(handoffs).not.toContainText("Drift Ice Cream");
  await expect(handoffs).not.toContainText("Summit Scoops");
  await exception.locator("summary").click();
  await expect(exception).toContainText("automatically sync revised orders");
  if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1") {
    await page.screenshot({
      path: test.info().outputPath("synthetic-specialists.png"),
      animations: "disabled",
    });
  }
  const completed = JSON.parse(await call("list_runs")).find(
    (r: { graph: string }) => r.graph === root.id,
  );
  const activityResponse = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === "/api/workflow" &&
      r.request().method() === "POST" &&
      r.request().postDataJSON().op === "inspectRun",
  );
  await page.getByRole("tab", { name: "Live trace" }).click();
  await page.getByRole("button", { name: "Inspect run history" }).click();
  const activityRead = await activityResponse;
  expect(activityRead.request().postData()).not.toContain("GB:");
  const recorded = (await activityRead.json()).activity;
  const area = page.getByRole("region", { name: "Recorded activity" });
  await area.getByText(/^Activity by card/).click();
  const specialistRows = area.locator("details.gs-activity-row");
  const reviewer = specialistRows.filter({ hasText: "Exception reviewer" });
  const triage = specialistRows.filter({ hasText: "Process triage" });
  const branch = root.nodes.find(
    (node: { kind: string }) => node.kind === "foreach",
  ).id;
  const viewed = JSON.parse(
    await call("inspect_run", {
      run: completed.run,
      activityPath: [branch, "item:*", "reviewer"],
    }),
  );
  expect(viewed.activity.cards[0]).toMatchObject({
    path: [branch, "item:*", "reviewer"],
    graph: body.id,
    revision: 2,
    operation: "company-specialist",
    invocations: 3,
    skipped: 2,
  });
  expect(viewed.activity.omittedCards).toBe(0);
  expect(JSON.stringify(viewed.activity)).not.toMatch(
    /GB:|Drift Ice|Summit Scoops|receipt|\.example/,
  );
  const callsByCard = recorded.cards.filter(
    (card: { operation: string }) => card.operation === "company-specialist",
  );
  expect(callsByCard).toHaveLength(2);
  await area.getByLabel("Filter card activity").selectOption("calls");
  for (const [name, row] of [
    ["triage", triage],
    ["reviewer", reviewer],
  ] as const) {
    const card = callsByCard.find(
      (card: { path: string[] }) => card.path.at(-1) === name,
    );
    expect(card.effects.modelCalls).toBeGreaterThan(0);
    expect(viewed.activity.cards).toContainEqual(card);
    await expect(row).toContainText(card.effects.modelCalls + " model");
    await expect(row).toContainText("Each item");
    await expect(row).toContainText("3 steps · " + card.skipped + " skipped");
  }
  await expect(area).not.toContainText("GB:");
  if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1") {
    await reviewer.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: test.info().outputPath("nested-card-activity.png"),
      animations: "disabled",
    });
  }
  await area.getByLabel("Filter card activity").selectOption("skipped");
  await expect(reviewer).toBeVisible();
  await expect(triage).toHaveCount(0);
  const replay = JSON.parse(await call("replay_run", { run: completed.run }));
  expect(replay).toMatchObject({ status: "same", changes: [], missing: [] });
  await open(page, root.id);
  const dashboard = page.getByRole("button", {
    name: "Dashboard",
    exact: true,
  });
  const loading = Promise.withResolvers<void>();
  await page.route("**/api/workflow", async (route) => {
    if (route.request().postDataJSON()?.op === "accounts")
      await loading.promise;
    await route.continue();
  });
  await dashboard.click();
  const board = page.getByRole("dialog", { name: "Evidence by company" });
  try {
    await expect(board).toContainText("Opening reviewed lists");
    await expect(
      board.getByRole("button", { name: "Refresh lists" }),
    ).toBeDisabled();
  } finally {
    loading.resolve();
  }
  await expect(board).toContainText("3 distinct companies");
  await board.getByRole("button", { name: /Unknown/ }).click();
  await expect(
    board.getByRole("region", { name: "Contributing companies" }),
  ).toContainText("Summit Scoops");
  await board.getByText(/Summit Scoops · Unknown/).click();
  const contributing = board.getByRole("region", {
    name: "Contributing companies",
  });
  await expect(contributing).toContainText(
    /Fictional dispatch check · Run [0-9]+ · r1/,
  );
  await expect(contributing).toContainText(
    "What changes between order intake and packing?",
  );
  await expect(contributing).toContainText(
    "No checked evidence in this selection.",
  );
  await board.getByRole("button", { name: /Contradicted/ }).click();
  await board.getByText(/Glacier Kitchen · Contradicted/).click();
  await expect(contributing).toContainText("Claim under review");
  await expect(contributing).toContainText(
    /Fictional dispatch check · Run [0-9]+ · r1/,
  );
  await expect(contributing).toContainText("automatically sync revised orders");
  if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1") {
    await page.screenshot({
      path: test.info().outputPath("synthetic-dashboard.png"),
      animations: "disabled",
    });
  }
  await board.getByRole("button", { name: "Pin to graph" }).click();
  await page.getByRole("button", { name: "Save r2", exact: true }).click();
  await expect(page.getByLabel("Save state")).toContainText("Saved r2");
  await open(page, root.id);
  await dashboard.click();
  await expect(board).toContainText("Pinned selection");
  await expect(board).toContainText("3 distinct companies");
  await board.getByRole("button", { name: "Refresh lists" }).click();
  await expect(board).toContainText("Reviewed lists");
  await board.getByRole("button", { name: "Close dashboard" }).click();
  const pinned = JSON.parse(
    await call("get_graph", { graph: root.id, revision: 2 }),
  );
  expect(pinned.definition.dashboard.snapshot).toEqual({
    mode: "test",
    runs: [completed.run],
    reviews: [expect.stringMatching(/^[a-f0-9]{64}$/)],
  });
  // Neither r2 nor r3 has a run. The saved graph library is the source of truth.
  await call("save_graph", {
    definition: {
      ...pinned.definition,
      dashboard: { ...pinned.definition.dashboard, title: "New dispatch view" },
    },
    baseRevision: 2,
  });
  await open(page, root.id);
  await dashboard.click();
  const latest = page.getByRole("dialog", { name: "New dispatch view" });
  await expect(latest).toContainText("3 distinct companies");
  const selector = page.getByLabel("Dashboard revision");
  await selector.selectOption(root.id + "@2");
  await expect(board).toContainText("Viewing saved r2 read only");
  await expect(board).toContainText("3 distinct companies");
  await expect(
    board.getByRole("button", { name: "Refresh lists" }),
  ).toBeDisabled();
  await expect(board.getByRole("button", { name: "Pin to graph" })).toHaveCount(
    0,
  );
  await board.getByText(/View settings/).click();
  await expect(board.getByLabel("Dashboard title")).toBeDisabled();
  await selector.selectOption("");
  await expect(latest.getByLabel("Dashboard title")).toHaveValue(
    "New dispatch view",
  );
  await latest.getByRole("button", { name: "Close dashboard" }).click();
  await expect(page.getByLabel("Save state")).toContainText("Saved r3");
});

test("the canvas distinguishes a pinned specialist from the latest editable draft by keyboard", async ({
  page,
  baseURL,
}) => {
  const call = await agent(baseURL);
  const {
    definitions: [body, root],
  } = JSON.parse(
    await call("plan_enrichment", {
      prefix: "clay-" + crypto.randomUUID().slice(0, 8),
      market: "Ceramics",
      goal: "Compare kiln dispatch evidence.",
      rounds: 1,
    }),
  );
  body.nodes[0].title = "Kiln researcher";
  await call("save_graph", { definition: body, baseRevision: 0 });
  await call("save_graph", { definition: root, baseRevision: 0 });
  body.nodes[0].title = "Shift investigator";
  await call("save_graph", { definition: body, baseRevision: 1 });
  await open(page, root.id);
  const parent = page
    .locator(".gs-card")
    .filter({ hasText: "Design better enrichment tests" });
  await expect(parent).toContainText("r1 · 2 agents · Kiln researcher");
  await parent
    .getByRole("button", { name: /Open latest draft/ })
    .press("Enter");
  await expect(
    page.locator(".gs-card").filter({ hasText: "Shift investigator" }),
  ).toBeVisible();
  await open(page, root.id);
  await run(page);
  await page.getByRole("button", { name: "Back to editing" }).click();
  const question = page.getByRole("textbox", {
    name: "Ask Eve to change this graph",
  });
  await question.fill("Unapplied study title");
  await question.press("Enter");
  await expect(
    page.locator(".gs-card").filter({ hasText: "Unapplied study title" }),
  ).toBeVisible();
  await expect(page.locator(".gs-card button")).toHaveCount(0);
  await page.getByLabel("Runs", { exact: true }).selectOption({ index: 1 });
  await expect(
    page.locator(".gs-card").filter({ hasText: "Unapplied study title" }),
  ).toHaveCount(0);
  await expect(parent).toBeVisible();

  const pinned = page.getByRole("button", {
    name: /Open Design better enrichment tests · r1 · 2 agents · Kiln researcher/,
  });
  await pinned.press("Enter");
  await expect(
    page.locator(".gs-card").filter({ hasText: "Kiln researcher" }),
  ).toBeVisible();
  await expect(
    page.locator(".gs-card").filter({ hasText: "Shift investigator" }),
  ).toHaveCount(0);
});

test("two approvals with changed coverage queue one reviewable Eve follow-up and replay it offline", async ({
  page,
  baseURL,
}) => {
  const call = await agent(baseURL);
  const { definitions } = JSON.parse(
    await call("plan_research", {
      prefix: "follow-" + crypto.randomUUID().slice(0, 8),
      name: "Fictional change in order handling",
      question: "What changes between order intake and packing?",
      industries: ["10520"],
      region: null,
      kind: "workflow_step",
      clues: ["amended orders by hand"],
      against: ["automatically sync revised orders"],
      supportingQuery:
        "UK ice cream manufacturer wholesale order changes phone cutoff",
      contraryQuery:
        "UK ice cream wholesale amend order online portal dispatch",
    }),
  );
  const [sources, discovery, body, root] = definitions;
  // Baseline records the companies before document reading is enabled.
  const baseline = {
    ...body,
    nodes: [body.nodes[0]],
    edges: body.edges
      .slice(0, 3)
      .map((edge: { from: { node: string } }) =>
        edge.from.node === "input"
          ? edge
          : { ...edge, to: { node: "output", port: "result" } },
      ),
  };
  for (const definition of [sources, discovery, baseline, root])
    await call("save_graph", { definition, baseRevision: 0 });
  async function approve() {
    await open(page, root.id);
    await run(page);
    const link = page.getByRole("button", { name: "Link exact numbers" });
    const packet = page.getByLabel("Companies to review");
    await expect(link.or(packet)).toBeVisible({ timeout: 15000 });
    if (await link.isVisible()) await link.click();
    await expect(packet).toContainText("Drift Ice Cream", { timeout: 18000 });
    await page.getByRole("button", { name: /^approved$/i }).click();
    await expect(page.getByLabel("Reviewed companies")).toBeVisible();
    const runId = await page.getByLabel("Runs", { exact: true }).inputValue();
    await open(page, root.id);
    await page.getByRole("button", { name: "Dashboard", exact: true }).click();
    await page
      .getByText("Follow up on changed evidence", { exact: true })
      .click();
    await page.getByRole("button", { name: "Check for changes" }).click();
    return runId;
  }
  const baselineId = await approve();
  await expect(page.getByText(/No eligible change/)).toBeVisible();
  await call("save_graph", { definition: body, baseRevision: 1 });
  root.nodes.find((n: { kind: string }) => n.kind === "foreach").body.revision =
    2;
  await call("save_graph", { definition: root, baseRevision: 1 });
  const revisedId = await approve();
  const board = page.getByRole("dialog", { name: "Evidence by company" });
  await expect(board).toContainText("workflow step 0/0/0/3 → 1/1/0/1");
  const goal = "Check where operators need a manual correction.";
  await board.getByLabel("Research goal").fill(goal);
  const budget = board.getByLabel("Budget in US cents");
  await budget.fill("101");
  const queue = board.getByRole("button", { name: "Queue for review" });
  await expect(queue).toBeDisabled();
  await budget.fill("45");
  await queue.click();
  const link = board.getByRole("link", { name: "Open task in Studio" });
  await expect(link).toBeVisible();
  const href = await link.getAttribute("href");
  await board.getByRole("button", { name: "Check for changes" }).click();
  await queue.click();
  await expect(link).toHaveAttribute("href", href!);
  // Use the link in this window to keep the browser run to a single tab.
  await page.goto(new URL(href!, page.url()).href);
  const decision = page.getByLabel("Decision: Review changed coverage");
  await expect(decision).toContainText(goal);
  await page.reload();
  await expect(decision).toContainText("45 US cents");
  await expect(decision).toContainText("Fictional change in order handling");
  await expect(decision).toContainText("Model cap $0.45");
  await expect(
    decision.getByRole("link", { name: /Run [0-9]+ · r/ }),
  ).toHaveCount(2);
  await decision.getByRole("button", { name: /^plan$/i }).click();
  const result = page.getByLabel("Enrichment experiments");
  await expect(result).toContainText("2 reviewed", { timeout: 10000 });
  await expect(result).toContainText("3 companies");
  await expect(result).toContainText(/shortlist/i);
  const sourcesAfterDecision = page.getByRole("region", {
    name: "Follow-up decision",
  });
  await expect(sourcesAfterDecision).toContainText("Planning approved");
  await expect(sourcesAfterDecision.getByRole("link")).toHaveCount(2);
  await expect(sourcesAfterDecision).toContainText("Model cap $0.45");
  const task = new URL(page.url()).searchParams.get("run");
  expect(JSON.parse(await call("replay_run", { run: task }))).toMatchObject({
    status: "same",
    changes: [],
    missing: [],
  });
  if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1")
    await page.screenshot({
      path: test.info().outputPath("synthetic-follow-up.png"),
      animations: "disabled",
    });
  await open(page, root.id);
  await page.getByRole("button", { name: "Dashboard", exact: true }).click();
  await page
    .getByText("Follow up on changed evidence", { exact: true })
    .click();
  await page.getByRole("button", { name: "Check for changes" }).click();
  const history = board.getByRole("region", { name: "Follow-up history" });
  await expect(history.getByRole("link", { name: goal })).toHaveAttribute(
    "href",
    href!,
  );
  await expect(history).toContainText("complete · finished");
  await expect(history).toContainText("Cap $0.45");
  await expect(history.getByRole("link")).toHaveCount(1);
  await board
    .getByLabel("Research goal")
    .fill("Consider a separate check for returned orders.");
  await queue.click();
  const other = await link.getAttribute("href");
  expect(other).not.toBe(href);
  await page.goto(new URL(other!, page.url()).href);
  await decision.getByRole("button", { name: /^dismiss$/i }).click();
  await expect(result).toContainText("0 reviewed");
  await page.reload();
  await expect(sourcesAfterDecision).toContainText("Dismissed before planning");
  await expect(sourcesAfterDecision.getByRole("link")).toHaveCount(2);

  await open(page, root.id);
  await page.getByLabel("Runs", { exact: true }).selectOption(revisedId);
  await page.getByRole("button", { name: "Inspect run history" }).click();
  await page
    .getByRole("combobox", { name: /Compare with run/ })
    .selectOption(baselineId);
  await page.getByRole("button", { name: "Compare runs" }).click();
  const diff = page.getByRole("region", { name: "Run comparison" });
  await expect(diff).toContainText("Changed · Research each company");
  await expect(diff).toContainText(
    "Research each company / Each item / Read one workflow step",
  );
  await expect(diff).toContainText("complete · read × 2");
  await expect(diff).toContainText("complete · contradicted × 1");
  await expect(diff).toContainText("skipped × 1");
  await expect(diff.getByRole("definition").first()).toHaveText("0 → 4");
  await expect(diff).not.toContainText("Drift Ice Cream");
  if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1") {
    await diff.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: test.info().outputPath("nested-run-comparison.png"),
      animations: "disabled",
    });
  }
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
}) => {
  await open(page, "find-companies");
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

test("Studio and HTTP MCP check expected exits, show a counterexample and leave deliberate abstention unverified", async ({
  page,
  baseURL,
}) => {
  const { call, id } = await routingGraph(baseURL);
  const { definition } = JSON.parse(await call("get_graph", { graph: id }));
  const { defaultConfig } = JSON.parse(
    await call("get_operation", { operation: "agent", revision: 3 }),
  );
  const { type } = definition.outputs.result;
  definition.inputs = { record: { type, required: true } };
  definition.nodes[0].config = {
    ...definition.nodes[0].config,
    inputs: [{ name: "entry", type, required: true }],
    code: 'return {output:input.entry.note.value==="Manual review"?"other":"valid",value:input.entry};',
  };
  definition.nodes.push({
    id: "reader",
    title: "Check the note",
    kind: "operation",
    operation: "agent",
    revision: 3,
    config: {
      ...defaultConfig,
      goal: "Verify the restriction from a cited policy.",
      prompt: "Require an exact policy passage.",
      inputs: [{ name: "note", type, required: true }],
      outputs: [{ name: "finding", type }],
      tools: [],
      maxSteps: 2,
    },
  });
  definition.outputs.finding = { type, required: false };
  definition.outputs.gap = { type: "unanswered", required: false };
  definition.edges.push(
    {
      id: "record",
      from: { node: "input", port: "record" },
      to: { node: "route", port: "entry" },
    },
    {
      id: "inspect",
      from: { node: "route", port: "valid" },
      to: { node: "reader", port: "note" },
    },
    {
      id: "answer",
      from: { node: "reader", port: "finding" },
      to: { node: "output", port: "finding" },
    },
    {
      id: "gap",
      from: { node: "reader", port: "unanswered" },
      to: { node: "output", port: "gap" },
    },
  );
  await call("save_graph", { baseRevision: 1, definition });
  const check = (
    id: string,
    port: string | null,
    status = port ? "complete" : "skipped",
  ) => ({ path: [id], expected: [{ status, port, invocations: 1 }] });
  const manual = [
    check("route", "other"),
    check("extra", "check"),
    check("reader", null),
  ];
  const gap = [
    check("route", "valid"),
    check("extra", null),
    check("reader", "unanswered"),
  ];
  async function record(value: string, grants = ["model.call"]) {
    const { run } = JSON.parse(
      await call("start_run", {
        graph: id,
        revision: 2,
        requestId: crypto.randomUUID(),
        inputs: { record: { note: { value, evidence: [] } } },
        grants,
      }),
    );
    await expect
      .poll(async () => JSON.parse(await call("inspect_run", { run })).status)
      .toBe("complete");
    return run as string;
  }
  const first = await record("Manual review");
  const second = await record("Check policy");
  const extraGrant = await record("Check policy", [
    "model.call",
    "source.read",
  ]);
  const comparison = JSON.parse(
    await call("compare_runs", { before: extraGrant, after: second }),
  );
  expect(comparison).toMatchObject({
    grantChanges: { added: 0, removed: 1, limitsRaised: 0, limitsLowered: 0 },
    routes: [],
    runtimePinsChanged: false,
  });
  expect(JSON.stringify(comparison)).not.toContain("source.read");
  const cases = [
    { run: first, checks: manual },
    { run: second, checks: gap },
  ];
  const batch = JSON.parse(await call("evaluate_run_routes", { cases }));
  expect(batch.totals).toEqual({
    total: 6,
    matched: 6,
    mismatched: 0,
    unscorable: 0,
  });
  expect(JSON.stringify(batch)).not.toContain("Check policy");
  const checks = [
    manual[0],
    gap[1],
    check("reader", "unanswered", "abstained"),
  ];
  const mcp = JSON.parse(
    await call("evaluate_run_routes", { cases: [{ run: second, checks }] }),
  );
  expect(mcp.totals).toEqual({
    total: 3,
    matched: 1,
    mismatched: 1,
    unscorable: 1,
  });
  const before = await call("inspect_run", { run: second });
  await open(page, id);
  await page.getByLabel("Runs", { exact: true }).selectOption(second);
  await page.getByRole("button", { name: "Inspect run history" }).click();
  const history = page.getByRole("region", { name: "Run history" });
  const baseline = history.getByRole("combobox", { name: /Compare with run/ });
  await baseline.selectOption(extraGrant);
  await history.getByRole("button", { name: "Compare runs" }).click();
  const diff = history.getByRole("region", { name: "Run comparison" });
  await expect(diff).toContainText("Grants added 0 · removed 1");
  await expect(diff).toContainText("No recorded route changes.");
  await baseline.selectOption("");
  await history.getByText("Check expected routes", { exact: true }).click();
  const panel = history.getByRole("region", { name: "Expected routes" });
  const submit = panel.getByRole("button", {
    name: "Check routes",
    exact: true,
  });
  const results = panel.getByRole("region", { name: "Route check results" });
  const requests: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/workflow" && r.method() === "POST")
      requests.push(r.postDataJSON().op);
  });
  const field = (name: string) =>
    panel.getByRole("combobox", { name, exact: true });
  async function choose(i: number, card: string, exit: string) {
    if (i) await panel.getByRole("button", { name: "Add exit" }).click();
    await field("Card").nth(i).selectOption({ label: card });
    await field("Expected exit").nth(i).selectOption({ label: exit });
  }
  await expect(submit).toBeDisabled();
  await choose(0, "Choose path · route", "Exit · other");
  await choose(1, "Extra check · extra", "skipped");
  await choose(2, "Check the note · reader", "Abstain by choice");
  expect(requests).toEqual([]);
  await page.route(
    "**/api/workflow",
    (route) =>
      route.fulfill({
        status: 503,
        json: { error: "History temporarily unavailable." },
      }),
    { times: 1 },
  );
  await submit.click();
  await expect(panel.getByRole("alert")).toHaveText(
    "History temporarily unavailable.",
  );
  const result = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === "/api/workflow" &&
      r.request().postDataJSON().op === "evaluateRunRoutes",
  );
  await submit.click();
  expect(await (await result).json()).toEqual(mcp);
  await expect(results).toContainText(
    "1 matched · 1 mismatched · 1 unscorable",
  );
  await expect(results).toContainText("Choose path · mismatched");
  await expect(results.locator("code")).toHaveText([
    "route",
    "extra",
    "reader",
  ]);
  await expect(results).toContainText("complete · valid × 1");
  await expect(results).toContainText(
    "Deliberate abstention cannot be verified",
  );
  if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1") {
    await results.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: test.info().outputPath("route-counterexample.png"),
      animations: "disabled",
    });
  }
  await field("Expected exit").nth(0).selectOption({ label: "Exit · valid" });
  await expect(results).toHaveCount(0);
  await field("Expected exit")
    .nth(2)
    .selectOption({ label: "Exit · unanswered" });
  await choose(3, "Check the note · reader", "Abstain by choice");
  await expect(submit).toBeDisabled();
  await panel.getByRole("button", { name: "Remove expectation 4" }).click();
  await submit.click();
  await expect(results).toContainText(
    "3 matched · 0 mismatched · 0 unscorable",
  );
  await expect(results).toContainText("Synthetic conformance");
  if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1") {
    await results.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: test.info().outputPath("route-checks.png"),
      animations: "disabled",
    });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await history.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true);
  expect(requests).toEqual(Array(3).fill("evaluateRunRoutes"));
  expect(await call("inspect_run", { run: second })).toBe(before);
  expect(JSON.parse(await call("replay_run", { run: second })).status).toBe(
    "same",
  );
  const activity = history.getByRole("region", { name: "Recorded activity" });
  await activity.getByText(/^Activity by card/).click();
  const skipped = activity
    .locator("details.gs-activity-row")
    .filter({ hasText: "Extra check" });
  await skipped.locator("summary").click();
  await expect(skipped).toContainText("Never started");
  await expect(skipped).toContainText("route.other → source");
  await expect(skipped).toContainText("0 emitted · 1 other exit");
  await expect(skipped).not.toContainText("Highest card attempt");
  await expect(skipped).toContainText("1 skipped");
  await history.getByRole("button", { name: "Close history" }).click();
  // UI-only fixture for separate unresolved states after the real checks above.
  await page.route(
    "**/api/workflow",
    async (route) => {
      const json = await (await route.fetch()).json();
      const [first, second] = json.activity.cards.filter(
        (c: { skipped: number }) => !c.skipped,
      );
      Object.assign(first.effects, {
        done: 0,
        started: 1,
        unknown: 0,
        modelCalls: 1,
        unpriced: 1,
      });
      Object.assign(second.effects, {
        done: 0,
        started: 0,
        unknown: 1,
        modelCalls: 1,
        unpriced: 1,
      });
      Object.assign(json.effects, {
        done: 0,
        started: 1,
        unknown: 1,
        modelCalls: 2,
        unpriced: 2,
      });
      await route.fulfill({ json });
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "Inspect run history" }).click();
  await activity.getByText(/^Activity by card/).click();
  await activity
    .getByLabel("Filter card activity")
    .selectOption({ label: "With unresolved attempts" });
  const unresolved = activity.locator("details.gs-activity-row");
  await expect(unresolved).toHaveCount(2);
  await expect(unresolved.first()).toContainText("1 started · 0 unknown");
  await expect(unresolved.last()).toContainText("0 started · 1 unknown");
  await expect(skipped).toHaveCount(0);
});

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

test("Eve reviews only the selected pinned run, leaving the draft and recorded execution unchanged until apply", async ({
  page,
  baseURL,
}) => {
  const { call, id } = await routingGraph(baseURL);
  const requests: { op: string; reviewRun?: string }[] = [];
  page.on("request", (r) => {
    if (
      new URL(r.url()).pathname === "/api/workflow" &&
      r.method() === "POST" &&
      ["propose", "start", "decide", "save", "retry"].includes(
        r.postDataJSON().op,
      )
    )
      requests.push({
        op: r.postDataJSON().op,
        reviewRun: r.postDataJSON().reviewRun,
      });
  });
  await open(page, id);
  await run(page);
  await expect(page.getByRole("region", { name: "Data: valid" })).toContainText(
    "A matching entry",
  );
  await expect(
    page.getByRole("article", { name: "Extra check, Not taken" }),
  ).toBeVisible();
  const before = JSON.parse(await call("get_graph", { graph: id }));
  const runId = new URL(page.url()).searchParams.get("run")!;
  const review = page.locator(".gs-supervise");
  const toggle = review.locator("summary");
  await toggle.press("Enter");
  const question = review.getByRole("textbox");
  const focus = review.getByRole("combobox", { name: "Card Eve may edit" });
  await focus.selectOption("route");
  await expect(review.getByRole("status")).toContainText("Output valid");
  await focus.selectOption("extra");
  await expect(review.getByRole("status")).toContainText("skipped");
  await question.fill(
    "Inspect the skipped path. Show me the smallest change for review.",
  );
  await expect(review).toContainText("Scripted model");
  expect(requests.map((r) => r.op)).toEqual(["start"]);
  if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1")
    await page.screenshot({
      path: test.info().outputPath("review-run.png"),
      animations: "disabled",
    });
  // Simulate a temporary refusal before dispatch. The operator must be
  // able to retry without having lost their question or the pinned run.
  const reviewButton = review.getByRole("button", {
    name: "Ask Eve about this run",
  });
  await page.route("**/api/workflow", async (route) => {
    if (route.request().postDataJSON().op !== "propose")
      return route.continue();
    await route.fulfill({
      status: 503,
      json: { error: "Run review unavailable." },
    });
  });
  await reviewButton.click();
  await expect(review.getByRole("alert")).toHaveText("Run review unavailable.");
  await expect(question).toHaveValue(/Inspect the skipped path/);
  expect(new URL(page.url()).searchParams.get("run")).toBe(runId);
  await page.unroute("**/api/workflow");
  const response = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === "/api/workflow" &&
      r.request().postDataJSON().op === "propose",
  );
  await review.getByRole("button", { name: "Ask Eve about this run" }).click();
  const answer = await response;
  expect(answer.request().postDataJSON().selected).toBe("extra");
  const earlier = await answer.json();
  const eve = page.getByRole("region", { name: "Eve", exact: true });
  await expect(eve).toContainText(/Preview · Run \d+ · r1/);
  await expect(eve).toContainText("Extra check was skipped");
  await expect(page.locator('[data-mark="edited"]')).toHaveCount(1);
  await expect(page.locator('[data-mark="edited"]')).toContainText(
    "Extra check",
  );
  const comparison = eve.locator(".gs-compare");
  await expect(comparison).toHaveCount(1);
  await expect(comparison).toContainText("Card brief");
  await expect(comparison).toContainText("Current");
  await expect(comparison).toContainText("Proposed");
  expect(earlier.proposal.changes).toEqual([
    {
      type: "replaceNode",
      node: {
        ...before.definition.nodes.find(
          (n: { id: string }) => n.id === "extra",
        ),
        brief: expect.stringContaining("skipped"),
      },
    },
  ]);
  await expect(comparison).toContainText(
    earlier.proposal.changes[0].node.brief,
  );
  if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1")
    await page.screenshot({
      path: test.info().outputPath("review-preview.png"),
      animations: "disabled",
    });
  await expect(
    eve.getByRole("button", { name: "Apply", exact: true }),
  ).toBeVisible();
  expect(requests).toEqual([
    { op: "start" },
    { op: "propose", reviewRun: runId },
    { op: "propose", reviewRun: runId },
  ]);
  expect(JSON.parse(await call("get_graph", { graph: id }))).toEqual(before);
  await eve.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.getByLabel("Save state")).toContainText("1 step edited");
  await expect(page.locator('[data-mark="edited"]')).toHaveCount(0);
  await expect(
    page.getByRole("article", { name: "Extra check", exact: true }),
  ).toContainText(earlier.proposal.changes[0].node.brief);
  expect(JSON.parse(await call("get_graph", { graph: id }))).toEqual(before);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByLabel("Save state")).toHaveText("Saved r1");
  const runs = page.getByLabel("Runs", { exact: true });
  // Simulate a delayed copy of the real preview. A late answer must never
  // replace the graph after the operator has left that recorded run.
  const hold = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  await page.route("**/api/workflow", async (route) => {
    if (route.request().postDataJSON().op !== "propose")
      return route.continue();
    ready.resolve();
    await hold.promise;
    await route.fulfill({ json: earlier });
  });
  await runs.selectOption(runId);
  await toggle.click();
  await question.fill("Review this recorded path again.");
  await review.getByRole("button", { name: "Ask Eve about this run" }).click();
  await ready.promise;
  await page.getByRole("button", { name: "Back to editing" }).click();
  const finished = page.waitForEvent("requestfinished", {
    predicate: (r) =>
      new URL(r.url()).pathname === "/api/workflow" &&
      r.postDataJSON().op === "propose",
  });
  hold.resolve();
  await finished;
  await page.unroute("**/api/workflow");
  await page.getByRole("tab", { name: "Config" }).click();
  await page.getByLabel("Graph name").fill("Unsaved changes");
  await expect(
    eve.getByRole("button", { name: "Apply", exact: true }),
  ).toHaveCount(0);
  await runs.selectOption(runId);
  await toggle.click();
  await expect(review).toContainText("save or undo");
  await expect(question).toHaveCount(0);
  await page.getByRole("button", { name: "Back to editing" }).click();
  await page.getByRole("button", { name: "Save r2", exact: true }).click();
  await expect(page.getByLabel("Save state")).toHaveText("Saved r2");
  await runs.selectOption(runId);
  await toggle.click();
  await expect(review).toContainText("different revision");
  await expect(question).toHaveCount(0);
  expect(requests.map((r) => r.op)).toEqual([
    "start",
    "propose",
    "propose",
    "propose",
    "save",
  ]);
  expect(JSON.parse(await call("replay_run", { run: runId }))).toMatchObject({
    status: "same",
  });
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
    "Untitled workflow",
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

test("a blank canvas becomes an editable connected agent graph with typed handoffs, a saved run and offline replay", async ({
  page,
  baseURL,
}) => {
  const call = await agent(baseURL);
  await open(page, "market-plan");
  const eve = page.getByRole("region", { name: "Eve", exact: true });
  const choose = async () => {
    await page.getByRole("button", { name: "New graph" }).click();
    await eve.getByRole("button", { name: "Agent graph", exact: true }).click();
    return page.getByLabel("Graph", { exact: true }).inputValue();
  };
  const id = await choose();
  await eve.getByRole("button", { name: "Load fictional brief" }).click();
  await eve.getByRole("textbox").press("Enter");
  await expect(eve).toContainText("Simulated agent graph from supplied pages");
  const cards = page.locator('.gs-card[data-agent="true"]');
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText("Process evidence r1");
  await expect(page.locator(".react-flow__edge-return")).toHaveCount(1);
  await expect(cards.first()).toContainText("read-page");
  await expect(cards.first()).toContainText("3 steps");
  expect(
    JSON.parse(await call("get_graph", { graph: id })).definition.nodes,
  ).toEqual([]);
  await eve.getByRole("button", { name: "Apply", exact: true }).click();
  const first = "Find the cited dispatch step.";
  const second = "Check the next step at the returns desk.";
  const editor = page
    .getByLabel("Step details")
    .getByRole("textbox", { name: "goal", exact: true });
  async function edit(title: string, goal: string) {
    await page.locator(".gs-card h3").filter({ hasText: title }).click();
    await editor.fill(goal);
    await expect(cards.filter({ hasText: title })).toContainText(goal);
  }
  await edit("Dispatch reader", first);
  await edit("Comparison reader", second);
  await expect(cards.first()).toContainText(first);
  await page.getByRole("button", { name: "Save r2", exact: true }).click();
  await expect(page.getByLabel("Save state")).toContainText("Saved r2");
  await open(page, id);
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText(first);
  await expect(cards.last()).toContainText(second);
  const saved = JSON.parse(await call("get_graph", { graph: id })).definition;
  expect(
    saved.nodes.map((n: { config: { goal: string } }) => n.config.goal),
  ).toEqual([first, second]);
  expect(saved.edges).toContainEqual(
    expect.objectContaining({
      from: { node: "reader-1", port: "observed" },
      to: { node: "compare", port: "source1" },
    }),
  );
  if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1")
    await page.screenshot({
      path: test.info().outputPath("synthetic-connected-agents.png"),
      animations: "disabled",
    });
  await run(page);
  await expect(
    page.getByRole("region", { name: "Data: finding" }),
  ).toContainText("Returned stock", { timeout: 10000 });
  const runId = new URL(page.url()).searchParams.get("run");
  expect(JSON.parse(await call("replay_run", { run: runId }))).toMatchObject({
    status: "same",
  });
  const beforeActivity = JSON.parse(await call("inspect_run", { run: runId }));
  expect(beforeActivity.effects).toMatchObject({
    modelCalls: 4,
    sourceReads: 2,
    done: 6,
  });
  const inspect = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === "/api/workflow" &&
      r.request().method() === "POST" &&
      r.request().postDataJSON().op === "inspectRun",
  );
  await page.getByRole("button", { name: "Inspect run history" }).click();
  const result = await (await inspect).json();
  expect(result.activity).toEqual(beforeActivity.activity);
  const activity = page.getByRole("region", { name: "Recorded activity" });
  await expect(activity).toContainText("Whole run · recorded attempts");
  await expect(activity).toContainText("4 model · 2 source");
  await activity.getByText(/^Activity by card/).click();
  const readers = activity.locator("details.gs-activity-row");
  await expect(readers).toHaveCount(2);
  for (const name of ["Dispatch reader", "Comparison reader"]) {
    const row = readers.filter({ hasText: name });
    await expect(row).toContainText("2 model · 1 source");
    await row.locator("summary").click();
    await expect(row).toContainText("0 unpriced");
    await expect(row).toContainText("Highest card attempt 1 · 0 call retries");
  }
  await expect(activity).not.toContainText("linen.example");
  const receiving = readers.filter({ hasText: "Comparison reader" });
  await expect(receiving).toContainText("reader-1.observed → source1");
  await expect(receiving).toContainText("1 emitted · 0 other exit");
  expect(beforeActivity.activity.cards).toContainEqual(
    expect.objectContaining({
      path: ["compare"],
      incoming: [
        {
          from: "reader-1",
          port: "observed",
          input: "source1",
          emitted: 1,
          otherExit: 0,
          sourceSkipped: 0,
          unresolved: 0,
        },
      ],
      omittedIncoming: 0,
    }),
  );
  if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1") {
    await activity.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: test.info().outputPath("agent-activity.png"),
      animations: "disabled",
    });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await activity.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true);
  await page.setViewportSize({ width: 1360, height: 864 });
  await receiving
    .getByRole("button", { name: "Open upstream card · reader-1" })
    .click();
  await expect(
    page.getByRole("region", { name: "Data: observed" }),
  ).toBeVisible();
  expect(JSON.parse(await call("inspect_run", { run: runId }))).toEqual(
    beforeActivity,
  );
  await open(page, id);
  const alternate = await choose();
  await eve
    .getByRole("textbox")
    .fill(
      "Compare two source records with a third page. https://company-00000011.example/ https://company-00000012.example/ https://company-00000021.example/",
    );
  await eve.getByRole("textbox").press("Enter");
  await expect(cards).toHaveCount(3);
  await eve.getByRole("button", { name: "Apply", exact: true }).click();
  await page.getByRole("button", { name: "Save r2", exact: true }).click();
  await expect(page.getByLabel("Save state")).toContainText("Saved r2");
  const parallel = JSON.parse(
    await call("get_graph", { graph: alternate }),
  ).definition;
  expect(
    parallel.edges.filter(
      (e: { to: { node: string } }) => e.to.node === "compare",
    ),
  ).toHaveLength(2);
  expect(
    parallel.nodes.filter(
      (n: { config: { inputs: unknown[] } }) => !n.config.inputs.length,
    ),
  ).toHaveLength(2);
  if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1")
    await page.screenshot({
      path: test.info().outputPath("synthetic-parallel-agents.png"),
      animations: "disabled",
    });
});
