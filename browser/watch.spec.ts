import { test, expect } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { Store } from "../lib/store";
import { Ingest } from "../lib/ingest/store";
import {
  fixturePage,
  hiring,
  savePosting,
} from "../tests/ingest/watch-fixture";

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

test("fictional outbound needs a second approval and survives reload without touching research", async ({
  page,
}) => {
  await page.goto("/ingest?new&watch");
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    dialog.getByRole("button", { name, exact: true });
  const link = dialog.getByRole("link", { name: /Try fictional sandbox/ });
  await expect(link).toHaveAttribute("href", "/ingest?new&watch=sandbox");
  await page.goto("/ingest?new&watch=sandbox");
  await button("Start sandbox").click();
  await expect(
    dialog.getByText("Fictional Elm", { exact: true }).last(),
  ).toBeVisible();
  await expect(dialog.getByText(/Locked until/)).toBeVisible();
  await expect(button("Approve simulation")).toHaveCount(0);
  async function support(note: string) {
    await button("Approve research").click();
    await expect(button("Approve simulation")).toHaveCount(0);
    await dialog.getByLabel("Research outcome").selectOption("supported");
    await dialog.getByLabel("Research finding").fill(note);
    await button("Record outcome").click();
    await expect(button("Approve simulation")).toBeVisible();
    await expect(button("Run simulation")).toHaveCount(0);
  }
  await support("The fictional team builds fresh lists.");
  await button("Approve simulation").click();
  await expect(button("Run simulation")).toBeVisible();
  await page.reload();
  await button("Run simulation").click();
  const result = dialog.getByText(/Simulated outcome ·/);
  await expect(result).toBeVisible();
  const text = await result.innerText();
  await page.reload();
  await expect(result).toHaveText(text);
  await expect(button("Run simulation")).toHaveCount(0);
  await expect(
    dialog.getByText(/Outbound approved · Simulated reviewer/),
  ).toBeVisible();
  const second = dialog.getByRole("button", { name: /Mandate.*2025-08-02/ });
  await second.click({ timeout: 18000 });
  await button("Pause").click();
  await expect(dialog.getByText("Paused", { exact: true })).toBeVisible();
  await support("The new mandate is active.");
  await button("Reject proposal").click();
  await expect(
    dialog.getByText("Outbound rejected", { exact: true }).last(),
  ).toBeVisible();
  await page.reload();
  await expect(
    dialog.getByText(/Outbound rejected · Simulated reviewer/),
  ).toBeVisible();
  await expect(button("Run simulation")).toHaveCount(0);
  await expect(result).toHaveCount(0);
  await page.goto("/ingest?new&watch");
  await expect(link).toBeVisible();
  await expect(dialog.getByText(/Fictional Elm/)).toHaveCount(0);
});

test("a scheduled hiring signal opens its original fixture receipt without starting a new run", async ({
  page,
}, info) => {
  test.skip(
    !/^http:\/\/127\.0\.0\.1:\d+$/.test(
      process.env.STUDIO_FIXTURE_ORIGIN ?? "",
    ),
    "Fixture workspace only",
  );
  const dir = info.config.webServer!.env!.STUDIO_DIRECTORY;
  const file = join(dir, "company-events.jsonl");
  const store = new Store(join(dir, "workspace.sqlite3"));
  const run = savePosting(new Ingest(store));
  store.db.close();
  const missing = JSON.stringify({
    ...hiring,
    number: "00123457",
    name: "Unmatched (fixture)",
    url: hiring.url + "1",
  });
  await writeFile(file, missing);
  await page.goto("/ingest?new&watch");
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Allow local reads").click();
  await dialog.getByRole("button", { name: /Unmatched/ }).click();
  await expect(dialog.getByText("Evidence hold")).toBeVisible();
  await dialog.getByText("Recheck saved postings").click();
  await expect(dialog.getByText(/No saved page/)).toBeVisible();
  await expect(
    dialog.getByRole("link", { name: /Review employer/ }),
  ).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("watch-hold.png") });
  const event = JSON.stringify(hiring);
  await writeFile(file, [missing, event, event].join("\n"));
  const item = dialog.getByRole("button", { name: /Northwind/ });
  await item.click({ timeout: 18000 });
  const link = dialog.getByRole("link", { name: /Review employer/ });
  await expect(link).toContainText("Run #" + run);
  const href = await link.getAttribute("href");
  await dialog.getByText("Check now").click();
  await dialog.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(dialog.getByText("Paused", { exact: true })).toBeVisible();
  await page.reload();
  await expect(item).toHaveCount(1);
  await expect(link).toHaveAttribute("href", href!);
  await page.screenshot({ path: info.outputPath("watch-match.png") });
  const popup = page.waitForEvent("popup");
  await link.click();
  const inspector = await popup;
  const posting = inspector.getByText("Hold · " + hiring.name, { exact: true });
  await expect(posting).toBeFocused();
  await expect(posting).toBeInViewport();
  await inspector.getByText("PIPEY approach").click();
  const approach = inspector.locator(".employer-approach");
  await expect(approach.getByText("Fixture simulation")).toBeVisible();
  await expect(approach.getByRole("checkbox")).not.toBeChecked();
  await expect(approach).toContainText("Hiring owner unverified");
  await approach.scrollIntoViewIfNeeded();
  await inspector.screenshot({ path: info.outputPath("watch-review.png") });
  await inspector.reload();
  await expect(posting).toBeFocused();
  await inspector.goto("/ingest?run=" + run + "#posting-1-mismatched");
  await inspector.reload();
  await expect(
    inspector.getByText(/Could not identify the original posting/),
  ).toBeVisible();
  await expect(approach).toHaveCount(0);
  const audit = new Store(join(dir, "workspace.sqlite3"));
  try {
    expect(audit.one("select max(id) id from ingest_runs")).toEqual({
      id: run,
    });
    expect(
      audit.one(
        "select id from registry_entries where kind like 'approach:%' and run=?",
        run,
      ),
    ).toBeUndefined();
  } finally {
    audit.db.close();
  }
});

for (const width of [1360, 390]) {
  test(`one granted watch read reaches the held fixture draft at ${width}px`, async ({
    page,
  }, info) => {
    const origin = process.env.STUDIO_FIXTURE_ORIGIN;
    if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
      return test.skip();
    const path = "/job?role=" + width;
    const name = "Fictional hires " + width;
    const event = JSON.stringify({
      ...hiring,
      name,
      number: String(width).padStart(8, "0"),
      url: origin + path,
    });
    const requests: string[] = [];
    const server = createServer((req, res) => {
      requests.push(req.url!);
      if (req.url === "/robots.txt")
        return res
          .writeHead(200, { "Content-Type": "text/plain" })
          .end("User-agent: *\nAllow: /");
      if (req.url !== path) return res.writeHead(404).end();
      res
        .writeHead(200, { "Content-Type": "text/html" })
        .end(fixturePage().replace(hiring.name, name));
    });
    await new Promise<void>((resolve) =>
      server.listen(Number(new URL(origin).port), "127.0.0.1", resolve),
    );
    try {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/ingest?new&watch");
      const dialog = page.getByRole("dialog");
      const enable = dialog.getByText("Allow local reads");
      await expect(enable).toBeVisible();
      await writeFile(
        join(
          info.config.webServer!.env!.STUDIO_DIRECTORY,
          "company-events.jsonl",
        ),
        [event, event].join("\n"),
      );
      await enable.click();
      const item = dialog.getByRole("button", { name: new RegExp(name) });
      await item.click();
      const allow = dialog.getByLabel("Allow this page once");
      const run = dialog.getByRole("button", { name: "Run evidence read" });
      await expect(allow).not.toBeChecked();
      await expect(run).toBeDisabled();
      await expect(
        dialog.getByText(/Fixture only · Pending evidence read/),
      ).toBeVisible();
      expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(
        true,
      );
      await allow.check();
      await run.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath("watch-grant.png") });
      expect(requests).toEqual([]);
      await run.click();
      const link = dialog.getByRole("link", { name: /Review employer/ });
      await expect(link).toBeVisible();
      const href = await link.getAttribute("href");
      await dialog.getByText("Check now").click();
      await dialog.getByRole("button", { name: "Pause", exact: true }).click();
      await expect(dialog.getByText("Paused", { exact: true })).toBeVisible();
      await page.reload();
      await expect(item).toHaveCount(1);
      await item.click();
      await expect(link).toHaveAttribute("href", href!);
      await expect(run).toHaveCount(0);
      const popup = page.waitForEvent("popup");
      await link.click();
      const inspector = await popup;
      await inspector.setViewportSize({ width, height: 844 });
      await expect(
        inspector.getByText("Hold · " + name, { exact: true }),
      ).toBeFocused();
      await inspector.getByText("PIPEY approach").click();
      const approach = inspector.locator(".employer-approach");
      await expect(approach.getByText("Fixture simulation")).toBeVisible();
      await expect(approach.getByRole("checkbox")).not.toBeChecked();
      await approach.scrollIntoViewIfNeeded();
      await inspector.screenshot({ path: info.outputPath("watch-draft.png") });
      expect(requests).toEqual(["/robots.txt", path]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
}
