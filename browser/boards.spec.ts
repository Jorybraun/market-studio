import { test, expect } from "@playwright/test";

test("employer evidence opens inside the source map without polling or discarding an unsent source plan", async ({
  page,
}) => {
  const calls: string[] = [];
  page.on("request", (req) => {
    if (
      req.method() === "POST" &&
      (req.url().endsWith("/research/saved/packet") ||
        req.url().endsWith("/api/ingest"))
    )
      calls.push(req.postDataJSON().op);
  });
  await page.goto("/ingest?new&manual");
  await page.getByRole("button", { name: "Web search", exact: true }).click();
  const draft = page.getByLabel("Market question");
  await draft.fill("Keep my unsent notes");
  await page.getByRole("button", { name: "Source map", exact: true }).click();
  const review = page.getByRole("complementary", { name: "Plan review" });
  await expect(review).toContainText("Keep my unsent notes");
  await page.getByRole("button", { name: "Employers", exact: true }).click();
  await expect(page.locator(".study-canvas")).toBeVisible();
  await expect(page.locator(".study-canvas")).toContainText(
    "Keep my unsent notes",
  );
  const panel = page.getByRole("complementary", { name: "Employer evidence" });
  await expect(
    panel.getByText("Saved watchlist · separate from plan results"),
  ).toBeVisible();
  await panel.getByText("Sources", { exact: true }).click();
  await expect(
    panel.getByRole("button", { name: "Refresh watchlist" }),
  ).toBeEnabled();
  page.once("dialog", (d) => d.dismiss());
  await panel.getByRole("button", { name: "Refresh watchlist" }).click();
  await panel.getByRole("button", { name: "Close employers" }).click();
  await expect(panel).not.toBeVisible();
  await expect(review).toContainText("Keep my unsent notes");
  await page.getByRole("button", { name: "Plan options" }).click();
  await page.getByRole("button", { name: "Edit as form" }).click();
  await expect(draft).toHaveValue("Keep my unsent notes");
  await expect(page).toHaveURL(/\/ingest\?new&manual$/);
  expect(calls).toContain("boardIndex");
  expect(calls).not.toContain("boardPoll");
  expect(calls).not.toContain("save");
});
