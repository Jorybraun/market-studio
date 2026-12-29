import { initialPlan } from "../tests/ingest/plans";
import { expect, test } from "@playwright/test";
import { open } from "../lib/ingest/collect";
import { type IngestRun } from "../lib/ingest/plan";

test("empty saved run keeps coverage gaps and an unknown ICP, never a TAM of zero", async ({
  page,
}) => {
  const config = initialPlan();
  const source = config.sources[0];
  const run: IngestRun = {
    id: 8,
    version: 3,
    name: config.name,
    revision: config.revision,
    status: "failed",
    epoch: 1,
    created: "2026-01-01T00:00:00Z",
    documents: 0,
    branches: [
      {
        run: 8,
        source: source.id,
        requests: 1,
        state: { ...open(source), status: "failed" },
      },
    ],
  };
  const calls: string[] = [];
  await page.route("**/api/ingest", (route) => {
    const { op } = route.request().postDataJSON();
    calls.push(op);
    if (op === "index")
      return route.fulfill({
        json: {
          versions: [
            { id: run.version, name: run.name, revision: run.revision, config },
          ],
          runs: [run],
          fixture: true,
        },
      });
    if (op === "events") return route.fulfill({ json: [] });
    if (op === "evidence")
      return route.fulfill({
        json: { documents: [], firms: [], companies: [] },
      });
    return route.abort();
  });
  await page.goto("/ingest?run=8");
  const summary = page.getByRole("region", { name: "Market coverage" });
  await expect(summary).toContainText("TAM · Not sized");
  await expect(summary).toContainText("0 of 1 sources complete");
  await expect(summary).toContainText("ICP unknown");
  await summary
    .getByRole("button", { name: "Scope and count details" })
    .click();
  await expect(summary).toContainText(config.brief.question);
  await expect(summary).toContainText(source.id + ": failed");
  expect(new Set(calls)).toEqual(new Set(["index", "evidence", "events"]));
});
