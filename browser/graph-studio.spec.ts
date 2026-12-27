import { expect, test, type Locator, type Page } from "@playwright/test";

const card = (page: Page, name: string) =>
  page.getByRole("article", { name: new RegExp("^" + name) });
const details = (page: Page) => page.getByLabel("Step details");
const state = (page: Page) => page.getByLabel("Save state");
const graph = (page: Page) => page.getByLabel("Graph", { exact: true });
const settle = (page: Page) =>
  expect(page.getByRole("button", { name: "Run", exact: true })).toBeEnabled();

async function open(page: Page, name?: string) {
  await page.goto("/graph-studio");
  await expect(card(page, "Define market")).toBeVisible();
  if (name) await graph(page).selectOption({ label: name });
  await settle(page);
}
async function select(page: Page, name: string) {
  await card(page, name).getByRole("heading").click();
  await expect(details(page).getByRole("heading", { level: 2 })).toHaveText(
    name,
  );
}
async function enter(page: Page, name: string) {
  await card(page, name).getByRole("button", { name: "Open graph" }).click();
}
async function drag(page: Page, from: Locator, to: Locator) {
  const a = await from.boundingBox();
  const b = await to.boundingBox();
  if (!a || !b) throw new Error("Nothing to drag");
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  await page.mouse.up();
}
const port = (
  page: Page,
  title: string,
  side: "input" | "output",
  name: string,
) => page.getByLabel(`${title} ${side} ${name}`, { exact: true });
async function start(page: Page) {
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await page.getByRole("button", { name: "Start run" }).click();
}

test("moving a card saves layout without a new program revision", async ({
  page,
}) => {
  await open(page);
  const box = await card(page, "Define market").boundingBox();
  if (!box) throw new Error("Card missing");
  await page.mouse.move(box.x + 60, box.y + 28);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y - 60, { steps: 8 });
  await page.mouse.up();
  await expect(state(page)).toHaveText("Layout only: 1 moved");
  await page.getByRole("button", { name: "Save layout" }).click();
  await expect(state(page)).toHaveText("Saved r1");

  await select(page, "Keep companies that fit");
  await details(page).getByLabel("Value").fill("150");
  await expect(state(page)).toContainText("Program changed: 1 step edited");
  await expect(
    page.getByRole("button", { name: "Run", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Save r2" }).click();
  await expect(state(page)).toHaveText("Saved r2");
  await page.reload();
  await expect(state(page)).toHaveText("Saved r2");
});

test("typed ports connect, refuse a mismatch and refuse a backwards edge", async ({
  page,
}) => {
  await open(page, "Discover companies");
  await page.getByRole("button", { name: "Add step" }).click();
  await page.getByLabel("Search steps").fill("matching");
  await page.getByRole("button", { name: /Keep matching companies/ }).click();
  const added = "Keep matching companies";
  await expect(card(page, added)).toContainText("Needs setup");
  await page.getByRole("button", { name: "Fit View" }).click();

  await drag(
    page,
    port(page, "Graph inputs", "output", "market"),
    port(page, added, "input", "companies"),
  );
  await expect(page.locator(".gs-notice")).toContainText(
    "takes company-list, but market gives market",
  );
  await drag(
    page,
    port(page, "Merge results", "output", "companies"),
    port(page, added, "input", "companies"),
  );
  await expect(card(page, added)).not.toContainText("Needs setup");
  await expect(state(page)).toContainText("1 connection added");

  await drag(
    page,
    port(page, "Resolve identity", "output", "companies"),
    port(page, "Merge results", "input", "first"),
  );
  await expect(page.locator(".gs-notice")).toContainText(
    "Add a loop to repeat them",
  );

  await select(page, added);
  await page.keyboard.press("Delete");
  await expect(card(page, added)).toHaveCount(0);
  await expect(state(page)).toHaveText("Saved r1");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(card(page, added)).toBeVisible();
});

test("operator-written routes become real ports", async ({ page }) => {
  await open(page, "Deepen evidence");
  await select(page, "Enough evidence?");
  await details(page)
    .getByRole("group", { name: "Routes" })
    .getByRole("button", { name: "Add", exact: true })
    .click();
  await details(page)
    .getByLabel("Route", { exact: true })
    .nth(1)
    .fill("needsPerson");
  await expect(
    port(page, "Enough evidence?", "output", "needsPerson"),
  ).toBeVisible();
  await details(page).getByLabel("Otherwise").fill("again");
  await expect(details(page)).toContainText("missing is no longer a port");
  await expect(
    page.getByRole("button", { name: "Run", exact: true }),
  ).toBeDisabled();
});

test("a new graph gains a subflow and a bounded loop, then pins their revisions", async ({
  page,
}) => {
  await open(page);
  await page.getByRole("button", { name: "New graph" }).click();
  await expect(graph(page).locator("option:checked")).toHaveText("New graph");
  await details(page).getByLabel("Graph name").fill("Logistics plan");
  for (const kind of ["Subflow", "Loop"]) {
    await page.getByRole("button", { name: "Add step" }).click();
    await page.getByRole("button", { name: kind, exact: true }).click();
  }
  await select(page, "New loop");
  await details(page).getByLabel("Most passes").fill("5");
  await expect(card(page, "New loop")).toContainText("Up to 5 passes");
  await expect(port(page, "New loop", "output", "exhausted")).toBeVisible();

  await enter(page, "New subflow");
  await expect(page.getByLabel("Graph path")).toContainText("New subflow");
  await page.getByRole("button", { name: "Add step" }).click();
  await page.getByRole("button", { name: /Match registered identity/ }).click();
  await details(page)
    .getByLabel("Connect companies")
    .selectOption({ label: "Graph inputs, value" });
  await page.getByRole("button", { name: "Save r2" }).click();
  await page.getByRole("button", { name: "Use r2" }).click();
  await page
    .getByLabel("Graph path")
    .getByRole("button", { name: "New graph" })
    .click();
  await expect(card(page, "New subflow")).toContainText("New subflow r2");
  await expect(state(page)).toContainText("2 steps added");
});

test("a run executes the edited graph and traces nested items and passes", async ({
  page,
}) => {
  await open(page);
  await select(page, "Keep companies that fit");
  await details(page).getByLabel("Value").fill("150");
  await page.getByRole("button", { name: "Save r2" }).click();
  await settle(page);
  await start(page);
  await expect(card(page, "Prepare research packet, Planned")).toBeVisible();
  await expect(page.locator('.gs-card[data-status="running"]')).not.toHaveCount(
    0,
  );
  await expect(card(page, "Review cohort, Held")).toBeVisible({
    timeout: 15000,
  });
  // The edited rule, not a fixed script, decides which companies remain.
  await expect(card(page, "Keep companies that fit")).toContainText(
    "2 kept. Left out: Alder Works",
  );

  await enter(page, "Research every company");
  await card(page, "For each company").getByRole("heading").click();
  const items = details(page).locator(".gs-items");
  await expect(items).toContainText("harrowby engineering");
  await expect(items).toContainText("Failed");
  await items.getByRole("button", { name: /corvane/ }).click();
  await expect(card(page, "Read until covered, Complete")).toContainText(
    "Finished on pass 2 of 3",
  );
  await enter(page, "Read until covered");
  await page.getByLabel("Shown part of Read until covered").selectOption({
    label: "Pass 1",
  });
  await expect(card(page, "Enough evidence")).toContainText("No rule matched");

  await page
    .getByLabel("Graph path")
    .getByRole("button", { name: "Industrial services plan" })
    .click();
  await details(page).getByLabel("Note").fill("Good fit");
  await details(page).getByRole("button", { name: "approve" }).click();
  await expect(card(page, "Prepare research packet, Complete")).toBeVisible();
  await expect(page.locator(".gs-crumbs")).toContainText("Complete");
  await page.getByRole("tab", { name: "Config" }).click();
  await expect(details(page)).toContainText("This is the version the run used");
  await page.getByRole("button", { name: "Back to editing" }).click();
  await expect(state(page)).toHaveText("Saved r2");
});

test("a failure and missing access stay separate and a retry recovers", async ({
  page,
}) => {
  await open(page, "Weekly source check");
  await start(page);
  await expect(card(page, "Remove customers, Blocked")).toBeVisible();
  await expect(card(page, "Read trade news, Failed")).toBeVisible();
  await expect(card(page, "Merge results, Planned")).toBeVisible();
  await details(page).getByRole("button", { name: "retry" }).click();
  await expect(card(page, "Read trade news, Complete")).toBeVisible();
  await page.getByRole("button", { name: "Stop run" }).click();
  await expect(card(page, "Remove customers, Stopped")).toBeVisible();
});

test("Eve's plan stays a proposal until Apply, then runs only after Save", async ({
  page,
}) => {
  await open(page);
  await page.getByRole("button", { name: "New graph" }).click();
  await expect(graph(page).locator("option:checked")).toHaveText("New graph");
  const eve = page.getByLabel("Eve", { exact: true });
  await eve
    .getByLabel("Ask Eve to change this graph")
    .fill("Find logistics companies in Ireland with at least 100 employees");
  await eve.getByRole("button", { name: "Ask Eve" }).click();
  await expect(eve).toContainText("Industry: logistics");
  await expect(card(page, "Define market")).toContainText("New");
  await expect(state(page)).toHaveText("Saved r1");
  await eve.getByRole("button", { name: "Dismiss" }).click();
  await expect(card(page, "Define market")).toHaveCount(0);

  await eve.getByRole("button", { name: "Ask Eve" }).click();
  await eve.getByRole("button", { name: "Apply" }).click();
  await expect(state(page)).toContainText("6 steps added");
  await expect(card(page, "Define market")).toContainText("Ireland");
  await page.getByRole("button", { name: "Save r2" }).click();
  await settle(page);
  await start(page);
  await expect(card(page, "Review cohort, Held")).toBeVisible({
    timeout: 15000,
  });
  await expect(details(page).getByLabel("Trace events")).toContainText(
    "Ivenholt Freight",
  );
});

test("the server refuses stale saves, repeated starts and repeated decisions", async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const workspace = localStorage.getItem("graph-studio-workspace");
    const call = async (body: object) => {
      const r = await fetch("/graph-studio/fixture", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...body, workspace }),
      });
      return { status: r.status, body: await r.json() };
    };
    const { body: opened } = await call({ op: "open" });
    const { definition, layout } = opened.graphs.find(
      (g: { definition: { id: string } }) => g.definition.id === "source-check",
    );
    const stale = await call({
      op: "save",
      definition,
      layout,
      baseRevision: 0,
      baseLayoutRevision: 1,
    });
    const begin = {
      op: "start",
      requestId: crypto.randomUUID(),
      graph: "source-check",
      revision: 1,
      event: "Check",
      grants: ["public-web"],
    };
    const [one, two] = [await call(begin), await call(begin)];
    await new Promise((r) => setTimeout(r, 1200));
    const { body: run } = await call({ op: "snapshot", run: one.body.id });
    const [hold] = run.holds;
    const decide = {
      op: "decide",
      run: run.id,
      path: hold.path,
      attempt: hold.attempt,
      choice: "retry",
      note: "",
    };
    return {
      stale: stale.status,
      same: one.body.id === two.body.id,
      first: (await call(decide)).status,
      again: (await call(decide)).status,
    };
  });
  expect(result).toEqual({ stale: 409, same: true, first: 200, again: 409 });
});
