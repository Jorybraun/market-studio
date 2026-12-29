import { test, expect } from "@playwright/test";

test("the research entry opens Studio without proposing, saving or running work", async ({
  page,
}) => {
  const operations: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/workflow"
    )
      operations.push(request.postDataJSON().op);
  });
  await page.goto("/research");
  await expect(page).toHaveURL(/\/graph-studio(?:\?|$)/);
  await expect(page.getByRole("button", { name: "New graph" })).toBeEnabled();
  await expect(page.getByLabel("Save state")).toHaveText("Unsaved draft");
  expect(operations).toContain("open");
  expect(operations).not.toContain("propose");
  expect(operations).not.toContain("save");
  expect(operations).not.toContain("start");
});

test("a broken saved review link stays on the review page and offers a return to results", async ({
  page,
}) => {
  await page.goto("/research/saved?run=0");
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Check the selected run and site",
  );
  await expect(
    page.getByRole("link", { name: "Search results" }),
  ).toHaveAttribute("href", "/ingest?run=0");
  await expect(
    page.getByRole("button", { name: "Check workflow step" }),
  ).toHaveCount(0);
});
