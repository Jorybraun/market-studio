import { test, expect } from "@playwright/test";

test("a rewired exit changes the server result without changing an old run", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("link", { name: "Demo · fictional data" }),
  ).toHaveAttribute("href", "/research");
  const name = page.getByLabel("Workflow name");
  await expect(name).toBeEnabled();
  const title = "Fictional employer routing " + Date.now();
  await name.fill(title);
  const save = page.getByRole("button", { name: "Save & run" });
  await save.click();
  const inspector = page.getByRole("complementary");
  await expect(inspector).toContainText("1 listed · 1 stopped");
  await inspector.getByRole("button", { name: "Reject" }).click();
  await expect(inspector).toContainText("1 listed · 2 stopped");
  const history = page.getByLabel("Workflow history");
  const first = await history.inputValue();
  await page.getByRole("button", { name: "Back to editor" }).click();
  const filter = page.locator('[data-id="role"]');
  await filter.locator("strong").click();
  const dot = filter.locator('[data-handleid="no"]');
  const target = page.locator('[data-id="keep"] .target');
  await dot.dragTo(target);
  await expect(page.getByLabel("no destination", { exact: true })).toHaveValue(
    "keep",
  );
  await save.click();
  await expect(inspector).toContainText("2 listed · 0 stopped");
  await page.reload();
  await expect(history).toBeEnabled();
  await history.selectOption(first);
  await expect(inspector).toContainText("1 listed · 2 stopped");
});
test("create and connect a card, then use Eve to propose a review gate", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Workflow history").selectOption("new");
  await page
    .getByLabel("Workflow name")
    .fill("Fictional empty graph " + Date.now());
  await page.getByRole("button", { name: "Add card" }).click();
  await page.getByRole("button", { name: "Result list" }).click();
  await page.getByLabel("Selected card").selectOption("input");
  await expect(page.getByLabel("next destination")).not.toHaveValue("");
  await page.getByText("Edit with Eve").click();
  await page.getByLabel("Insert", { exact: true }).selectOption("review");
  await page
    .getByLabel("Question", { exact: true })
    .fill("Investigate further?");
  await page.getByText("Propose change").click();
  await page.getByText("Apply to draft").click();
  await page.getByRole("button", { name: "Save & run" }).click();
  await expect(
    page.getByText("Investigate further?", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Accept", exact: true }),
  ).toHaveCount(3);
});
