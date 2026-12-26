import { test, expect } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

test("watch continues with the inspector closed; retries and review survive reload", async ({
  page,
}, info) => {
  const file = join(
    info.config.webServer!.env!.STUDIO_DIRECTORY,
    "company-events.jsonl",
  );
  const row = {
    number: "00991234",
    name: "Example Advisory",
    date: "2024-01-20",
    kind: "mandate",
    quote: "New acquisition mandate.",
    url: "https://example.test/news",
  };
  const first = JSON.stringify(row);
  const second = JSON.stringify({
    ...row,
    kind: "service",
    date: "2024-02-01",
    quote: "We build longlists.",
  });
  await page.goto("/ingest?new");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Signal watch").click();
  await button("Allow local reads").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("alert")).toContainText("Cannot read");
  await writeFile(file, first);
  await button("Retry now").click();
  await expect(dialog.getByText(/GB:00991234/)).toBeVisible();
  await button("Approve research").click();
  await dialog
    .getByLabel("Research finding")
    .fill("The mandate is still open.");
  await dialog.getByLabel("Research outcome").selectOption("supported");
  await button("Record outcome").click();
  await expect(dialog.getByText("Outcome · supported")).toBeVisible();
  await button("Close signal watch").click();
  await writeFile(file, [first, second, first].join("\n"));
  await page.goto("/ingest?new&watch");
  await expect(button("Signals · 2")).toBeVisible({ timeout: 18000 });
  await expect(dialog.getByText("1 company")).toBeVisible();
  await button("Live trace").click();
  await expect(dialog.getByText("Recovered")).toBeVisible();
  await expect(dialog.getByText(/Scheduled #1/)).toBeVisible();
  await button("Signals · 2").click();
  await button("Check now").click();
  await page.reload();
  await expect(
    dialog.getByText("We build longlists.", { exact: true }),
  ).toBeVisible();
  await button("Approve research").click();
  await dialog.getByLabel("Research finding").fill("A draft about services.");
  await dialog.getByLabel("Research outcome").selectOption("contradicted");
  await dialog.getByRole("button", { name: /Mandate.*supported/ }).click();
  await expect(dialog.getByText("The mandate is still open.")).toBeVisible();
  await dialog.getByRole("button", { name: /Service.*approved/ }).click();
  await expect(dialog.getByLabel("Research finding")).toHaveValue(
    "A draft about services.",
  );
  await expect(dialog.getByLabel("Research outcome")).toHaveValue(
    "contradicted",
  );
  await button("Pause").click();
  await expect(dialog.getByText("Paused", { exact: true })).toBeVisible();
});
