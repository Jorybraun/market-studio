import { test, expect } from "@playwright/test";
import { header } from "../lib/source";

test("preview explains review rows, stages a fixed-input rule and replays without writes", async ({
  page,
}, info) => {
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const ops: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api") && r.method() === "POST")
      ops.push(r.postDataJSON().op);
  });
  // The initial index can restore a saved workflow. A choice made before
  // that request settles would be lost when the workspace initializes.
  const saved = page.getByLabel("Saved workflows");
  const release = Promise.withResolvers<void>();
  const loading = page.waitForRequest(
    (r) =>
      r.url().endsWith("/api") &&
      r.method() === "POST" &&
      r.postDataJSON().op === "index",
  );
  await page.route(
    "**/api",
    async (route) => {
      await release.promise;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    await page.goto("/discovery");
    await loading;
    await expect(saved).toBeDisabled();
  } finally {
    release.resolve();
  }
  await expect(saved).toBeEnabled();
  await saved.selectOption({ label: "New workflow" });
  await expect(button("Add card")).toBeVisible();
  await button("Add card").click();
  await page.getByRole("button", { name: /Discover companies/ }).click();
  await page.getByLabel("Workflow name").fill("Fixed industry study");
  await page.getByLabel("Output list").fill("Fixed industry results");
  await expect(button("Preview fictional example")).toHaveCount(0);
  await expect(button("Save")).toBeDisabled();
  await expect(button("Preview")).toBeDisabled();
  const row = (id: number, code: string) =>
    `Row ${id},GB,${id ? 70000000 + id : ""},${code},active,row:${id},2025-01-01T00:00:00Z`;
  await page.getByLabel("Upload CSV").setInputFiles({
    name: "records.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      [
        header,
        ...[1, 2, 3].map((id) => row(id, "64191")),
        ...[4, 5, 6].map((id) => row(id, "05101")),
        row(1, "64191"),
        row(7, "62012"),
        row(0, "64191"),
        row(8, "unknown"),
      ].join("\n"),
    ),
  });
  await expect(button("Run")).toBeDisabled();
  await expect(button("Preview")).toBeDisabled();
  await page.getByLabel("Industries · SIC").selectOption("64191");
  await page.getByLabel("Industries · SIC").selectOption("05101");
  await button("Preview").click();
  for (const name of [
    "All · 10",
    "Matches · 6",
    "Review · 2",
    "Outside · 1",
    "Duplicates · 1",
  ])
    await expect(button(name)).toBeVisible();
  await button("Review · 2").click();
  await expect(page.getByRole("article")).toHaveCount(2);
  await expect(
    page.getByRole("article").filter({ hasText: "Row 0" }),
  ).toContainText("missing registration number");
  await page.screenshot({ path: info.outputPath("preview.png") });
  await expect(button("Test a change")).toHaveCount(0);
  await button("Close sample").click();
  expect(ops.filter((op) => op !== "events")).toEqual(["index", "preview"]);
  await button("Run").click();
  await expect(page.getByText(/Run \d+ · complete/)).toBeVisible();
  ops.length = 0;
  const run = await page.getByLabel("Run history").inputValue();
  await button("Replay").click();
  await button("Pause replay").click();
  await button("Next").click();
  await expect(page.getByText(/Step 2 of/)).toBeVisible();
  await expect(
    page.locator(".receipt-count").filter({ hasText: "Match identities" }),
  ).toContainText("10 rows");
  await button("Previous").click();
  await expect(page.getByText(/Step 1 of/)).toBeVisible();
  await button("Exit replay").click();
  await button("Test a change").click();
  await page.getByLabel("Keep only one industry").selectOption("05101");
  await expect(page.getByText("6 → 3 matches")).toBeVisible();
  await expect(button("Left view · 3")).toBeVisible();
  await expect(page.getByRole("dialog").getByRole("article")).toHaveCount(3);
  await page.screenshot({ path: info.outputPath("delta.png") });
  await button("Cancel").click();
  await button("Test a change").click();
  await page.getByLabel("Keep only one industry").selectOption("05101");
  await button("Use rule in draft").click();
  expect(
    ops.filter((op) => !["index", "events", "records"].includes(op)),
  ).toEqual([]);
  await expect(page.getByLabel("Or reuse a frozen CSV")).toHaveValue(run);
  await button("Run").click();
  await expect(
    page.getByText("Run " + (Number(run) + 1) + " · complete"),
  ).toBeVisible();
  await button("View results").click();
  await expect(page.locator("tbody tr")).toHaveCount(3);
  await button("Saved list").click();
  await expect(page.locator("tbody tr")).toHaveCount(6);
  await button("Close").click();
  await page.getByLabel("Run history").selectOption(run);
  await button("Test a change").click();
  await expect(button("Use rule in draft")).toBeDisabled();
  const copy = page.getByLabel("New workflow name");
  await copy.fill("Fixed industry study");
  await expect(button("Use rule in draft")).toBeDisabled();
  await copy.fill("Banking comparison");
  await button("Use rule in draft").click();
  await expect(page.getByLabel("Or reuse a frozen CSV")).toHaveValue(run);
  await button("Run").click();
  await expect(
    page.getByText("Run " + (Number(run) + 2) + " · complete"),
  ).toBeVisible();
  await expect(
    page.getByLabel("Saved workflows").locator("option:checked"),
  ).toContainText("Banking comparison · v1");
});
