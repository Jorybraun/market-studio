import { test, expect } from "@playwright/test";
import { marketPreset } from "../lib/agents/source-planner/markets";
import { initialPlan } from "../lib/ingest/plan";

test("a run's own employers lead its results, apart from the shared watchlist", async ({
  page,
}) => {
  const config = initialPlan();
  config.brief.thesis = marketPreset("pipey").thesis;
  const source = config.sources[0].id;
  const document = {
    id: 31,
    source,
    kind: "page",
    url: "https://northwind.example/careers",
    title: "Careers",
    publisher: "northwind.example",
    dated: null,
    dateBasis: null,
    observed: "2026-12-26T10:00:00Z",
    change: "new",
    hash: "abc",
    origin: "fixture",
    mentions: [],
  };
  const employer = {
    mode: "saved",
    run: 4,
    version: 9,
    revision: config.revision,
    agentId: source,
    document: 31,
    sourceUrl: document.url,
    hash: "abc",
    observed: document.observed,
    origin: "fixture",
    coverage: "complete",
    employer: "Northwind",
    title: "Forward Deployed Engineer",
    url: "https://northwind.example/opening",
    kind: "posting",
    dated: null,
    location: "London",
    decision: "hold",
    reason: "Fixture only — not public evidence",
    excerpt: "Forward Deployed Engineer",
  };
  const contoso = {
    ...employer,
    employer: "Contoso",
    decision: "investigate",
    reason: "Role matches the saved market",
    excerpt: "You will deploy with customers",
  };
  const edited = structuredClone(config);
  edited.revision = config.revision + 1;
  const ops: string[] = [];
  await page.route("**/api/ingest", (route) => {
    const { op, compareVersion } = route.request().postDataJSON();
    ops.push(op);
    if (op === "index")
      return route.fulfill({
        json: {
          versions: [
            { id: 9, name: config.name, revision: config.revision, config },
            {
              id: 10,
              name: config.name,
              revision: edited.revision,
              config: edited,
            },
            { id: 11, name: "Another workflow", revision: 7, config },
          ],
          runs: [
            {
              id: 4,
              version: 9,
              name: config.name,
              revision: config.revision,
              status: "complete",
              epoch: 1,
              created: document.observed,
              documents: 1,
              branches: [],
            },
          ],
          fixture: true,
        },
      });
    if (op === "events") return route.fulfill({ json: [] });
    if (op === "evidence")
      return route.fulfill({
        json: {
          documents: [document],
          companies: [],
          firms: [],
          employers: [employer, contoso],
          ...(compareVersion === 10 && {
            comparison: {
              mode: "replay",
              version: 10,
              revision: edited.revision,
              employers: [employer, contoso].map((row) => ({
                ...row,
                mode: "replay",
                evaluatedVersion: 10,
                ...(row === contoso && {
                  decision: "hold",
                  reason: "Location not stated in the posting",
                }),
              })),
            },
          }),
        },
      });
    if (op === "document")
      return route.fulfill({
        json: { ...document, text: "Careers", raw: "", receipt: null },
      });
    return route.abort();
  });
  await page.goto("/ingest?run=4");
  const found = page.getByRole("region", {
    name: "Job evidence from this run",
  });
  await expect(found.getByText("Research Contoso first")).toBeVisible();
  await expect(found.locator("article").first()).toContainText(
    "Investigate · Contoso",
  );
  await expect(found.getByText("Fixture, not evidence").first()).toBeVisible();
  await found.getByText("Buyer and agency checks").first().click();
  await expect(found.getByText("Buyer hypothesis").first()).toBeVisible();
  await expect(found.getByText("No matching saved hypothesis")).toHaveCount(0);
  await found
    .getByRole("button", { name: "Saved receipt #31" })
    .first()
    .click();
  await expect(page.getByRole("dialog")).toContainText("#31 · Careers");
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await expect(
    page.getByText("Saved watchlist · not workflow results"),
  ).toHaveCount(0);
  const market = found.getByLabel("Compare saved market");
  await expect(market.locator("option")).toHaveText([
    "This run only · v" + config.revision,
    "v" + edited.revision,
  ]);
  await market.selectOption("10");
  await expect(found.getByRole("status")).toContainText(
    "1 of 2 decisions and 1 reasons change under v" + edited.revision,
  );
  await expect(found.locator("article").first()).toContainText(
    "Under v" + edited.revision + ": Investigate → Hold",
  );
  await expect(found.locator("article").first()).toContainText(
    "Location not stated in the posting",
  );
  await expect(found.locator("article").nth(1)).toContainText("unchanged");
  await expect(found.locator("article").first()).toContainText(
    "Investigate · Contoso",
  );
  expect(ops).not.toContain("start");
  expect(ops).not.toContain("save");
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
});
