import { readFileSync } from "node:fs";
import { test, expect } from "@playwright/test";
import { BusinessContext } from "../lib/business/context";
import { Store } from "../lib/store";
import { sqliteQueryable } from "../lib/db/sqlite";

test("open local Studio has no inherited business brief", async ({ page }) => {
  const status = page.waitForResponse((r) => r.url().endsWith("/api/business"));
  await page.goto("/graph-studio");
  expect(await (await status).json()).toEqual({ available: false });
  await expect(
    page.getByRole("button", { name: "Business brief" }),
  ).toHaveCount(0);
});

test("a simulated business reviews, corrects and revokes references without adding them to workflow requests", async ({
  page,
}) => {
  // The local browser is deliberately anonymous. Simulate an authenticated
  // business at the HTTP boundary, using the real store against scratch SQLite.
  const store = new Store(":memory:");
  try {
    store.db.exec(
      readFileSync("migrations/002_business_context.sql", "utf8").split(
        "alter table",
      )[0],
    );
    const service = new BusinessContext(sqliteQueryable(store), "synthetic");
    const workflowRequests: string[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/api/workflow"))
        workflowRequests.push(request.postData() ?? "");
    });
    let unavailable = false;
    await page.route("**/api/business", async (route) => {
      const body = route.request().postDataJSON();
      if (unavailable && body.op === "review") {
        await route.fulfill({
          status: 503,
          json: { error: "Simulated failure before writing." },
        });
        return;
      }
      await route.fulfill({
        json:
          body.op === "status"
            ? { available: true }
            : await service.handle(body),
      });
    });
    await page.goto("/graph-studio");
    const open = page.getByRole("button", { name: "Business brief" });
    const dialog = page.getByRole("dialog", { name: "Business brief" });
    await open.click();
    await dialog.getByLabel("Business name").fill("Fictional Kilns");
    await dialog.getByLabel("What we sell").fill("Shift logs for kilns");
    await dialog.getByLabel("Research goals").fill("Check firing delays.");
    const save = dialog.getByRole("button", { name: "Save reviewed brief" });
    await save.click();
    await dialog.getByLabel("Reference title").fill("Packing line");
    await dialog.getByLabel("Reviewed summary").fill("SYNTHETIC_REFERENCE");
    await dialog
      .getByRole("button", { name: "Add reviewed reference" })
      .click();
    await expect(dialog.getByText("SYNTHETIC_REFERENCE")).toBeVisible();
    await dialog.getByLabel("Research goals").fill("SYNTHETIC_CORRECTION");
    await save.click();
    await expect(dialog).toContainText("Revision 3");
    await page.reload();
    await open.click();
    await expect(dialog.getByLabel("Research goals")).toHaveValue(
      "SYNTHETIC_CORRECTION",
    );
    unavailable = true;
    await dialog.getByLabel("Research goals").fill("SYNTHETIC_UNSAVED");
    await save.click();
    await expect(dialog.getByRole("alert")).toContainText("Simulated failure");
    await dialog.getByRole("button", { name: "Reload brief" }).click();
    await expect(dialog.getByLabel("Research goals")).toHaveValue(
      "SYNTHETIC_CORRECTION",
    );
    await expect(save).toBeDisabled();
    await expect(dialog).toContainText("Revision 3");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(dialog).toBeInViewport({ ratio: 1 });
    expect(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await dialog.getByRole("button", { name: "Revoke reference" }).click();
    await expect(dialog).toContainText("Reference revoked");
    await expect(dialog.getByText("SYNTHETIC_REFERENCE")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Close" }).click();
    expect(workflowRequests.length).toBeGreaterThan(0);
    expect(workflowRequests.join("")).not.toContain("SYNTHETIC_");
    expect((await service.handle({ op: "read" })).references).toEqual([]);
  } finally {
    store.db.close();
  }
});
