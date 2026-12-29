import { test, expect } from "@playwright/test";
import { header } from "../lib/source";
const csv = [
  header,
  "Fictional Slate,GB,SC123456,05101,active,row:1,2025-01-01T00:00:00Z",
  "Fictional River,GB,00002002,64191,active,row:2,2025-01-01T01:00:00+02:00",
  "Fictional Hold,GB,,invalid,active,row:3,2025-01-02T00:00:00Z",
].join("\n");
test("market to saved evidence, nested rule, replay and frozen input comparison", async ({
  page,
}, info) => {
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  const shot = (name: string) =>
    page.screenshot({ path: info.outputPath(name + ".png") });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/discovery");
  await btn("Add card").press("Enter");
  await page.getByRole("button", { name: /Discover companies/ }).press("Enter");
  await page.getByLabel("Workflow name").fill("Banking and mining");
  await page.getByLabel("Industries · SIC").selectOption("64191");
  await page.getByLabel("Industries · SIC").selectOption("05101");
  await page.getByLabel("Company source").selectOption("registry");
  await expect(btn("Run")).toBeDisabled();
  await page.getByLabel("Company source").selectOption("csv");
  const file = (str: string) =>
    page.getByLabel("Upload CSV").setInputFiles({
      name: "sample.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(str),
    });
  await file(csv.replace("industry_code", "bad_column"));
  await btn("Preview").click();
  await expect(page.locator("main [role=alert]")).toContainText("header");
  await shot("blocked");
  await file(csv);
  await btn("Preview").click();
  await expect(page.getByText("Sample only · no writes")).toBeVisible();
  await expect(btn("View results")).toBeDisabled();
  await btn("Close sample").click();
  await btn("Save").click();
  await expect(btn("Save")).toBeDisabled();
  await shot("market");
  await btn("Step").click();
  await expect(page.getByText("Run 1 · complete")).toBeVisible();
  await shot("trace");
  await btn("View results").click();
  await page.getByLabel("Sort by").selectOption("observed_at");
  await expect(page.locator("tbody tr").first()).toContainText(
    "Fictional River",
  );
  await expect(page.locator('option[value="invalid"]')).toHaveCount(0);
  const sector = page.getByLabel("Sector filter");
  const options = sector.locator("option");
  const order = await options.allTextContents();
  await sector.selectOption({ index: 2 });
  await expect(options).toHaveText(order);
  await sector.selectOption("");
  await btn("Companies by sector").click();
  await expect(page.locator(".bar")).toHaveCount(2);
  await shot("list");
  await page.locator(".bar").filter({ hasText: "Banks" }).click();
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await btn("Fictional River").click();
  await btn("Why this row?").click();
  await expect(page.locator(".bar")).toContainText("64191");
  await btn("Rows").click();
  await btn("Which need review?").click();
  await page.locator(".bar").click();
  await btn("Fictional Hold").click();
  await expect(page.getByText(/missing registration number/)).toBeVisible();
  await page.getByLabel(/Review note/).fill("Missing number");
  await btn("Record hold").click();
  await expect(page.getByText(/Held.*Missing number/)).toBeVisible();
  await btn("Rows").click();
  await expect(page.locator("tbody tr")).toHaveCount(0);
  await btn("Close").click();
  await btn("Replay").click();
  await btn("Exit replay").click();
  await page.reload();
  await expect(page.getByLabel("Workflow name")).toHaveValue(
    "Banking and mining",
  );
  await file(csv);
  await expect(page.getByLabel("Upload CSV")).toHaveValue("");
  await page.getByLabel("Or reuse a frozen CSV").selectOption("1");
  await file(csv);
  await expect(page.getByLabel("Or reuse a frozen CSV")).toHaveValue("0");
  await page.getByLabel("Or reuse a frozen CSV").selectOption("1");
  await page
    .getByRole("button", { name: "Open workflow", exact: true })
    .first()
    .press("Enter");
  await page.getByRole("button", { name: /Insert segment/ }).click();
  await page.getByLabel("Operator", { exact: true }).selectOption("contains");
  await page.getByPlaceholder("Compare text").fill("Slate");
  await btn("Preview").click();
  await expect(page.getByText(/Outside segment/)).toBeVisible();
  await btn("Close sample").click();
  await shot("child");
  await btn("Run").click();
  await expect(page.getByText("Run 2 · complete")).toBeVisible();
  await btn("View results").click();
  await btn("Compare").click();
  await expect(btn("Left view · 1")).toBeVisible();
  await page.getByLabel("Sector filter").selectOption("64191");
  await expect(btn("Fictional River")).toBeVisible();
  await btn("Accounts").click();
  await expect(page.getByLabel("Sector filter")).toHaveValue("64191");
  await page.getByLabel("Sector filter").selectOption("");
  await btn("Compare").click();
  await shot("compare");
  await btn("Saved list").click();
  await expect(page.locator("tbody tr")).toHaveCount(2);
  await btn("Close").click();
  await page.getByLabel("Run history").selectOption("1");
  await expect(page.getByText("Run 1 · complete")).toBeVisible();
  await btn("Toggle theme").press("Enter");
  await page.setViewportSize({ width: 390, height: 844 });
  await btn("Config").press("Enter");
  await expect(page.getByLabel("Workflow name")).toHaveValue(
    "Banking and mining",
  );
  await shot("phone");
  await expect(page.locator(".ordered button")).toBeInViewport();
  await btn("View results").press("Enter");
  await expect(page.locator("tbody tr")).toHaveCount(2);
  await btn("Close").press("Enter");
  expect(errors).toEqual([]);
});
test("a hold keeps the current source page and clamps an emptied review page", async ({
  page,
}) => {
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  await page.goto("/discovery");
  await expect(page.getByText("Opening workspace…")).toHaveCount(0);
  if (!(await btn("Add card").count()))
    await page.getByLabel("Saved workflows").selectOption("0");
  await btn("Add card").click();
  await page.getByRole("button", { name: /Discover companies/ }).click();
  await page.getByLabel("Workflow name").fill("Hold queue");
  await page.getByLabel("Industries · SIC").selectOption("64191");
  const rows = Array.from(
    { length: 52 },
    (_, i) =>
      `Test firm ${100 + i},GB,,64191,active,test:${i},2025-01-01T00:00:00Z`,
  );
  await page.getByLabel("Upload CSV").setInputFiles({
    name: "holds.csv",
    mimeType: "text/csv",
    buffer: Buffer.from([header, ...rows].join("\n")),
  });
  await btn("Run").click();
  await expect(page.getByText(/Run \d+ · complete/)).toBeVisible();
  await btn("View results").click();
  await btn("Source rows").click();
  const hold = async () => {
    await btn("Next").click();
    await page.locator("tbody button").first().click();
    await page.getByLabel(/Review note/).fill("No company number");
    await btn("Record hold").click();
    await expect(page.getByText(/Held.*No company number/)).toBeVisible();
    await btn("Rows").click();
  };
  await hold();
  await expect(page.locator("tbody tr")).toHaveCount(2);
  await btn("Which need review?").click();
  await page.locator(".bar").click();
  await hold();
  await expect(page.locator("tbody tr")).toHaveCount(50);
  await expect(btn("Previous")).toBeDisabled();
});

test("bulk import, checkpoint, stop and reprocess", async ({ page }, info) => {
  await page.goto("/discovery");
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  await expect(page.getByText("Opening workspace…")).toHaveCount(0);
  if (!(await btn("Add card").count()))
    await page.getByLabel("Saved workflows").selectOption("0");
  await btn("Add card").click();
  await page.getByRole("button", { name: /Discover companies/ }).click();
  await page.getByLabel("Workflow name").fill("Load test");
  await page.getByLabel("Industries · SIC").selectOption("64191");
  await page.getByLabel("Output list").fill("Scale");
  const data = [
    header,
    ...Array.from({ length: 10000 }, (_, i) =>
      [
        "Fictional " + i,
        "GB",
        String(i + 50000000),
        "64191",
        "active",
        "test:" + i,
        "2025-01-01T00:00:00Z",
      ].join(","),
    ),
  ].join("\n");
  await page.getByLabel("Upload CSV").setInputFiles({
    name: "load.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(data),
  });
  await btn("Step").click();
  await expect(page.getByText(/Run \d+ · paused/)).toBeVisible();
  await expect(page.getByText(/100 rows · 100 accounts/)).toBeVisible();
  await btn("Resume").click();
  await btn("Pause").click();
  await expect(btn("Resume")).toBeEnabled();
  await btn("Stop").click();
  await expect(page.getByText(/Run \d+ · stopped/)).toBeVisible();
  const start = performance.now();
  await btn("Run").click();
  await expect(page.getByText(/Run \d+ · complete/)).toBeVisible({
    timeout: 30000,
  });
  const processed = performance.now();
  await btn("View results").click();
  await expect(page.locator("tbody tr")).toHaveCount(50);
  await expect(page.getByText("10000 results")).toBeVisible();
  console.log(
    "10k run to complete ms",
    Math.round(processed - start),
    "open to first 50 ms",
    Math.round(performance.now() - processed),
  );
  await page.screenshot({ path: info.outputPath("scale.png") });
});
for (const width of [1360, 390])
  for (const theme of ["light", "dark"]) {
    test(`keyboard: preview, run, evidence and replay · ${theme} ${width}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      const chooser = page.waitForEvent("filechooser");
      await page.goto("/discovery");
      const tab = async (selector: import("@playwright/test").Locator) => {
        await expect(selector).toBeEnabled();
        for (let i = 0; i < 90; i++) {
          if (await selector.evaluate((el) => el === document.activeElement))
            return;
          await page.keyboard.press("Tab");
        }
        throw Error("Not reachable by keyboard: " + selector);
      };
      const press = async (name: string) => {
        await tab(page.getByRole("button", { name, exact: true }));
        await page.keyboard.press("Enter");
      };
      await expect(page.getByLabel("Saved workflows")).toBeEnabled();
      if (theme === "dark") await press("Toggle theme");
      await expect(page.locator("main")).toHaveAttribute("data-theme", theme);
      const saved = page.getByLabel("Saved workflows");
      await tab(saved);
      // macOS Chrome keeps the current option on Home. Use the native
      // select's keyboard search to reach "New workflow" across platforms.
      await page.keyboard.press("n");
      await expect(saved).toHaveValue("0");
      await press("Add card");
      await tab(page.getByRole("button", { name: /Discover companies/ }));
      await page.keyboard.press("Enter");
      await tab(page.getByLabel("Workflow name"));
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type("Keyboard " + width + " " + theme);
      await tab(page.getByLabel("Upload CSV"));
      await page.keyboard.press("Space");
      await (
        await chooser
      ).setFiles({
        name: "sample.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(csv.replace("05101", "01110")),
      });
      await tab(page.getByLabel("Industries · SIC"));
      // Type the first digit to select the first SIC on macOS and Linux.
      await page.keyboard.press("0");
      await expect(page.locator("button.industry")).toContainText("01110");
      await press("Preview");
      await press("Close sample");
      await press("Run");
      await expect(page.getByText(/Run \d+ · complete/)).toBeVisible();
      await press("View results");
      await press("Fictional Slate");
      await press("Why this row?");
      await expect(page.locator(".bar")).toContainText("01110");
      await press("Close");
      await press("Replay");
      await press("Exit replay");
    });
  }
