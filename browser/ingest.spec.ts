import { expect, test, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { marketPreset } from "../lib/agents/source-planner/markets";
import { open } from "../lib/ingest/collect";
import {
  defaultGtmStages,
  initialPlan,
  newSource,
  type IngestRun,
  type Plan,
} from "../lib/ingest/plan";

test.use({ screenshot: "off" });

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const guide = (page: Page) => button(page, "Guide me").click();
const history = (page: Page) => page.getByLabel("Plans and run history");

async function newSearch(page: Page, name: string) {
  await page.goto("/ingest?new");
  await expect(history(page)).toBeEnabled();
  await history(page).selectOption("0");
  await button(page, "Workflow options").click();
  await button(page, "Set up manually").click();
  await page
    .getByLabel("Market question")
    .fill("Which fictional firms build target lists?");
  await page.getByLabel(/Observable clues/).fill("build target lists");
  await page.getByLabel(/Contrary evidence,/).fill("automated deal sourcing");
  await page.getByLabel("Workflow name").fill(name);
}

test("research_journey_starts_without_company_input · market_plan_invalidates_grant", async ({
  page,
}) => {
  const dispatches: string[] = [];
  await page.route("**/api/ingest", (route) => {
    const { op } = route.request().postDataJSON();
    if (op === "index" || op === "save") return route.continue();
    dispatches.push(op);
    return route.abort();
  });
  await newSearch(page, "Buy-side discovery");
  await expect(page.getByLabel(/Website addresses/)).toHaveCount(0);
  const queries = page.getByLabel(/Search queries/);
  await queries.fill("UK buy-side");
  await queries.press("End");
  await queries.press("Enter");
  await queries.pressSequentially("UK automated deal sourcing");
  const allow = page.getByLabel("Allow search1 once");
  await expect(allow).toBeDisabled();
  await button(page, "Save plan").click();
  await allow.check();
  await expect(button(page, "Run")).toBeEnabled();
  await queries.fill("UK sell-side");
  await expect(allow).not.toBeChecked();
  for (const name of ["Run", "Step", "Preview"])
    await expect(button(page, name)).toBeDisabled();
  await page.reload();
  await expect(queries).toHaveValue("UK buy-side\nUK automated deal sourcing");
  await expect(allow).not.toBeChecked();
  await allow.check();
  await button(page, "Add website").click();
  await expect(allow).not.toBeChecked();
  await button(page, "Save plan").click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Add at least one website address",
  );
  await page.getByLabel(/Website addresses/).fill("https://juniper.example/");
  await button(page, "Save plan").click();
  await expect(page.getByLabel("Allow website1 once")).toBeEnabled();
  await expect(button(page, "Preview")).toBeDisabled();
  expect(dispatches).toEqual([]);
});

test("website scope needs a starting address within the allowed path", async ({
  page,
}) => {
  await newSearch(page, "Named section");
  await button(page, "Add website").click();
  const addresses = page.getByLabel(/Website addresses/);
  await addresses.fill(
    "https://juniper.example/services\nhttps://fir.example/services-old",
  );
  await page.getByLabel("Allowed path prefix").fill("/services/");
  await button(page, "Save plan").click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "website1 — Keep every website address within /services/",
  );
  const allow = page.getByLabel("Allow website1 once");
  await expect(allow).toBeDisabled();
  await addresses.fill(
    "https://juniper.example/services\nhttps://fir.example/services/buyers",
  );
  await button(page, "Save plan").click();
  await allow.check();
  for (const name of ["Run", "Step", "Preview"])
    await expect(button(page, name)).toBeEnabled();
});

async function mockHistory(page: Page, config: Plan, run: IngestRun) {
  const writes: unknown[] = [];
  await page.route("**/api/ingest", (route) => {
    const body = route.request().postDataJSON();
    if (body.op === "index")
      return route.fulfill({
        json: {
          versions: [
            {
              id: run.version,
              name: config.name,
              revision: run.revision,
              config,
            },
          ],
          runs: [run],
          fixture: true,
        },
      });
    if (body.op === "events") return route.fulfill({ json: [] });
    if (body.op === "evidence")
      return route.fulfill({
        json: { firms: [], companies: [], documents: [] },
      });
    writes.push(body);
    return route.fulfill({ json: {} });
  });
  await page.goto("/ingest");
  return writes;
}

test("paused controls allow only keyless work after registry completion", async ({
  page,
}) => {
  const config = initialPlan();
  config.sources.push(newSource("registry", []));
  const run: IngestRun = {
    id: 7,
    version: 1,
    name: config.name,
    revision: 1,
    status: "paused",
    epoch: 3,
    created: "2026-01-01T00:00:00Z",
    documents: 0,
    branches: config.sources.map((source) => ({
      run: 7,
      source: source.id,
      requests: 0,
      state: open(source),
    })),
  };
  const writes = await mockHistory(page, config, run);
  await expect(button(page, "Stop")).toBeEnabled();
  await button(page, "Workflow options").click();
  await expect(
    page.getByRole("link", { name: "CSV discovery" }),
  ).toHaveAttribute("href", "/discovery");
  await expect(button(page, "Set up manually")).toHaveCount(0);
  await page.keyboard.press("Escape");
  for (const name of ["Step", "Resume"])
    await expect(button(page, name)).toBeDisabled();

  const registry = run.branches[1];
  registry.requests = 1;
  registry.state = {
    ...registry.state,
    status: "complete",
    sector: 1,
    total: 0,
  };
  await page.reload();
  await expect(page.getByLabel("registry1 coverage")).toContainText("complete");
  for (const name of ["Step", "Resume"]) {
    await expect(button(page, name)).toBeEnabled();
    await button(page, name).click();
  }
  await expect
    .poll(() => writes)
    .toEqual([
      { op: "control", run: 7, epoch: 3, action: "step" },
      { op: "control", run: 7, epoch: 3, action: "resume" },
    ]);
});

test("coverage_truth · incomplete history keeps gaps and paid sources disabled", async ({
  page,
}) => {
  // A read-only historical response exercises states a new keyless run cannot create.
  const config = initialPlan();
  const account = newSource("search", ["search1"]);
  if (account.kind !== "search") throw Error("Expected search");
  account.account = true;
  const monid = newSource("monid", []);
  if (monid.kind !== "monid") throw Error("Expected tool");
  monid.maxUsd = 1;
  config.sources = [
    config.sources[0],
    newSource("registry", []),
    account,
    monid,
  ];
  const run: IngestRun = {
    id: 7,
    version: 1,
    name: config.name,
    revision: 1,
    status: "partial",
    epoch: 1,
    created: "2026-01-01T00:00:00Z",
    documents: 0,
    branches: config.sources.map((s, i) => ({
      run: 7,
      source: s.id,
      requests: i === 0 ? 2 : 0,
      state: { ...open(s), cursor: i === 0 ? 2 : 0, status: "complete" },
    })),
  };
  run.branches[1].state.status = "disconnected";
  run.branches[2].state.status = "limited";
  Object.assign(run.branches[3].state, {
    status: "failed",
    usd: 0.4,
    remote: { submitted: true, polls: 0 },
  });
  const writes = await mockHistory(page, config, run);
  await expect(page.getByText(/4 of 4 sources incomplete/)).toBeVisible();
  await expect(page.getByText("Source unavailable")).toBeVisible();
  await expect(
    page.getByText(/Missing evidence remains unknown/),
  ).toBeVisible();
  await expect(page.getByText(/Unknown charge/)).toBeVisible();
  await expect(page.getByRole("button", { name: /Retry/ })).toHaveCount(0);
  await button(page, "Use this plan").click();
  await expect(page.getByRole("checkbox")).toHaveCount(1);
  await expect(page.getByLabel("Allow search1 once")).toBeEnabled();
  run.branches = run.branches.slice(0, 1);
  config.sources = config.sources.slice(0, 1);
  run.status = "complete";
  await history(page).selectOption("run" + run.id);
  await page.reload();
  await expect(page.getByLabel("search1 coverage")).toContainText(
    "Query exhaustion unverified",
  );
  await expect(page.getByText(/No documents observed/)).toHaveCount(0);
  run.status = "partial";
  Object.assign(run.branches[0].state, {
    status: "limited",
    missedSearch: [{ query: "UK jobs", reason: "HTTP 503" }],
  });
  await page.reload();
  await expect(page.getByLabel("search1 coverage")).toContainText("1 missed");
  await expect(button(page, "Retry search1")).toBeEnabled();
  run.status = "complete";
  config.sources = [newSource("registry", [])];
  run.branches[0].source = config.sources[0].id;
  run.branches[0].requests = 1;
  run.branches[0].state = {
    ...open(config.sources[0]),
    status: "complete",
    sector: 1,
    total: 0,
  };
  await page.reload();
  await expect(
    page.getByText(/No documents observed within these queries/),
  ).toBeVisible();
  expect(writes).toEqual([]);
});

// Run with STUDIO_FIXTURE_ORIGIN=http://127.0.0.1:4197 npm run browser -- browser/ingest.spec.ts
// The Next worker and this test must share the loopback fixture setting.
test("research_unknowns_and_source_failures_are_visible · research_keyboard_and_phone_journey", async ({
  page,
}) => {
  const origin = process.env.STUDIO_FIXTURE_ORIGIN;
  test.skip(
    !origin,
    "Set STUDIO_FIXTURE_ORIGIN to a free loopback port for the acquisition worker",
  );
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
    throw Error("Loopback fixture required");
  const calls: string[] = [];
  let failing = true;
  const documents = [
    {
      url: "https://www.juniper.example/process",
      title: "Process",
      text: "Our analysts build target lists.\nCompany number 01234567.",
      published_at: "2026-01-02T00:00:00Z",
    },
    {
      url: "https://juniper.example/tools",
      title: "Tools",
      text: "We offer automated deal sourcing.",
    },
    {
      url: "https://other.juniper.example/services",
      title: "Other",
      text: "Another team can build target lists.",
    },
    {
      url: "https://pine.example/tools",
      title: "Tools",
      text: "We offer automated deal sourcing.",
    },
    {
      url: "https://spruce.example/about",
      title: "About",
      text: "Our office opened in Leeds in 2015.",
    },
  ];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body || "{}");
    calls.push(input.query ?? input.url ?? req.url);
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/v1/search") {
      if (input.query === "UK jobs" && failing) {
        res.statusCode = 429;
      }
      return res.end(
        JSON.stringify({ results: input.query === "UK jobs" ? [] : documents }),
      );
    }
    const doc = documents.find((d) => d.url === input.url);
    if (req.url === "/v1/web/scrape" && doc)
      return res.end(
        JSON.stringify({
          url: doc.url,
          markdown: { success: true, data: doc.text },
        }),
      );
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(new URL(origin).port), "127.0.0.1", resolve);
  });
  try {
    await newSearch(page, "Keyless workflow");
    await page.getByLabel(/Observable clues/).fill("build target lists\nteam");
    await expect(page.getByText("Demo · fictional data")).toBeVisible();
    await page.getByLabel(/Search queries/).fill("UK buy-side");
    await page.getByLabel("Results per query").fill(String(documents.length));
    await button(page, "Add search").click();
    await page
      .getByLabel(/Search queries/)
      .last()
      .fill("UK jobs");
    await button(page, "Add website").click();
    await page.getByLabel(/Website addresses/).fill(origin + "/unapproved");
    await button(page, "Save plan").click();
    const allow = page.getByLabel("Allow search1 once");
    await allow.check();
    await button(page, "Preview").click();
    await expect(page.getByLabel("Preview results")).toContainText("Process");
    await expect(allow).not.toBeChecked();
    await expect(button(page, "Run")).toBeDisabled();
    await allow.check();
    await page.getByLabel("Allow search2 once").check();
    await button(page, "Step").click();
    await expect(page.getByRole("status")).toContainText("paused");
    await button(page, "Resume").click();
    const details = button(page, "Live trace");
    const findings = button(page, "Results");
    await expect(
      page.getByRole("heading", { name: "Research packet" }),
    ).toBeVisible();
    await expect(page.getByText(/3 of 3 sources incomplete/)).toBeVisible();
    await expect(
      page.getByRole("complementary", { name: "Run inspector" }),
    ).toBeInViewport();
    await expect(page.locator(".react-flow__node")).toHaveCount(6);
    await expect(page.getByLabel("search1 coverage")).toHaveCount(0);
    await expect(page.getByText(/Web search hit a rate limit/)).toBeVisible();
    await expect(page.locator("details")).toHaveCount(0);
    await details.click();
    await expect(page.getByLabel("search2 coverage")).toContainText("HTTP 429");
    await expect(page.getByLabel("website1 coverage")).toContainText(
      "not allowed",
    );
    await expect(page.getByLabel("search1 coverage")).toContainText("10 saved");
    await expect(page.getByText(/3 of 3 sources incomplete/)).toBeVisible();
    const firm = page.getByRole("article", {
      name: "juniper.example",
      exact: true,
    });
    await expect(page.getByText(/Run history ·/)).toBeVisible();
    const readsBeforeReplay = calls.slice();
    await button(page, "Replay").click();
    await button(page, "Next").click();
    await expect(page.getByText(/Event 2 of/)).toBeVisible();
    await button(page, "Previous").click();
    await expect(page.getByText(/Event 1 of/)).toBeVisible();
    await button(page, "Exit replay").click();
    expect(calls).toEqual(readsBeforeReplay);
    await findings.click();
    await expect(firm).toContainText("Our analysts");
    await expect(firm).toContainText("Matched “build target lists”");
    await expect(firm).toContainText("Source date 2026-01-02");
    await expect(firm).toContainText(/Via context.dev · Read \d{4}-/);
    for (const { url } of documents.slice(0, 2)) {
      await expect(firm.getByRole("link", { name: url })).toHaveAttribute(
        "href",
        url,
      );
    }
    await expect(firm).not.toContainText("Another team");
    const queue = page.getByRole("region", { name: "Review queue" });
    const reviews = queue.getByLabel("Review status");
    const passages = queue.getByLabel("Matched passages");
    const sites = page.locator(".saved-evidence article");
    await expect(queue).toContainText("0 of 4 reviewed");
    const captured = calls.slice();
    await reviews.selectOption("pending");
    for (const [group, site] of [
      ["unknown", "spruce.example"],
      ["contrary", "pine.example"],
      ["support", "other.juniper.example"],
      ["mixed", "juniper.example"],
    ]) {
      await passages.selectOption(group);
      await expect(sites).toHaveCount(1);
      await expect(sites).toHaveAttribute("aria-label", site);
    }
    await expect(firm).toContainText("We offer automated");
    await expect(firm).toContainText("Our analysts");
    await queue.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: test.info().outputPath("fixture-evidence.png"),
    });
    await page.locator('[data-id="search2"]').click();
    await expect(page.getByLabel("search2 coverage")).toContainText("HTTP 429");
    await expect(page.getByLabel("search1 coverage")).toHaveCount(0);
    await button(page, "Config").click();
    await expect(page.locator(".run-config")).toContainText("UK jobs");
    await expect(page.locator(".run-config")).toContainText("SavedPages/v1");
    await page.locator('[data-id="criteria"]').click();
    await expect(button(page, "Compare rules · 4")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const rules = page.getByLabel("Compare site rules");
    await expect(rules).toContainText("2 → 1 sites");
    await expect(rules).toContainText("Outside 2");
    await expect(rules).toContainText("Left 1");
    await expect(firm).toContainText("Left · 1 of 2");
    await expect(firm).toContainText("Not observed: team");
    await expect(firm).toContainText("We offer automated");
    await rules.getByRole("button", { name: "Outside 2" }).click();
    await expect(page.locator(".saved-evidence article")).toHaveCount(2);
    await expect(firm).toHaveCount(0);
    await rules.getByRole("button", { name: "Left 1" }).click();
    await expect(firm).toContainText("Variant: out (needed 2)");
    await rules.getByRole("button", { name: "Show all" }).click();
    await rules.getByLabel("Changes only").check();
    await expect(page.locator(".saved-evidence article")).toHaveCount(1);
    await rules.getByLabel("Baseline").selectOption("2");
    await expect(rules).toContainText("No sites changed lists");
    await rules.getByLabel("Variant").selectOption("1");
    await expect(firm).toContainText("Joined · 1 of 2");
    await expect(rules).toContainText("Joined 1");
    await details.click();
    await expect(rules).not.toBeVisible();
    await findings.click();
    await expect(rules.getByLabel("Baseline")).toHaveValue("2");
    await expect(rules.getByLabel("Variant")).toHaveValue("1");
    await expect(rules.getByLabel("Changes only")).toBeChecked();
    await expect(firm).toContainText("Joined · 1 of 2");
    await expect(
      firm.getByRole("link", { name: documents[0].url }),
    ).toBeVisible();
    expect(calls).toEqual(captured);
    await rules.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: test.info().outputPath("site-comparison.png"),
    });
    const support = firm.getByRole("button", { name: /Our analysts/ });
    await support.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("link")).toHaveAttribute(
      "href",
      documents[0].url,
    );
    await expect(dialog).toContainText("2026-01-02T00:00:00.000Z");
    await expect(dialog).toContainText("Published date from search");
    await expect(dialog).toContainText(/Observed · \d{4}-/);
    await expect(dialog).toContainText(
      createHash("sha256").update(documents[0].text).digest("hex"),
    );
    await expect(dialog).toContainText("fixture");
    await page.keyboard.press("Escape");
    await expect(support).toBeFocused();
    await page.setViewportSize({ width: 375, height: 812 });
    await expect(page.locator(".ordered [aria-pressed=true]")).toBeVisible();
    await rules.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath("rules-phone.png") });
    await firm.getByRole("button", { name: /We offer automated/ }).click();
    await expect(dialog).toContainText("Source date · unknown");
    await expect(dialog.getByRole("link")).toHaveAttribute(
      "href",
      documents[1].url,
    );
    await expect(dialog).toContainText("Contrary evidence");
    expect(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await button(page, "Close").click();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await button(page, "Company numbers · 1").click();
    await page.getByRole("button", { name: /01234567.*unverified/ }).click();
    await expect(dialog.getByRole("link")).toHaveAttribute(
      "href",
      documents[0].url,
    );
    await page.keyboard.press("Escape");
    const before = calls.slice();
    expect(before).toHaveLength(8);
    await page.route(
      "**/research/saved/packet",
      (route) =>
        route.fulfill({
          status: 503,
          json: { error: "Unavailable" },
        }),
      { times: 1 },
    );
    await page.reload();
    await expect(queue).toContainText("Review status unavailable");
    await expect(reviews).toBeDisabled();
    await expect(reviews).toHaveValue("");
    await expect(queue).toContainText("Review filter paused");
    await expect(passages).toHaveValue("mixed");
    await expect(firm).not.toContainText("Not reviewed");
    await expect(sites).toHaveCount(1);
    await page.reload();
    await expect(firm).toContainText("Our analysts");
    await expect(firm).toContainText("Not reviewed");
    await expect(reviews).toHaveValue("pending");
    await expect(passages).toHaveValue("mixed");
    const openPacket = firm.getByRole("link", { name: "Open research packet" });
    await openPacket.click();
    await expect(
      page.getByRole("heading", { name: "juniper.example" }),
    ).toBeVisible();
    await expect(page.getByText(/3 of 3 sources incomplete/)).toBeVisible();
    await expect(page.getByText(/Another team/)).toHaveCount(0);
    await expect(page.locator("details,aside")).toHaveCount(0);
    await page.screenshot({
      path: test.info().outputPath("site-review-phone.png"),
    });
    await expect(page.getByText("Check the contrary evidence")).toBeVisible();
    await expect(
      page.getByText(/Claims not independently verified/),
    ).toBeVisible();
    const first = page.getByRole("button", { name: /Our analysts/ });
    await first.focus();
    await page.keyboard.press("Enter");
    await expect(dialog).toContainText(documents[0].text);
    await expect(dialog.locator("mark")).toHaveText(
      "Our analysts build target lists.",
    );
    await page.keyboard.press("Escape");
    await expect(first).toBeFocused();
    await page.getByRole("button", { name: /We offer automated/ }).click();
    await expect(dialog).toContainText(documents[1].text);
    await button(page, "Close").click();
    const note = page.getByLabel("What needs checking next?");
    const citation = (
      await page.getByLabel("Review a passage").selectOption({ index: 1 })
    )[0];
    await page
      .getByLabel("Does it support the market question?")
      .selectOption("supported");
    await expect(button(page, "Export packet")).toBeDisabled();
    await note.fill("Confirm which steps are manual.");
    await button(page, "Save review").click();
    await expect(page.getByRole("status")).toContainText("Confirm which steps");
    await note.fill("Check whether list building is automated.");
    await button(page, "Save review").click();
    await expect(page.getByRole("status")).toContainText("Check whether");
    await page.reload();
    await expect(first).toContainText("Human review: supported");
    await button(page, "Sources & history").click();
    await expect(
      page.getByText("Confirm which steps are manual."),
    ).toBeVisible();
    await expect(page.getByText(/HTTP 429/)).toBeVisible();
    await button(page, "Back to review").click();
    await page.setViewportSize({ width: 1360, height: 864 });
    await page.screenshot({ path: test.info().outputPath("site-review.png") });
    const download = page.waitForEvent("download");
    await button(page, "Export packet").click();
    const packet = JSON.parse(
      await readFile(await (await download).path(), "utf8"),
    );
    expect(packet.pages).toHaveLength(2);
    expect(packet.pages[0].hash).toBe(
      createHash("sha256").update(documents[0].text).digest("hex"),
    );
    expect(packet.reviews[1].previous).toBe(packet.reviews[0].id);
    expect(packet.reviews[0].assessment).toEqual({
      citation,
      verdict: "supported",
    });
    expect(packet.evidence).toContainEqual(
      expect.objectContaining({
        id: citation,
        excerpt: "Our analysts build target lists.",
      }),
    );
    const invalid = await page.request.post("/research/saved/packet", {
      headers: { Origin: new URL(page.url()).origin },
      data: {
        op: "review",
        run: packet.run,
        epoch: packet.epoch,
        site: packet.site,
        previous: packet.reviews[1].id,
        note: "wrong citation",
        assessment: { citation: "0".repeat(64), verdict: "supported" },
      },
    });
    expect(invalid.status()).toBe(400);
    const conflict = await page.request.post("/research/saved/packet", {
      headers: { Origin: new URL(page.url()).origin },
      data: {
        op: "review",
        run: packet.run,
        epoch: packet.epoch,
        site: packet.site,
        previous: 0,
        note: "stale",
      },
    });
    expect(conflict.status()).toBe(409);
    await page.getByRole("link", { name: /Search results/ }).click();
    await expect(queue).toContainText("1 of 4 reviewed");
    await expect(reviews).toHaveValue("pending");
    await expect(passages).toHaveValue("mixed");
    await expect(sites).toHaveCount(0);
    await expect(queue).toContainText("All sites in this group reviewed.");
    await queue.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath("queue-return.png") });
    await button(page, "Show 3 unreviewed").click();
    await expect(firm).toHaveCount(0);
    await expect(sites).toHaveCount(3);
    await page.setViewportSize({ width: 375, height: 812 });
    await passages.selectOption("mixed");
    await reviews.selectOption("saved");
    await expect(sites).toHaveCount(1);
    await expect(firm).toContainText("Review saved");
    await expect(firm).toContainText("Our analysts");
    await queue.scrollIntoViewIfNeeded();
    await expect(reviews).toBeInViewport({ ratio: 1 });
    await expect(passages).toBeInViewport({ ratio: 1 });
    expect(await queue.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await page.screenshot({ path: test.info().outputPath("queue-phone.png") });
    await button(page, "Clear filters").click();
    await page.reload();
    await expect(queue).toContainText("1 of 4 reviewed");
    await expect(reviews).toHaveValue("");
    await expect(passages).toHaveValue("");
    await expect(sites).toHaveCount(4);
    await reviews.selectOption("saved");
    await passages.selectOption("mixed");
    await page.setViewportSize({ width: 1360, height: 864 });
    expect(calls).toEqual(before);
    failing = false;
    await button(page, "Retry search2").click();
    await expect(button(page, "Retry search2")).toHaveCount(0);
    await details.click();
    await expect(page.getByLabel("search2 coverage")).toContainText(
      "Query exhaustion unverified",
    );
    await expect(page.getByText(/3 of 3 sources incomplete/)).toBeVisible();
    await findings.click();
    await expect(firm).toContainText("Our analysts");
    await expect(firm).toContainText("Not reviewed");
    await expect(reviews).toHaveValue("");
    await expect(passages).toHaveValue("");
    await expect(page.getByText(/Web search hit a rate limit/)).toHaveCount(0);
    await openPacket.click();
    await expect(page.getByRole("status")).toContainText(
      "Check the quoted pages",
    );
    await button(page, "Sources & history").click();
    await expect(page.getByText(/Earlier snapshots/)).toBeVisible();
    await expect(
      page.getByText("Check whether list building is automated."),
    ).toBeVisible();
    await expect(page.getByText("stale", { exact: true })).toHaveCount(0);
    await page.getByRole("link", { name: /Search results/ }).click();
    await expect(firm).toContainText("Our analysts");
    expect(calls).toEqual([...before, "UK jobs"]);

    const original = await history(page).inputValue();
    await button(page, "Use this plan").click();
    await button(page, "Remove search2").click();
    await button(page, "Remove website1").click();
    await button(page, "Save plan").click();
    await allow.check();
    await button(page, "Run").click();
    await details.click();
    const capped = page.getByLabel("search1 coverage");
    await expect(capped).toContainText("10 saved");
    await expect(capped).toContainText("0 queued");
    await expect(capped).toContainText("partial");
    await expect(capped).toContainText("Query exhaustion unverified");
    await expect(page.getByText(/1 of 1 sources incomplete/)).toBeVisible();
    await findings.click();
    await expect(firm).toContainText("Our analysts");
    expect(calls.slice(before.length + 1)).toEqual([
      "UK buy-side",
      ...documents.map((doc) => doc.url),
    ]);
    await history(page).selectOption(original);
    await details.click();
    await expect(page.getByLabel("website1 coverage")).toContainText(
      "not allowed",
    );
    await findings.click();
    await expect(firm).toContainText("Our analysts");
    expect(calls).toHaveLength(before.length + 2 + documents.length);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("stepping keeps history and source scope open for the same run", async ({
  page,
}) => {
  const config = initialPlan();
  const run: IngestRun = {
    id: 7,
    version: 1,
    name: config.name,
    revision: 1,
    status: "paused",
    epoch: 1,
    created: "2026-01-01T00:00:00Z",
    documents: 0,
    branches: config.sources.map((source) => ({
      run: 7,
      source: source.id,
      requests: 0,
      state: open(source),
    })),
  };
  await page.route("**/api/ingest", (route) => {
    const { op, after } = route.request().postDataJSON();
    if (op === "index")
      return route.fulfill({
        json: {
          versions: [{ id: 1, name: config.name, revision: 1, config }],
          runs: [run],
          fixture: true,
        },
      });
    if (op === "events")
      return route.fulfill({
        json:
          after === run.epoch
            ? []
            : [
                {
                  id: run.epoch,
                  label: "Checkpoint " + run.epoch,
                  at: run.created,
                },
              ],
      });
    if (op === "control") run.epoch++;
    return route.fulfill({ json: { firms: [], companies: [], documents: [] } });
  });
  await page.goto("/ingest");
  await expect(page.getByText(/Run history ·/)).toBeVisible();
  const scope = page.getByRole("heading", { name: /Scope ·/ }).first();
  await expect(scope).toBeVisible();
  await button(page, "Step").click();
  await expect(page.getByText("Checkpoint 2", { exact: false })).toBeVisible();
  await expect(page.getByText("Checkpoint 1", { exact: false })).toBeVisible();
  await expect(scope).toBeVisible();
});

test("a search agent rebuilds both queries and reads only its newly approved scope", async ({
  page,
}, info) => {
  const origin = process.env.STUDIO_FIXTURE_ORIGIN;
  test.skip(!origin, "Requires the acquisition fixture");
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
    throw Error("Expected loopback");
  const calls: string[] = [];
  const url = "https://fictional-rollout.example/jobs";
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const data = JSON.parse(body);
    calls.push(data.query ?? data.url);
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/v1/search")
      return res.end(
        JSON.stringify({ results: [{ url, title: "Engineering roles" }] }),
      );
    if (req.url === "/v1/web/scrape" && data.url === url)
      return res.end(
        JSON.stringify({
          url,
          markdown: {
            success: true,
            data: "Our engineers work with customers and own deployment.",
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
    await page.goto("/ingest?new");
    await button(page, "PIPEY · London hiring").click();
    await expect(page.getByLabel("First segment")).toHaveValue(/London/);
    await button(page, "Add card").click();
    await button(page, "Search agent").click();
    await page.getByLabel("Agent name").fill("Rollout roles");
    const objective = page.getByLabel("Objective keywords");
    await objective.fill("London engineers");
    await page.getByLabel("Supporting terms").fill("customer launches");
    await page.getByLabel("Contrary terms").fill("demo only");
    const scope = page.getByRole("complementary");
    await expect(scope.locator("ol li")).toHaveText([
      "London engineers customer launches",
      "London engineers demo only",
    ]);
    await button(page, "Done").click();
    await button(page, "Review sources").click();
    await button(page, "Save workflow").click();
    const grant = page.getByLabel("Allow Rollout roles once");
    await grant.check();
    await page.locator('.react-flow__node[data-id="search2"]').click();
    await objective.fill("London integration engineers");
    const updated = [
      "London integration engineers customer launches",
      "London integration engineers demo only",
    ];
    await expect(scope.locator("ol li")).toHaveText(updated);
    for (const id of ["source-planner", "search2", "identity"]) {
      const card = page.locator(`.react-flow__node[data-id="${id}"]`);
      await expect(card).toBeInViewport({ ratio: 0.99 });
      expect((await card.boundingBox())!.width).toBeGreaterThan(210);
    }
    await page.screenshot({ path: info.outputPath("search-editor.png") });
    await button(page, "Done").click();
    await button(page, "Save workflow").click();
    await expect(grant).not.toBeChecked();
    await expect(button(page, "Run approved sources")).toBeDisabled();
    await page.reload();
    const review = scope
      .locator("section")
      .filter({ hasText: "Rollout roles" });
    await expect(review.locator("li")).toHaveText(updated);
    await expect(page.getByLabel("Allow search1 once")).not.toBeChecked();
    await page.setViewportSize({ width: 390, height: 844 });
    await grant.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: info.outputPath("search-grant.png"),
      fullPage: true,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(calls).toEqual([]);
    await grant.check();
    await button(page, "Run approved sources").click();
    await expect(
      page.getByRole("link", { name: "Open research packet" }),
    ).toBeVisible();
    expect(calls).toEqual([...updated, url]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("one goal builds editable cards and requires approval before packet review", async ({
  page,
}, info) => {
  const origin = process.env.STUDIO_FIXTURE_ORIGIN;
  test.skip(!origin, "Requires loopback acquisition fixture");
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
    throw Error("Expected loopback");
  test.setTimeout(90000);
  page.setDefaultTimeout(6000);
  const calls: string[] = [];
  const url = "https://fictional-forwarder.example/clearance";
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const data = JSON.parse(body);
    calls.push(data.query ?? data.url);
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/v1/search")
      return res.end(
        JSON.stringify({ results: [{ url, title: "Customs clearance" }] }),
      );
    if (req.url === "/v1/web/scrape" && data.url === url)
      return res.end(
        JSON.stringify({
          url,
          markdown: {
            success: true,
            data: "Our team checks customs declarations. We also provide automated clearance.",
          },
        }),
      );
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(new URL(origin).port), "127.0.0.1", resolve);
  });
  try {
    const ops: string[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/api/ingest")) ops.push(r.postDataJSON().op);
    });
    await page.goto("/ingest?new");
    await expect(history(page)).toBeEnabled();
    const input = page.getByLabel("Your company website or research goal");
    await expect(page.getByRole("textbox")).toHaveCount(1);
    await page.screenshot({ path: info.outputPath("goal.png") });
    await input.fill(
      "Find UK freight forwarders who manually process customs documents",
    );
    await expect(page.locator(".study-canvas")).toBeVisible();
    await expect(page.locator(".planner-status")).toContainText(
      "Local rules · no model",
    );
    const planner = page.getByRole("complementary", {
      name: "Source planning",
    });
    await expect(
      planner.getByRole("log", { name: "Planning history" }),
    ).toContainText("No model or searches");
    await expect(planner).not.toContainText(/\bEve\b/i);
    await expect(button(page, "Request model suggestion")).toHaveCount(0);
    await button(page, "Draft with local rules").click();
    await expect(page.locator(".planner-status")).toContainText(
      "Drafted by Local rules · no model",
    );
    await expect(page.locator("#goal")).toBeEditable();
    await expect(page.getByText(/No sources run/)).toBeVisible();
    await page.screenshot({ path: info.outputPath("local-draft.png") });
    await button(page, "Review sources").click({ timeout: 55000 });
    await expect(button(page, "Save workflow")).toBeVisible();
    await expect(page.getByText("M&A target research")).toHaveCount(0);
    await expect(page.getByRole("textbox")).toHaveCount(0);
    await expect(page.locator(".react-flow__node")).toHaveCount(8);
    await expect(page.locator(".react-flow__edge")).toHaveCount(7);
    await expect(page.getByRole("complementary")).toContainText(/customs/i);
    await page.screenshot({ path: info.outputPath("workflow.png") });
    await page.getByRole("button", { name: /Edit web search/ }).click();
    const queries = page.getByLabel(/Search queries/);
    const proposed = (await queries.inputValue()).split("\n");
    expect(proposed).toHaveLength(2);
    await queries.fill("UK customs brokerage\n" + proposed[1]);
    await button(page, "Done").click();
    await page.getByRole("button", { name: /Edit criteria/ }).click();
    await page
      .getByLabel(/Observable clues/)
      .fill("checks customs declarations");
    await page.getByLabel(/Contrary evidence,/).fill("automated clearance");
    await button(page, "Done").click();
    await button(page, "Save workflow").click();
    const grant = page.getByLabel("Allow search1 once");
    await expect(grant).toBeEnabled();
    await page.reload();
    await grant.check();
    await page.setViewportSize({ width: 390, height: 850 });
    await page.getByRole("button", { name: /Research packet/ }).click();
    const question = "Who checks each declaration before submission?";
    await page.getByLabel("Packet review question").fill(question);
    await button(page, "Done").click();
    await button(page, "Save workflow").click();
    await expect(grant).not.toBeChecked();
    for (const label of ["Preview", "Step", "Run approved sources"])
      await expect(button(page, label)).toBeDisabled();
    expect(calls).toEqual([]);
    expect(ops.filter((op) => op !== "index")).toEqual([
      "converse",
      "save",
      "save",
    ]);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await grant.check();
    await button(page, "Run approved sources").click();
    await page.getByRole("link", { name: "Open research packet" }).click();
    await page.waitForURL("**/research/saved?**");
    await expect(page.getByText(question, { exact: false })).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Our team checks/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /We also provide automated/ }),
    ).toBeVisible();
    await page
      .getByLabel("What needs checking next?")
      .fill("Verify who reviews the declarations.");
    await button(page, "Save review").click();
    await expect(page.getByRole("status")).toContainText("Verify who reviews");
    await page.reload();
    await expect(page.getByRole("status")).toContainText("Verify who reviews");
    const download = page.waitForEvent("download");
    await button(page, "Export packet").click();
    const packet = JSON.parse(
      await readFile(await (await download).path(), "utf8"),
    );
    expect(packet.reviewQuestion).toBe(question);
    expect(packet.reviews.at(-1).note).toBe(
      "Verify who reviews the declarations.",
    );
    expect(calls).toEqual(["UK customs brokerage", proposed[1], url]);
    expect(ops.filter((op) => op === "converse")).toHaveLength(1);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("a rate limit keeps the plan and requires fresh approval after the retry budget runs out", async ({
  page,
}, info) => {
  const origin = process.env.STUDIO_FIXTURE_ORIGIN;
  test.skip(!origin, "Requires loopback acquisition fixture");
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
    throw Error("Expected loopback");
  const calls: string[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    calls.push(JSON.parse(body).query);
    res.writeHead(429, { "Content-Type": "application/json" }).end("{}");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(new URL(origin).port), "127.0.0.1", resolve);
  });
  try {
    const query = "UK customs brokers";
    await newSearch(page, "Quota recovery");
    await page.getByLabel(/Search queries/).fill(query);
    await page.getByLabel("Result pages to read").fill("0");
    await button(page, "Save plan").click();
    const grant = page.getByLabel("Allow search1 once");
    await grant.check();
    await button(page, "Run").click();
    await expect(page.getByText(/Web search hit a rate limit/)).toBeVisible();
    const retry = button(page, "Retry search1");
    await expect(retry).toBeEnabled();
    await expect(page.getByText(/Run history ·/)).toHaveCount(0);
    await button(page, "Live trace").click();
    await expect(page.getByLabel("search1 coverage")).toContainText("HTTP 429");
    await button(page, "Results").click();
    expect(calls).toEqual([query]);
    await retry.click();
    await expect(page.getByText(/No requests left/)).toBeVisible();
    await expect(retry).toHaveCount(0);
    await page.reload();
    await expect(page.getByText(/No requests left/)).toBeVisible();
    await page.screenshot({ path: info.outputPath("rate-limit.png") });
    await button(page, "Use this plan").click();
    await expect(page.getByLabel(/Search queries/)).toHaveValue(query);
    await expect(grant).not.toBeChecked();
    await expect(button(page, "Run")).toBeDisabled();
    expect(calls).toEqual([query, query]);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("a company website needs approval and an edited profile guides the workflow without prospect searches", async ({
  page,
}, info) => {
  const origin = process.env.STUDIO_FIXTURE_ORIGIN;
  test.skip(!origin, "Requires loopback fixture");
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
    throw Error("Expected loopback");
  test.setTimeout(125000);
  const calls: string[] = [];
  const server = createServer((req, res) => {
    calls.push(req.url!);
    if (req.url === "/robots.txt")
      return res
        .writeHead(200, { "Content-Type": "text/plain" })
        .end("User-agent: *\nDisallow: /denied");
    res
      .writeHead(200, { "Content-Type": "text/html" })
      .end(
        "<title>Fictional Studio</title><nav>Home</nav><p>We automate document processing for small businesses.</p><a href='/about'>About</a>",
      );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(new URL(origin).port), "127.0.0.1", resolve);
  });
  try {
    const company =
      "We build software for UK businesses to check invoices against purchase orders and flag missing approvals.";
    const ops: string[] = [];
    const prompts: { company: string; goal: string }[] = [];
    await page.route("**/api/ingest", async (route) => {
      const data = route.request().postDataJSON();
      ops.push(data.op);
      if (data.op === "index")
        return route.fulfill({
          json: {
            versions: [],
            runs: [],
            fixture: true,
            planner: { kind: "managed-agent-v1", model: "fixture" },
          },
        });
      if (data.op === "propose") prompts.push(data);
      if (data.op === "industries" && !process.env.STUDIO_PLANNER_GGUF)
        return route.fulfill({
          json: ["UK distributors", "UK manufacturers", "UK retailers"].map(
            (industry) => ({
              industry,
              jobTitle: "Accounts clerk",
              task: "match invoices with orders",
              clue: "match invoices",
              source: "careers",
              why: "Matching software could surface missing approvals.",
              existingSolution: "automatic invoice matching",
            }),
          ),
        });
      return route.continue();
    });
    await page.goto("/ingest?new");
    const goal = page.getByLabel("Your company website or research goal");
    await goal.fill(origin + "/denied");
    const read = button(page, "Read my website");
    await expect(read).toBeVisible();
    expect(calls).toEqual([]);
    await read.click();
    await expect(page.getByText(/Blocked by robots.txt/)).toBeVisible();
    await goal.fill(origin + "/services");
    await read.click();
    const profile = page.getByLabel("What does your company offer?");
    await expect(profile).toHaveValue(
      "We automate document processing for small businesses.",
    );
    expect(calls).toEqual(["/robots.txt", "/robots.txt", "/services"]);
    expect(ops).not.toContain("industries");
    await profile.fill(company);
    await button(page, "Save & suggest industries").click();
    const ideas = page.locator(".company .chooser");
    await expect(ideas).toHaveCount(3, { timeout: 52000 });
    await expect(page.locator(".company")).toContainText(
      "The model suggested these markets",
    );
    await expect(page.locator(".company")).toContainText(
      "draft searches with local rules",
    );
    await page.screenshot({ path: info.outputPath("industries.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(ideas.last()).toBeVisible();
    await page.screenshot({
      path: info.outputPath("industries-mobile.png"),
      fullPage: true,
    });
    const market = await ideas.first().locator("strong").innerText();
    const evidence = await ideas.first().locator("small").first().innerText();
    const alternative = await ideas.first().locator("small").last().innerText();
    await ideas.first().click();
    await expect(button(page, "Save workflow")).toBeVisible({ timeout: 52000 });
    await expect(page.locator(".planner-status")).toContainText(
      "Drafted by Local rules · no model",
    );
    expect(prompts).toHaveLength(1);
    expect(prompts[0].company).toBe(company);
    expect(prompts[0].goal).toContain(market);
    expect(prompts[0].goal).not.toContain(origin);
    await expect(page.locator(".react-flow__node")).toHaveCount(8);
    await expect(
      page.locator('.react-flow__node[data-id="buyer"]'),
    ).toContainText("ICP & buyer");
    await expect(
      page
        .getByRole("listitem")
        .filter({ hasText: evidence.split("“")[1].split("”")[0] })
        .first(),
    ).toBeVisible();
    await expect(
      page
        .getByRole("listitem")
        .filter({ hasText: alternative.split(": ")[1] })
        .first(),
    ).toBeVisible();
    expect(ops).not.toContain("start");
    await page.reload();
    await button(page, "Edit company").click();
    await expect(profile).toHaveValue(company);
    await button(page, "Forget company").click();
    await page.reload();
    await expect(button(page, "Describe my company")).toBeVisible();
    expect(calls).toHaveLength(3);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("local PIPEY follow-ups explain the draft, recover from unsupported requests and undo a buyer edit", async ({
  page,
}, info) => {
  const ops: string[] = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/api/ingest")) ops.push(req.postDataJSON().op);
  });
  await page.goto("/ingest?new");
  await button(page, "PIPEY · London hiring").click();
  await expect(page.getByLabel("First segment")).toHaveValue(/London/);
  const chat = page.locator("#goal");
  const ask = async (text: string) => {
    await expect(chat).toBeEditable();
    await chat.fill(text);
    await chat.press("Enter");
    await expect(chat).toHaveValue("");
  };
  await ask("Why this market?");
  await expect(page.getByText(/Draft rationale:/)).toBeVisible();
  await ask("Run all searches");
  await expect(page.getByText(/No changes made/)).toBeVisible();
  await ask("Open buyer");
  const owner = page.getByLabel("Work owner");
  await owner.fill("Customer team lead");
  await ask("Set buyer to Head of Delivery");
  await expect(owner).toHaveValue("Head of Delivery");
  await expect(chat).toBeInViewport();
  await page.screenshot({ path: info.outputPath("local-edit.png") });
  await button(page, "Undo").click();
  await expect(owner).toHaveValue("Customer team lead");
  await page.setViewportSize({ width: 390, height: 844 });
  await ask("What would disprove this?");
  await expect(page.getByText(/Check for:.*Hold:/s)).toBeVisible();
  await expect(chat).toBeInViewport();
  await page.screenshot({ path: info.outputPath("local-mobile.png") });
  expect(ops.filter((op) => op !== "index")).toEqual(Array(6).fill("converse"));
});

test("one market choice connects buyer, trigger, holds and editable searches without a grant", async ({
  page,
}, info) => {
  const requests: string[] = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/api/ingest")) requests.push(req.postDataJSON().op);
  });
  await page.goto("/ingest?new");
  const card = (id: string) =>
    page.locator('.react-flow__node[data-id="' + id + '"]');
  await button(page, "PIPEY · London hiring").click();
  await expect(page.getByLabel("First segment")).toHaveValue(/London/i);
  await expect(page.getByText(/TAM unsized/)).toBeVisible();
  await expect(page.getByLabel("Competing segment")).not.toHaveValue("");
  await page.screenshot({ path: info.outputPath("market.png") });
  await card("buyer").click();
  await expect(page.getByLabel("Work owner")).not.toHaveValue("");
  await expect(page.getByLabel("Commercial approver")).not.toHaveValue("");
  await expect(page.getByLabel("Ideal customer profile")).not.toHaveValue("");
  await page.screenshot({ path: info.outputPath("buyer.png") });
  await page.getByLabel("Work owner").fill("Customer platform manager");
  await expect(card("buyer")).toContainText("Customer platform manager");
  await card("signal").click();
  await expect(page.getByLabel("Hold for review")).toHaveValue(/agenc/i);
  await expect(page.getByLabel("Freshness window")).not.toHaveValue("");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: info.outputPath("signal-mobile.png"),
    fullPage: true,
  });
  await page
    .locator(".ordered button")
    .filter({ hasText: "Web search" })
    .click();
  const searches = (await page.getByLabel(/Search queries/).inputValue()).split(
    "\n",
  );
  expect(new Set(searches).size).toBeGreaterThanOrEqual(2);
  await page.setViewportSize({ width: 1360, height: 864 });
  await card("buyer").click();
  await expect(page.getByLabel("Work owner")).toHaveValue(
    "Customer platform manager",
  );
  await button(page, "Done").click();
  await button(page, "Review sources").click();
  await button(page, "Save workflow").click();
  await expect(page.getByLabel("Allow search1 once")).not.toBeChecked();
  await page.reload();
  await card("buyer").click();
  await expect(page.getByLabel("Work owner")).toHaveValue(
    "Customer platform manager",
  );
  expect(requests.filter((op) => op !== "index")).toEqual(["converse", "save"]);
});

test("a simulated model drafts from one prompt, revises the buyer and preserves manual edits on Undo", async ({
  page,
}, info) => {
  const prompt =
    "Find UK advisers whose analysts build acquisition target lists.";
  const operations: string[] = [];
  await page.route("**/api/ingest", async (route) => {
    const req = route.request().postDataJSON();
    operations.push(req.op);
    if (req.op === "index")
      return route.fulfill({
        json: {
          versions: [],
          runs: [],
          fixture: true,
          planner: { kind: "managed-agent-v1", model: "fixture" },
        },
      });
    if (req.op !== "converse") return route.abort();
    if (req.fresh) {
      expect(req.interview).toBe(false);
      expect(req.message).toBe(prompt);
      expect(req.preset).toBeUndefined();
      const { thesis, proposal } = marketPreset("advisory");
      const draft = initialPlan();
      draft.name = proposal.name;
      draft.stages = defaultGtmStages();
      draft.brief = {
        question: prompt,
        thesis,
        geography: "GB",
        against: [proposal.against],
        clues: proposal.clues,
        reviewQuestion: proposal.check,
        planner: "managed-agent-v1",
        plannerModel: "fixture",
      };
      const search = newSource("search", []);
      if (search.kind !== "search") throw Error("Search required");
      draft.sources = [
        { ...search, queries: [proposal.query, proposal.counterQuery] },
      ];
      return route.fulfill({
        json: { draft, reply: thesis.rationale, actions: [] },
      });
    }
    const context = JSON.parse(req.canvas);
    expect(context.brief.thesis.icp).toBe("Fictional advisory partnerships");
    expect(context.selection).toBe("buyer");
    return route.fulfill({
      json: {
        reply: "Check who runs sourcing.",
        actions: [
          { action: "thesis", target: "buyer", values: ["Head of sourcing"] },
        ],
      },
    });
  });
  await page.goto("/ingest?new");
  await page.locator("#goal").fill(prompt);
  await page.locator("#goal").press("Enter");
  await expect(page.locator(".planner-status")).toContainText(
    "Managed agent · fixture",
  );
  await expect(page.getByLabel("First segment")).toHaveValue(/UK buy-side/);
  const buyer = page.locator('.react-flow__node[data-id="buyer"]');
  await buyer.click();
  const owner = page.getByLabel("Work owner");
  const before = await owner.inputValue();
  const icp = page.getByLabel("Ideal customer profile");
  await icp.fill("Fictional advisory partnerships");
  await page.locator("#goal").fill("Make the head of sourcing the owner");
  await page.locator("#goal").press("Enter");
  await expect(owner).toHaveValue("Head of sourcing");
  await expect(icp).toHaveValue("Fictional advisory partnerships");
  await page.screenshot({ path: info.outputPath("simulated-buyer-edit.png") });
  await button(page, "Undo").click();
  await expect(owner).toHaveValue(before);
  await expect(icp).toHaveValue("Fictional advisory partnerships");
  expect(operations).toEqual(["index", "converse", "converse"]);
  await page.route("**/api/ingest", (route) => {
    const req = route.request().postDataJSON();
    operations.push(req.op);
    if (req.op === "converse")
      return route.fulfill({
        json: { reply: "Paste your public website address.", actions: [] },
      });
    return route.fulfill({
      json: { site: req.approvedPage, description: "We build target lists." },
    });
  });
  const chat = page.locator("#goal");
  await chat.fill("Can you read my website?");
  await chat.press("Enter");
  await expect(page.getByRole("log")).toContainText(
    "Paste your public website",
  );
  await chat.fill("fictional.example");
  await expect(owner).toBeVisible();
  await expect(button(page, "Read website once")).toBeVisible();
  expect(operations.at(-1)).toBe("converse");
  await button(page, "Read website once").click();
  await expect(page.getByLabel("What does your company offer?")).toHaveValue(
    "We build target lists.",
  );
  expect(operations.slice(3)).toEqual(["converse", "companyPage"]);
});

test("a saved offer starts the local interview at the work question", async ({
  page,
}) => {
  await page.goto("/ingest?new");
  await button(page, "Describe my company").click();
  await page
    .getByLabel("What does your company offer?")
    .fill("We place candidates in technical roles.");
  await button(page, "Save company").click();
  await guide(page);
  const chat = page.getByRole("log");
  await expect(chat).toContainText("What kind of candidate");
  await page.reload();
  await guide(page);
  await expect(chat).toContainText("Using your saved company description");
  const field = page.getByLabel("Interview answer");
  await field.fill("forward deployed engineers");
  await field.press("Enter");
  await expect(chat).toContainText("What kind of company");
  await field.fill("I don’t know yet");
  await field.press("Enter");
  await expect(chat).toContainText("Buyer: enterprise software vendors");
});

test("a first-customer interview builds testable phrases without a source run", async ({
  page,
}, info) => {
  const ops: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/ingest") && r.method() === "POST")
      ops.push(r.postDataJSON().op);
  });
  await page.goto("/ingest?new");
  await guide(page);
  const status = page.locator(".planner-status");
  const field = page.getByLabel("Interview answer");
  const chat = page.getByRole("log");
  await expect(chat).toContainText("What does your team sell");
  await expect(page.locator(".react-flow__node")).toHaveCount(4);
  await page.screenshot({ path: info.outputPath("interview.png") });
  for (const [answer, next] of [
    ["I don’t even know", "No past customers needed"],
    ["We place candidates", "What kind of candidate"],
    ["forward deployed engineers", "What kind of company"],
    ["I don't know", "Would weaken it: implementation partner"],
  ]) {
    await expect(status).toContainText("Blank template");
    await field.fill(answer);
    await field.press("Enter");
    await expect(chat).toContainText(next);
  }
  await expect(chat).toContainText(
    "Look for: enterprise rollout · custom integration",
  );
  await expect(status).toContainText("Blank template");
  await expect(page.locator(".react-flow__node")).toHaveCount(4);
  await page.screenshot({ path: info.outputPath("proposal.png") });
  await button(page, "Another signal").click();
  await expect(chat).toContainText("Would weaken it: self-service onboarding");
  await button(page, "Another signal").click();
  await expect(chat.locator(".is-assistant").last()).toContainText(
    "Would weaken it: implementation partner",
  );
  await button(page, "Use this signal").click();
  await expect(status).toContainText("Drafted by Local rules");
  await expect(chat).toContainText("No sources run");
  await expect(page.getByLabel(/Observable clues/)).toHaveValue(
    "enterprise rollout\ncustom integration",
  );
  await expect(page.getByLabel(/Contrary evidence,/)).toHaveValue(
    "implementation partner",
  );
  await page.screenshot({ path: info.outputPath("signal.png") });
  await button(page, "Test flow").click();
  const dry = page.locator(".dry-run");
  await expect(dry).toContainText(
    "enterprise software vendors enterprise rollout",
  );
  await expect(dry).toContainText(
    "enterprise software vendors implementation partner",
  );
  await page
    .getByLabel("Sample public page text")
    .fill("Our enterprise rollout is led by an implementation partner.");
  await expect(dry).toContainText("Supporting: enterprise rollout");
  await expect(dry).toContainText("Contrary: implementation partner");
  await expect(dry).toContainText("Missing clues: custom integration");
  await dry
    .getByText("Contrary: implementation partner")
    .scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("test-signal.png") });
  expect(ops).toEqual(["index", ...Array(6).fill("converse")]);
});

test("source planning offers the existing website reader during an interview", async ({
  page,
}) => {
  let reads = 0;
  await page.route("**/api/ingest", async (route) => {
    const request = route.request().postDataJSON();
    if (request.op !== "companyPage") return route.continue();
    reads++;
    expect(request.approvedPage).toBe("https://hire-pipe.example");
    if (reads === 1)
      return route.fulfill({
        status: 400,
        json: { error: "The page could not be read. Check the address." },
      });
    return route.fulfill({
      json: {
        site: request.approvedPage,
        description:
          "Hire Pipe places forward deployed engineers with software companies.",
      },
    });
  });
  await page.goto("/ingest?new");
  await guide(page);
  const field = page.getByLabel("Interview answer");
  await field.fill("We place candidates");
  await field.press("Enter");
  await expect(page.getByRole("log")).toContainText("What kind of candidate");
  await field.fill("hire-pipe.example");
  await expect(button(page, "Read website once")).toBeVisible();
  expect(reads).toBe(0);
  await button(page, "Read website once").click();
  await expect(
    page.getByText("The page could not be read. Check the address."),
  ).toBeVisible();
  await expect(field).toHaveValue("hire-pipe.example");
  await button(page, "Retry website read").click();
  await expect(page.getByLabel("What does your company offer?")).toHaveValue(
    "Hire Pipe places forward deployed engineers with software companies.",
  );
  await expect(
    page.getByText(/Draft from https:\/\/hire-pipe\.example/),
  ).toBeVisible();
  await button(page, "Save company").click();
  await expect(page.getByRole("log")).toContainText("What kind of candidate");
  await expect(field).toHaveValue("");
  await field.fill("forward deployed engineers");
  await field.press("Enter");
  await expect(page.getByRole("log")).toContainText("What kind of company");
  expect(reads).toBe(2);
});

test("website approval remains available after skipping the guided questions", async ({
  page,
}) => {
  await page.goto("/ingest?new");
  await guide(page);
  await button(page, "Skip interview").click();
  const field = page.getByLabel("Your company website or research goal");
  await field.fill("hire-pipe.example");
  await expect(button(page, "Read my website")).toBeVisible();
});

test("a model suggestion needs clarification and a successful retry before a draft appears", async ({
  page,
}, info) => {
  const model = "openai/gpt-6-luna";
  const requests: string[] = [];
  const goal = "Find freight firms that check customs forms by hand";
  await page.route("**/api/ingest", (route) => {
    const req = route.request().postDataJSON();
    requests.push(req.op);
    if (req.op === "index")
      return route.fulfill({
        json: {
          versions: [],
          runs: [],
          fixture: false,
          planner: { kind: "vercel-ai-gateway", model },
        },
      });
    if (req.op !== "converse" || !req.fresh || !req.interview)
      return route.abort();
    if (req.message === goal)
      return route.fulfill({ json: { reply: "Which country?", actions: [] } });
    if (requests.length === 3)
      return route.fulfill({
        status: 400,
        json: {
          error: "The source planner could not finish. Retry or edit the goal.",
        },
      });
    const draft = initialPlan();
    draft.name = "Freight research";
    draft.brief.question = goal + " in the UK";
    draft.brief.planner = "vercel-ai-gateway";
    draft.brief.plannerModel = model;
    draft.stages = defaultGtmStages();
    return route.fulfill({
      json: { draft, reply: "Review the draft.", actions: [] },
    });
  });
  await page.goto("/ingest?new");
  await guide(page);
  const input = page.locator("#goal");
  const canvas = page.locator(".study-canvas");
  await expect(input).toBeEditable();
  await expect(canvas).toBeVisible();
  await expect(page.locator(".planner-status")).toContainText("Blank template");
  await expect(button(page, "Test flow")).toBeVisible();
  await expect(page.locator(".planner-status")).toContainText("Configured");
  await input.fill(goal);
  expect(requests).toEqual(["index"]);
  await input.press("Enter");
  await expect(page.getByText("Which country?")).toBeVisible();
  await expect(canvas).toBeVisible();
  await expect(page.locator(".planner-status")).toContainText("Blank template");
  await input.fill("UK");
  await input.press("Enter");
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "No draft created",
  );
  await expect(input).toHaveValue("UK");
  await expect(canvas).toBeVisible();
  await expect(page.locator(".planner-status")).toContainText("Blank template");
  await page.screenshot({ path: info.outputPath("failed-draft.png") });
  await input.press("Enter");
  await expect(canvas).toBeVisible();
  await expect(page.getByRole("log")).toContainText(
    "Hypothesis · Vercel AI Gateway · " + model,
  );
  await expect(page.locator(".planner-status")).toContainText("Blank template");
  await input.fill("Yes");
  await input.press("Enter");
  await expect(page.locator(".planner-status")).toContainText(
    "Drafted by Vercel AI Gateway · " + model,
  );
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  expect(requests).toEqual(["index", "converse", "converse", "converse"]);
});

test("an unavailable planner offers manual editing without claiming a generated workflow", async ({
  page,
}) => {
  await page.route("**/api/ingest", (route) =>
    route.fulfill({
      json: {
        versions: [],
        runs: [],
        fixture: false,
        planner: { kind: "unavailable" },
      },
    }),
  );
  await page.goto("/ingest?new");
  await expect(
    page.getByText(/Source suggestions are unavailable/),
  ).toBeVisible();
  await expect(page.locator("#goal")).toHaveCount(0);
  await expect(page.locator(".planner-status")).toContainText("Blank template");
  await page.locator('[data-id="market"]').click();
  await expect(page.getByLabel("Market question")).toBeEditable();
});

test("source suggestions and the source card share a Gateway choice, separate from draft history", async ({
  page,
}, info) => {
  const luna = "openai/gpt-6-luna";
  const sol = "openai/gpt-6.2-sol";
  const requests: { op: string; model?: string }[] = [];
  await page.route("**/api/ingest", async (route) => {
    const data = route.request().postDataJSON();
    requests.push(data);
    if (data.op === "index")
      return route.fulfill({
        json: {
          versions: [],
          runs: [],
          fixture: false,
          planner: { kind: "vercel-ai-gateway", model: luna },
        },
      });
    if (data.op === "industries") return route.fulfill({ json: [] });
    if (data.op !== "converse") return route.abort();
    const draft = initialPlan();
    draft.brief.planner = "vercel-ai-gateway";
    draft.brief.plannerModel = data.model || luna;
    draft.brief.question = data.message;
    draft.stages = defaultGtmStages(data.model);
    return route.fulfill({
      json: { draft, reply: "Review these sources.", actions: [] },
    });
  });
  await page.setViewportSize({ width: 1024, height: 803 });
  await page.goto("/ingest?new");
  const model = page.getByLabel("Vercel AI Gateway model");
  const status = page.locator(".planner-status");
  await expect(status).toContainText(luna);
  const panel = page.getByRole("complementary", { name: "Source planning" });
  await expect(panel).toContainText(
    "The selected model receives planning history",
  );
  await expect(panel).not.toContainText(/\bEve\b/i);
  await expect(button(page, "Draft with local rules")).toHaveCount(0);
  await expect(model).toHaveValue("");
  await expect(model.locator("option:checked")).toContainText(luna);
  await page
    .getByLabel("Your company website or research goal")
    .fill("Find fictional UK banks reviewing company documents");
  await page.screenshot({ path: info.outputPath("planner.png") });
  const planner = page.locator('.react-flow__node[data-id="source-planner"]');
  await expect(planner).toHaveCount(0);
  await model.selectOption(sol);
  await button(page, "Review workflow").click();
  await button(page, "Plan sources").click();
  await expect(model).toHaveValue(sol);
  await model.selectOption("");
  await expect(planner).toHaveCount(0);
  await button(page, "Describe my company").click();
  await page
    .getByLabel("What does your company offer?")
    .fill("We automate document intake for fictional firms.");
  await model.selectOption(sol);
  await expect(page.getByLabel("What does your company offer?")).toHaveValue(
    "We automate document intake for fictional firms.",
  );
  await button(page, "Save & suggest industries").click();
  await expect(model).toHaveValue(sol);
  await button(page, "Add card").click();
  await page.getByRole("button", { name: "Source planner" }).click();
  await expect(model).toHaveValue(sol);
  await expect(page.locator("#goal")).toBeVisible();
  await expect(page.locator("#goal")).toHaveValue(
    "Find fictional UK banks reviewing company documents",
  );
  await button(page, "Request model suggestion").click();
  await expect(
    page.getByRole("alert").filter({ hasText: "replace" }),
  ).toContainText("replace");
  await page.goto("/ingest?new");
  await model.selectOption(sol);
  await page
    .locator("#goal")
    .fill("Find fictional UK banks reviewing company documents");
  await button(page, "Request model suggestion").click();
  await expect(status).toContainText("Drafted by Vercel AI Gateway · " + sol);
  await page.locator('.react-flow__node[data-id="source-planner"]').click();
  await expect(model).toHaveValue(sol);
  await model.selectOption(luna);
  await expect(status).toContainText(sol);
  await expect(page.locator(".contract")).toContainText(luna);
  await expect(page.locator("#goal")).toBeVisible();
  await expect(model).toHaveValue(luna);
  await model.selectOption("");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(model).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(
    requests.filter((r) => r.op === "converse").map((r) => r.model),
  ).toEqual([sol, sol]);
  await page.goto("/ingest?new");
  await expect(model.locator("option:checked")).toContainText(luna);
  await model.selectOption(sol);
  await page
    .getByLabel("What should we research?")
    .fill("Find fictional UK trade banks");
  await button(page, "Request model suggestion").click();
  await expect(status).toContainText("Drafted by Vercel AI Gateway · " + sol);
  expect(requests.at(-1)).toMatchObject({ op: "converse", model: sol });
});

test("rejected goal stays editable without saving or starting a search", async ({
  page,
}) => {
  await page.goto("/ingest?new");
  const input = page.getByLabel("Your company website or research goal");
  await input.fill("Get personal emails for company directors");
  await input.press("Enter");
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "public company activities",
  );
  await expect(input).toBeEditable();
  await expect(button(page, "Run approved sources")).toHaveCount(0);
});

test("manual setup keeps the canvas when reopening source planning", async ({
  page,
}) => {
  await page.goto("/ingest?new");
  await button(page, "Workflow options").click();
  await button(page, "Set up manually").click();
  await button(page, "Workflow").click();
  await button(page, "Plan sources").click();
  await expect(page.locator(".react-flow__node")).toHaveCount(4);
  await expect(page.locator("#goal")).toBeEditable();
});

test("the blank template opens on the live canvas with editable sources, handoffs and zero-network dry run", async ({
  page,
}) => {
  const ops: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/ingest") && r.method() === "POST")
      ops.push(r.postDataJSON().op);
  });
  await page.goto("/ingest?new");
  await expect(page.locator(".planner-status")).toContainText("Blank template");
  await expect(page.locator(".react-flow__node")).toHaveCount(4);
  await expect(page.locator(".react-flow__edge")).toHaveCount(3);
  await expect(page.getByText("MarketSpec")).toBeVisible();
  await expect(page.getByText("SavedPages")).toBeVisible();
  await expect(page.getByText("CitedPassages")).toBeVisible();

  await button(page, "Add card").click();
  await page.getByRole("button", { name: "Website" }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(5);
  await expect(page.getByText("Handoff")).toBeVisible();
  await expect(page.getByText(/Passes SavedPages\/v1/)).toBeVisible();

  await page.getByRole("button", { name: "Remove source" }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(4);

  await button(page, "Add card").click();
  await page.getByRole("button", { name: "Enrich cohort" }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(5);
  await expect(page.getByLabel("Vercel AI Gateway model")).toBeVisible();
  await page
    .getByLabel("Vercel AI Gateway model")
    .selectOption("openai/gpt-6.3-astra");
  await expect(
    page.getByText("Vercel AI Gateway · openai/gpt-6.3-astra"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Remove card" }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(4);

  await page.getByRole("button", { name: "Test flow" }).click();
  await expect(
    page.getByText(/Dry run only · Zero network requests/),
  ).toBeVisible();
  await expect(page.getByText("03 · Check passages")).toBeVisible();
  expect(ops).toEqual(["index"]);
});

test("dragging a GTM card to the canvas edge keeps the viewport, drawer and other cards still", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1024, height: 803 });
  await page.goto("/ingest?new");
  const flow = page.locator(".study-canvas .react-flow");
  const market = flow.locator('[data-id="market"]');
  const search = flow.locator('[data-id="search1"]');
  const drawer = page.getByRole("complementary");
  const toolbar = page.locator(".canvas-topbar");
  await expect(market).toBeVisible();
  await expect(flow.locator(".react-flow__edge")).toHaveCount(3);
  await button(page, "Generate").click();
  await expect(page.locator("#goal")).toBeFocused();
  await page.locator("#goal").fill("Find fictional freight firms");
  const box = async (target: typeof flow) => (await target.boundingBox())!;
  const first = await box(market);
  const other = await box(search);
  const panel = await box(drawer);
  const bar = await box(toolbar);
  const frame = await box(flow);
  expect(bar.height).toBeLessThanOrEqual(56);
  await page.screenshot({ path: info.outputPath("initial.png") });
  const middle = first.y + first.height / 2;
  await page.mouse.move(first.x + first.width / 2, middle);
  await page.mouse.down();
  await page.mouse.move(frame.x + 4, middle + 40, { steps: 14 });
  await page.screenshot({ path: info.outputPath("drag.png") });
  expect(await box(search)).toEqual(other);
  expect(await box(drawer)).toEqual(panel);
  expect(await box(toolbar)).toEqual(bar);
  await expect(flow.locator(".react-flow__node:visible")).toHaveCount(4);
  await expect(flow.locator(".react-flow__edge-text:visible")).toHaveCount(3);
  await page.mouse.up();
  const dropped = await box(market);
  expect(dropped.x).toBeGreaterThanOrEqual(frame.x);
  expect(dropped.x).toBeLessThan(first.x);
  expect(dropped.y - first.y).toBeGreaterThan(30);
  expect(dropped.y - first.y).toBeLessThanOrEqual(41);
  expect(await box(search)).toEqual(other);
  await expect(page.locator("#goal")).toHaveValue(
    "Find fictional freight firms",
  );
  await button(page, "Add card").click();
  await expect(button(page, "Website")).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath("picker.png") });
  await page.keyboard.press("Escape");
  await expect(button(page, "Website")).toBeHidden();
  await search.click();
  await expect(page.getByLabel(/Search queries/)).toBeVisible();
  expect(await box(market)).toEqual(dropped);
  expect(await box(search)).toEqual(other);
});

test("narrow workflow keeps card actions and the ordered steps accessible", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/ingest?new");
  await expect(page.locator("#goal")).toBeVisible();
  await expect(page.locator(".workflow-viewport")).toBeHidden();
  await expect(page.locator(".ordered button")).toHaveCount(4);
  await page.screenshot({ path: info.outputPath("mobile.png") });
  await expect(button(page, "Generate")).toBeInViewport({ ratio: 1 });
  await button(page, "Add card").click();
  await expect(button(page, "Website")).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath("mobile-picker.png") });
  await button(page, "Website").click();
  await expect(page.locator(".ordered button")).toHaveCount(5);
  await expect(button(page, "Remove source")).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375);
});

test("keyboard focus brings a panned-away card back without dragging", async ({
  page,
}) => {
  await page.goto("/ingest?new");
  const flow = page.locator(".workflow-viewport");
  const market = flow.locator('[data-id="market"]');
  await expect(page.getByText("MarketSpec")).toBeVisible();
  const bounds = (await flow.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width - 12, bounds.y + 15);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 15, bounds.y + 15, { steps: 10 });
  await page.mouse.up();
  await expect(market).not.toBeInViewport();
  await market.getByRole("button").focus();
  await page.keyboard.press("Shift+Tab");
  await expect(market).toBeFocused();
  await expect(market).toBeInViewport({ ratio: 0.99 });
});

test("box-selected cards move together before release", async ({ page }) => {
  await page.goto("/ingest?new");
  const nodes = page.locator(".workflow-viewport .react-flow__node");
  await expect(page.getByText("MarketSpec")).toBeVisible();
  const first = nodes.nth(0);
  const second = nodes.nth(1);
  const a = (await first.boundingBox())!;
  const b = (await second.boundingBox())!;
  await page.keyboard.down("Shift");
  await page.mouse.move(a.x - 12, a.y - 12);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width + 12, b.y + b.height + 12, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  const group = page.locator(".react-flow__nodesselection-rect");
  await expect(group).toBeVisible();
  const box = (await group.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 40, {
    steps: 12,
  });
  const left = (await first.boundingBox())!;
  const right = (await second.boundingBox())!;
  expect(left.y).toBeLessThan(a.y - 30);
  expect(right.y).toBeCloseTo(left.y);
  await page.mouse.up();
  expect(await first.boundingBox()).toEqual(left);
  expect(await second.boundingBox()).toEqual(right);
});

for (const request of ["Add a website", "Check the website"])
  test(`a URL reply to “${request}” edits the plan without reading the seller website`, async ({
    page,
  }) => {
    const url = "https://freight.example/";
    const ops: string[] = [];
    await page.route("**/api/ingest", (route) => {
      const req = route.request().postDataJSON();
      ops.push(req.op);
      if (req.op === "index")
        return route.fulfill({
          json: {
            versions: [],
            runs: [],
            fixture: false,
            planner: { kind: "managed-agent-v1", model: "fixture" },
          },
        });
      if (req.op !== "converse") return route.abort();
      return route.fulfill({
        json:
          req.message === url
            ? {
                reply: "Website added to plan",
                actions: [
                  { action: "websites", target: "website1", values: [url] },
                ],
              }
            : {
                reply: "Which website?",
                actions: [{ action: "add", target: "website", values: [] }],
              },
      });
    });
    await page.goto("/ingest?new");
    const field = page.locator("#goal");
    await field.fill(request);
    await field.press("Enter");
    await expect(
      page.getByText("Which website?", { exact: false }),
    ).toBeVisible();
    await field.fill(url);
    await expect(button(page, "Read my website")).toHaveCount(0);
    await expect(button(page, "Read website once")).toHaveCount(0);
    await field.press("Enter");
    await expect(
      page.getByText("Website added to plan", { exact: false }),
    ).toBeVisible();
    expect(ops).toEqual(["index", "converse", "converse"]);
  });

test("model suggestions clarify the goal, edit the shared canvas and support undo without losing manual queries", async ({
  page,
}, info) => {
  const ops: string[] = [];
  const turns: {
    message: string;
    history: { text: string }[];
    canvas: string;
  }[] = [];
  await page.addInitScript(() =>
    localStorage.setItem(
      "studio:company:v1",
      JSON.stringify({
        site: "fictional.example",
        description: "We automate customs document checks.",
      }),
    ),
  );
  await page.route("**/api/ingest", (route) => {
    const req = route.request().postDataJSON();
    ops.push(req.op);
    if (req.op === "index")
      return route.fulfill({
        json: {
          versions: [],
          runs: [],
          fixture: false,
          planner: { kind: "vercel-ai-gateway", model: "openai/gpt-6-luna" },
        },
      });
    if (req.op !== "converse") return route.abort();
    turns.push(req);
    const replies = [
      { reply: "Which region should we test?", actions: [] },
      {
        reply:
          "I added a qualification rule. A manual review step alone is not proof of demand.",
        actions: [
          { action: "add", target: "qualification", values: [] },
          {
            action: "objective",
            target: "qualification",
            values: ["Look for explicit document reviews in UK freight firms."],
          },
        ],
      },
      {
        reply: "Here is the search you edited.",
        actions: [{ action: "open", target: "search1", values: [] }],
      },
      {
        reply: "Removed the qualification step.",
        actions: [{ action: "remove", target: "qualification", values: [] }],
      },
    ];
    return route.fulfill({ json: replies[turns.length - 1] });
  });
  await page.setViewportSize({ width: 870, height: 783 });
  await page.goto("/ingest?new");
  const send = async (text: string) => {
    await page.locator("#goal").fill(text);
    await page.locator("#goal").press("Enter");
  };
  await expect(button(page, "Edit company")).toBeVisible();
  await expect(page.locator(".react-flow__node")).toHaveCount(4);
  await page.screenshot({ path: info.outputPath("home.png") });
  await page.locator('[data-id="market"]').click();
  const drawer = page.locator(".card-inspector");
  const editor = drawer.locator(".inspector-scroll");
  await expect(page.locator(".source-planner-heading")).toContainText(
    "Define market",
  );
  await expect(page.locator(".source-planner-panel")).not.toContainText(
    "search1",
  );
  await expect(drawer.locator(".handoff-box")).toContainText("Web search");
  const question = drawer.getByRole("textbox", { name: "Market question" });
  await expect(question).toBeInViewport({ ratio: 1 });
  await expect(
    page.getByLabel("Geography for generated queries"),
  ).toBeInViewport();
  await expect(button(page, "Save workflow")).toBeInViewport();
  await expect(page.locator("#goal")).toBeInViewport();
  expect((await drawer.boundingBox())!.width).toBe(330);
  expect((await editor.boundingBox())!.height).toBeGreaterThan(255);
  await page.screenshot({ path: info.outputPath("narrow.png") });
  await button(page, "Planner options").click();
  await expect(button(page, "Edit company")).toBeVisible();
  await page.keyboard.press("Escape");
  await question.fill("Who checks customs paperwork?");
  await expect(page.locator(".source-planner-selection")).toContainText(
    "Who checks customs paperwork?",
  );
  await button(page, "Live trace").click();
  await expect(drawer).toContainText("Define market → Web search");
  await button(page, "Config").click();
  await expect(question).toHaveValue("Who checks customs paperwork?");
  await question.fill("");
  await button(page, "Done").click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await send("I want to study customs brokers");
  await expect(page.getByText("Which region should we test?")).toBeVisible();
  await page.locator('[data-id="search1"]').click();
  const queries = page.getByLabel(/Search queries/);
  await queries.fill("manual customs checks\nautomated customs clearance");
  await expect(page.locator("#goal")).toBeVisible();
  await expect(page.locator(".source-planner-selection")).toContainText(
    "manual customs checks",
  );
  await expect(page.locator(".card-inspector")).toContainText(
    "Unsaved changes",
  );
  await button(page, "Live trace").click();
  await expect(page.locator(".card-inspector")).toContainText("Not run");
  await button(page, "Config").click();
  await send("UK. Add a qualification rule for manual reviews.");
  const rule = page.locator('[data-id="qualification"]');
  await expect(rule).toContainText("explicit document reviews");
  expect(
    JSON.parse(turns[1].canvas).selectedCard.contract.permission,
  ).toContain("one-run");
  expect(turns[1].history[1].text).toContain("Which region");
  expect(JSON.parse(turns[1].canvas).sources[0].queries[0]).toBe(
    "manual customs checks",
  );
  await page.screenshot({ path: info.outputPath("conversation.png") });
  await button(page, "Undo").click();
  await expect(rule).toHaveCount(0);
  await send("Open my search");
  await expect(queries).toHaveValue(
    "manual customs checks\nautomated customs clearance",
  );
  await expect(page.locator("#goal")).toBeVisible();
  await button(page, "Add card").click();
  await page
    .locator("#card-picker button")
    .filter({ hasText: "Qualification rule" })
    .click();
  await expect(page.locator("#goal")).toBeVisible();
  await send("Remove the qualification step");
  await expect(rule).toHaveCount(0);
  await button(page, "Undo").click();
  await expect(rule).toHaveCount(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator("#goal")).toBeInViewport();
  await page.screenshot({ path: info.outputPath("chat-phone.png") });
  expect(ops).toEqual([
    "index",
    "converse",
    "converse",
    "converse",
    "converse",
  ]);
});
