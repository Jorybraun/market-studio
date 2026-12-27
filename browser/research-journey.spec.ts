import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { test, expect, type Page, type Locator } from "@playwright/test";

test.use({ serviceWorkers: "block" });

test("saved passage checks stay separate from human review and replay without searching", async ({
  page,
  request,
  baseURL,
}, info) => {
  const origin = process.env.STUDIO_FIXTURE_ORIGIN;
  test.skip(!origin, "Requires loopback acquisition fixture");
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !baseURL)
    throw Error("Expected loopback");
  test.setTimeout(90000);
  const site = "fictional-forwarder.example";
  const url = "https://" + site + "/customs";
  let calls = 0;
  const server = createServer((req, res) => {
    calls++;
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/v1/search")
      return res.end(JSON.stringify({ results: [{ title: "Customs", url }] }));
    if (req.url === "/v1/web/scrape")
      return res.end(
        JSON.stringify({
          url,
          markdown: {
            success: true,
            data:
              "Our team checks customs declarations. We also provide automated clearance. " +
              "Our logistics partners handle inbound cargo. ".repeat(5) +
              "Freight manifest " +
              "貨".repeat(225) +
              ".",
          },
        }),
      );
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(new URL(origin).port), "127.0.0.1", resolve);
  });
  try {
    const path = "/research/saved/packet";
    const post = (data: object, endpoint = "/api/ingest") =>
      request.post(endpoint, { headers: { Origin: baseURL }, data });
    expect((await (await post({ op: "index" })).json()).fixture).toBe(true);
    const config = await (
      await post({
        op: "propose",
        goal: "Find freight forwarders whose teams check customs declarations",
      })
    ).json();
    expect(config.sources[0].kind).toBe("search");
    config.name = "Passage checks " + crypto.randomUUID();
    config.brief.clues = ["checks customs declarations"];
    config.brief.against = ["automated clearance", "freight manifest"];
    const version = await (
      await post({ op: "save", config, expected: 0 })
    ).json();
    const run = await (
      await post({
        op: "start",
        version,
        allowed: ["search1"],
        step: false,
        nonce: crypto.randomUUID(),
      })
    ).json();
    expect(typeof run).toBe("number");
    await expect
      .poll(
        async () => (await (await post({ op: "index" })).json()).runs[0].status,
      )
      .toMatch(/^(complete|partial)$/);
    const packet = await (await post({ op: "read", run, site }, path)).json();
    expect(packet.checks).toEqual([]);
    const citation = packet.evidence.find(
      (q: { stance: string }) => q.stance === "for",
    ).id;
    const check = { op: "check", run, site, epoch: packet.epoch, citation };
    const long = packet.evidence.find((q: { excerpt: string }) =>
      q.excerpt.startsWith("Freight manifest"),
    );
    expect(packet.oversized).toEqual([long.id]);
    expect((await post({ ...check, citation: long.id }, path)).status()).toBe(
      409,
    );
    expect(
      (await post({ ...check, epoch: check.epoch + 1 }, path)).status(),
    ).toBe(409);
    expect(
      (await post({ ...check, citation: "f".repeat(64) }, path)).status(),
    ).toBe(409);
    expect(
      (await post({ ...check, verdict: "supported" }, path)).status(),
    ).toBe(400);
    const before = calls;
    await page.goto("/research/saved?run=" + run + "&site=" + site);
    await expect(page.getByRole("heading", { name: site })).toBeVisible();
    const action = page
      .getByRole("button", { name: "Check workflow step" })
      .and(page.locator('[aria-describedby="passage-' + citation + '"]'));
    if (
      !process.env.STUDIO_READER_GGUF ||
      !process.env.STUDIO_VERIFIER_GGUF ||
      !process.env.STUDIO_LLAMA_COMPLETION
    ) {
      await expect(action).toHaveCount(0);
      expect((await post(check, path)).status()).toBe(409);
    } else {
      await expect(page.getByText(/Too long for a local check/)).toBeVisible();
      await expect(
        page.locator('[aria-describedby="passage-' + long.id + '"]'),
      ).toHaveCount(0);
      await action.click();
      const support = page.getByText(/Second model: supported by the passage/);
      await expect(support).toBeVisible({ timeout: 45000 });
      await page.screenshot({ path: info.outputPath("checked-passage.png") });
      await page.reload();
      await expect(support).toBeVisible();
      await expect(action).toHaveCount(0);
      const repeated = await (await post(check, path)).json();
      expect(repeated.checks).toHaveLength(1);
      expect(repeated.reviews).toEqual([]);
      expect(repeated.checks[0].judgment.passage.excerpt).toBe(
        "Our team checks customs declarations.",
      );
      const download = page.waitForEvent("download");
      await page.getByRole("button", { name: "Export packet" }).click();
      const saved = JSON.parse(
        await readFile(await (await download).path(), "utf8"),
      );
      expect(saved.checks).toEqual(repeated.checks);
    }
    expect(calls).toBe(before);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

const stages = [
  "Define market",
  "Discover companies",
  "Enrich cohort",
  "Read evidence",
  "Verify facts",
  "Review packet",
];
const section = (page: Page, index: number) =>
  page.getByRole("region", { name: stages[index] });
const replay = (page: Page) =>
  page.getByRole("button", { name: "Replay packet" });
const save = (page: Page) =>
  page.getByRole("button", { name: "Save correction" });
const review = (page: Page) =>
  page.getByRole("button", { name: "Mark reviewed" });
const history = (page: Page) => page.getByRole("log");
const dialog = (page: Page) => page.getByRole("dialog");
const close = (page: Page) =>
  dialog(page).getByRole("button", { name: "Close" });
const firstCitation = (page: Page) =>
  section(page, 4)
    .getByRole("button", { name: /reader passage/i })
    .first();

test.beforeEach(async ({ page, baseURL }) => {
  await page.context().route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== baseURL || url.pathname.startsWith("/api/"))
      return route.abort();
    return route.continue();
  });
  await page.goto("/research");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Alder Quay",
  );
  await expect(
    page.getByText("Counterevidence", { exact: true }),
  ).toBeVisible();
  await expect(page.locator("details,aside,[data-source]")).toHaveCount(0);
  await page.getByRole("button", { name: "Review evidence" }).click();
  await expect(replay(page)).toBeEnabled();
});

test("research_journey_starts_without_company_input", async ({ page }) => {
  await expect(page.getByRole("heading", { level: 2 })).toHaveText(stages);
  await expect(page.locator("input")).toHaveCount(0);
  await expect(section(page, 0)).toContainText("buy-side acquisition search");
  await expect(section(page, 0)).toContainText("Sell-side-only");
  await expect(section(page, 0)).toContainText("Planner v1");
  await section(page, 0).getByRole("link", { name: stages[1] }).click();
  const discovery = section(page, 1);
  await expect(discovery.getByRole("heading", { level: 2 })).toBeFocused();
  await expect(discovery).toContainText("Observed accounts3 legal entities");
  await expect(discovery).toContainText("Estimated annual TAM · GBPUnknown");
  await expect(discovery).toContainText("2 eligible members");
  await expect(discovery).toContainText("GB:00142008");
  await expect(discovery).toContainText("GB:03921007 · active · excluded");
  await expect(discovery).toContainText("fuzzy match · Unresolved");
  await expect(discovery.getByRole("button", { name: /^Select / })).toHaveCount(
    2,
  );
  for (const button of await discovery
    .locator("button:not([aria-pressed])")
    .all()) {
    await button.click();
    await expect(dialog(page)).toContainText("discovery-");
    await expect(dialog(page).locator("pre")).not.toBeEmpty();
    await close(page).click();
  }
  await discovery.getByRole("button", { name: /Select Moorlight/ }).click();
  await expect(section(page, 2)).toContainText("GB:SC010284");
  await expect(section(page, 3)).toContainText("sector tags");
  await expect(section(page, 4)).toContainText("Harbour");
  await expect(section(page, 5)).toContainText("Moorlight Partners");
  await expect(page.locator("body")).not.toContainText(
    /lead score|outreach|send email|contact prospect/i,
  );
});

async function citationContents(page: Page) {
  const modal = dialog(page);
  const raw = await modal.locator("pre").innerText();
  const marked = await modal.locator("mark").innerText();
  const digest = createHash("sha256").update(raw).digest("hex");
  await expect(modal).toContainText(digest);
  const start = Array.from(raw.slice(0, raw.indexOf(marked))).length;
  const end = start + Array.from(marked).length;
  await expect(modal).toContainText(
    "Unicode code points [" + start + ", " + end + ")",
  );
  await expect(modal).toContainText("Event time2026-01-20");
  await expect(modal).toContainText("Source date2026-02-05");
  await expect(modal).toContainText("Observation time2026-02-13T14:21:00.000Z");
  await expect(modal).toContainText("Connector v3");
  await expect(modal).toContainText(/Receipt[a-f0-9]{64}/);
  return {
    raw,
    marked,
    digest,
    metadata: await modal.locator("dl").innerText(),
  };
}

test("research_packet_opens_every_citation", async ({ page }) => {
  for (const [name, code, field, system] of [
    ["Alder Quay", "00142008", "ownership notes", "Atlas"],
    ["Moorlight", "SC010284", "sector tags", "Harbour"],
  ]) {
    await page
      .getByRole("button", { name: new RegExp("Select " + name) })
      .click();
    const facts = section(page, 4);
    await expect(facts).toContainText("Reader v1");
    await expect(facts).toContainText("Verifier v1");
    await expect(facts).toContainText(/workflow step · v1/i);
    await expect(facts.locator('[data-fact="copy"]')).toContainText(
      "Verifier · supported",
    );
    await expect(facts.locator('[data-fact="valuation"]')).toContainText(
      "Verifier · contradicted",
    );
    const quotes: Record<string, string> = {
      copy:
        "Analysts manually copy " + field + " into a shortlist spreadsheet.",
      import:
        system + " automatically imports company numbers into the spreadsheet.",
      valuation: "We do not use " + system + " for valuation.",
    };
    const citations = page.locator("[data-citation]");
    await expect(citations).toHaveCount(8);
    const expected = [
      "copy",
      "import",
      "copy",
      "copy",
      "import",
      "import",
      "valuation",
      "valuation",
    ];
    for (const [index, button] of (await citations.all()).entries()) {
      const key = expected[index];
      await expect(button).toHaveAttribute(
        "data-citation",
        "GB:" + code + "/" + key,
      );
      await button.click();
      await expect(close(page)).toBeFocused();
      const { raw, marked } = await citationContents(page);
      expect(raw).toContain(name);
      expect(marked).toBe(quotes[key]);
      await close(page).click();
      await expect(button).toBeFocused();
    }
  }
});

test("research_unknowns_and_source_failures_are_visible", async ({ page }) => {
  const sources = section(page, 2).locator("[data-source]");
  const expected = [
    [
      "Register",
      "GB profile",
      "complete",
      "1 returned · observed",
      "1 request",
      "$0.00",
    ],
    [
      "Website",
      "Research process page",
      "complete",
      "1 returned · observed",
      "1 request",
      "$0.00",
    ],
    [
      "Web",
      "External case studies",
      "complete",
      "not observed",
      "1 request",
      "$0.00",
    ],
    [
      "News",
      "Automation announcements",
      "limited",
      "unknown",
      "Page cap reached",
      "1 request",
      "$0.00",
    ],
    [
      "Jobs",
      "Open analyst roles",
      "failed",
      "source unavailable",
      "Search timed out",
      "1 request",
      "Cost · Unknown",
    ],
    [
      "Social",
      "Public company posts",
      "disconnected",
      "source unavailable",
      "No connection",
      "0 requests",
      "$0.00",
    ],
    ["Roles", "Buying group", "not applicable", "0 requests", "$0.00"],
  ];
  await expect(sources).toHaveCount(expected.length);
  await expect(sources.filter({ hasText: "0 returned" })).toHaveCount(1);
  await expect(section(page, 2).locator('[data-source="Web"]')).toContainText(
    "0 returned",
  );
  for (const [index, values] of expected.entries()) {
    for (const value of values)
      await expect(sources.nth(index)).toContainText(value);
  }
  await expect(
    section(page, 1).locator('[data-source="search"]'),
  ).toContainText("limited · partial");
  await expect(section(page, 3)).toContainText("Counterevidence");
  await expect(section(page, 4).locator('[data-fact="volume"]')).toContainText(
    "Verifier · unknown",
  );
  await expect(section(page, 4)).toContainText("insufficient context");
  await expect(section(page, 5)).toContainText(
    "Coverage gaps · News, Jobs, Social",
  );
  await firstCitation(page).click();
  await expect(dialog(page).locator("mark")).toContainText(
    "Analysts manually copy",
  );
});

async function capture(page: Page) {
  await firstCitation(page).click();
  const evidence = await citationContents(page);
  await close(page).click();
  return {
    evidence,
    facts: await section(page, 4).innerText(),
    sources: await section(page, 2).innerText(),
  };
}

test("research_human_correction_never_rewrites_evidence", async ({ page }) => {
  const before = await capture(page);
  await page.getByLabel("Reason").fill("   ");
  await expect(save(page)).toBeDisabled();
  await page.getByLabel("Reason").fill("Check which fields the import covers.");
  await save(page).click();
  await expect(history(page)).toContainText("Local eval quarantine · Pending");
  await review(page).click();
  await expect(history(page)).toContainText("Reviewed packet");
  await page.getByLabel("Proposed verdict").selectOption("supported");
  await page.getByLabel("Reason").fill("Ownership notes are explicit.");
  await save(page).click();
  await expect(history(page)).toContainText("Supersedes #1");
  await expect(review(page)).toBeEnabled();
  await review(page).click();
  await expect(history(page)).toContainText("#4 · Local operator");
  await expect(review(page)).toBeDisabled();
  await page.reload();
  await page.getByRole("button", { name: "Review evidence" }).click();
  await expect(history(page)).toContainText("Check which fields");
  await expect(history(page)).toContainText("Ownership notes are explicit.");
  await expect(history(page)).toContainText("#4 · Local operator");
  expect(await capture(page)).toEqual(before);
  await page.getByRole("button", { name: /Select Moorlight/ }).click();
  await expect(history(page)).toBeEmpty();
  await expect(review(page)).toBeEnabled();
});

test("research_replay_makes_no_provider_or_model_calls", async ({
  page,
  context,
}) => {
  await page.getByLabel("Reason").fill("Verify scope.");
  await save(page).click();
  await expect(history(page)).toContainText("Verify scope.");
  await review(page).click();
  await expect(history(page)).toContainText("Reviewed packet");
  const before = await capture(page);
  const journal = await history(page).innerText();
  const storage = await context.storageState();
  const attempted: string[] = [];
  context.on("request", (request) => attempted.push(request.url()));
  await context.route("**/*", (route) => route.abort());
  await context.setOffline(true);
  for (let pass = 0; pass < 2; pass++) {
    await replay(page).click();
    await expect(page.getByLabel("Read-only replay")).toBeVisible();
    await expect(save(page)).toHaveCount(0);
    await expect(review(page)).toHaveCount(0);
    expect(await capture(page)).toEqual(before);
    expect(await history(page).innerText()).toEqual(journal);
    await page.getByLabel("Read-only replay").selectOption("1");
    await expect(history(page)).toContainText("Verify scope.");
    await expect(history(page)).not.toContainText("Reviewed packet");
    await page.getByRole("button", { name: "Exit replay" }).click();
    await expect(review(page)).toBeDisabled();
  }
  expect(await context.storageState()).toEqual(storage);
  expect(attempted).toEqual([]);
});

async function tabTo(page: Page, target: Locator) {
  for (let i = 0; i < 35; i++) {
    if (await target.evaluate((node) => node === document.activeElement))
      return;
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
}

async function fits(locator: Locator) {
  expect(
    await locator.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
}

test("research_reverse_tab_keeps_focus_below_sticky_header", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1360, height: 864 });
  const navigation = page.getByRole("navigation");
  await navigation.getByRole("link", { name: "Review packet" }).click();
  await expect(
    page.getByRole("heading", { name: "Review packet" }),
  ).toBeFocused();
  const headerBottom = await page
    .locator("main > div")
    .filter({ has: replay(page) })
    .evaluate((header) => header.getBoundingClientRect().bottom);

  for (let i = stages.length - 2; i >= 0; i--) {
    const controls = await section(page, i).locator("a, button:enabled").all();
    for (const control of controls.reverse()) {
      await page.keyboard.press("Shift+Tab");
      await expect(control).toBeFocused();
      const top = await control.evaluate(
        (node) => node.getBoundingClientRect().top,
      );
      expect
        .soft(top, await control.innerText())
        .toBeGreaterThanOrEqual(headerBottom);
    }
  }
});

test("research_keyboard_and_phone_journey", async ({ page }) => {
  for (const viewport of [
    { width: 1360, height: 864 },
    { width: 375, height: 812 },
  ]) {
    await page.setViewportSize(viewport);
    await page.reload();
    await page.getByRole("button", { name: "Review evidence" }).click();
    await expect(replay(page)).toBeEnabled();
    await fits(page.locator("html"));
    const first = page.getByRole("navigation").getByRole("link").first();
    await tabTo(page, first);
    await page.keyboard.press("Enter");
    for (const [i, title] of stages.entries()) {
      const current = section(page, i);
      await expect(
        current.getByRole("heading", { name: title, exact: true }),
      ).toBeFocused();
      if (i === 1) {
        const select = current.getByRole("button", {
          name: viewport.width === 375 ? /Select Moorlight/ : /Select Alder/,
        });
        await tabTo(page, select);
        await page.keyboard.press("Space");
        await expect(select).toHaveAttribute("aria-pressed", "true");
        await expect(select).toBeFocused();
      }
      if (i === 3 || i === 4) {
        const citation = current.locator("[data-citation]").first();
        await tabTo(page, citation);
        await page.keyboard.press("Enter");
        await expect(close(page)).toBeFocused();
        await fits(dialog(page));
        await expect(dialog(page).locator("mark")).toBeVisible();
        await page.keyboard.press(i === 3 ? "Escape" : "Space");
        // Native focus returns before the close handler refocuses the opener.
        await expect(
          page.locator('dialog[aria-labelledby="original-title"]'),
        ).toHaveCount(0);
        await expect(citation).toBeFocused();
      }
      if (i < 5) {
        await tabTo(page, current.getByRole("link", { name: stages[i + 1] }));
        await page.keyboard.press("Enter");
      }
    }
    await tabTo(page, page.getByLabel("Reason"));
    await page.keyboard.press("Shift+Tab");
    await expect(page.getByLabel("Proposed verdict")).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.type("Confirm buyer scope.");
    await tabTo(page, save(page));
    await page.keyboard.press("Space");
    await expect(history(page)).toContainText("Confirm buyer scope.");
    await tabTo(page, review(page));
    await page.keyboard.press("Enter");
    await expect(history(page)).toContainText("Reviewed packet");
    await fits(page.locator("html"));
  }
});
