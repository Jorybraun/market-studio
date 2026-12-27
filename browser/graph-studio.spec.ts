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

test("the server runs the saved revision and an edited industry changes the companies", async ({
  page,
}) => {
  await open(page, "market-plan");
  await run(page);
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
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const [{ text }] = result.content as { text: string }[];
    if (result.isError) throw Error(text);
    return text;
  };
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
  await call("record_reply", { draftId, agent: "Mailer", reply: "Call me" });
  await expect(page.getByText("replied: 1")).toBeVisible();
});

test("the server refuses an invalid graph", async ({ page }) => {
  await open(page, "outbound");
  const opened = await post(page, { op: "open" });
  const saved = opened.body.graphs.find(
    (g: { definition: { id: string } }) => g.definition.id === "outbound",
  );
  const result = await post(page, {
    op: "save",
    baseRevision: saved.revision,
    baseLayoutRevision: saved.layoutRevision,
    definition: { ...saved.definition, edges: [] },
    layout: saved.layout,
  });
  expect(result.status).toBe(422);
});
