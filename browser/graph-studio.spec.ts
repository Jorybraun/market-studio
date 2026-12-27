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
  await page.getByRole("button", { name: "Approved", exact: true }).click();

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

test("a full campaign sends only after approval and stops on a reply", async ({
  page,
}) => {
  await open(page, "campaign");
  await run(page);
  await page.getByRole("button", { name: "Link exact numbers" }).click();
  await expect(page.getByLabel("Companies to review")).toBeVisible();
  await page.getByRole("button", { name: "Approved", exact: true }).click();
  await expect(page.getByLabel("Message to approve")).toContainText(
    "Question for Alder Search",
  );
  await page.getByRole("button", { name: "Approved", exact: true }).click();
  await page.getByLabel("Note").fill("Call me");
  await page.getByRole("button", { name: "Replied", exact: true }).click();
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
