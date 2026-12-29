import { hiring, savePosting } from "../tests/ingest/watch-fixture";
import {
  preventAcquisition,
  savedHistory,
} from "../tests/ingest/browser-history";
import { test, expect } from "@playwright/test";

test("review, approve and log a manual approach against a saved fixture receipt", async ({
  page,
  request,
  baseURL,
}, info) => {
  if (!baseURL) throw Error("Local browser origin missing");
  const attempts = await preventAcquisition(page);
  const today = new Date().toISOString().slice(0, 10);
  const description =
    "You’ll write integration code and own the rollout with customers.";
  const post = async (data: object) => {
    const result = await request.post("/api/ingest", {
      headers: { Origin: baseURL },
      data,
    });
    expect(result.ok(), await result.text()).toBeTruthy();
    return result.json();
  };
  const { id: run, version } = savedHistory(info, (ingest) => {
    const id = savePosting(ingest, undefined, {
      ...hiring,
      url: "https://jobs.example.test/approach",
      date: today,
      quote: description,
    });
    return ingest.run(id);
  });
  await page.goto("/ingest?run=" + run);
  const employers = page.getByRole("region", {
    name: "Job evidence from this run",
  });
  const approach = employers.locator(".employer-approach");
  const capture = async (step: string) => {
    for (const [size, width, height] of [
      ["desktop", 1440, 1050],
      ["mobile", 390, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      await approach.evaluate((el) => el.scrollIntoView({ block: "start" }));
      await expect
        .poll(() =>
          approach.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        )
        .toBeTruthy();
      await page.screenshot({
        path: info.outputPath(size + "-" + step + ".png"),
        animations: "disabled",
      });
      if (size === "mobile") {
        const focus =
          step === "outcome"
            ? approach.getByRole("status")
            : approach.getByRole("button").first();
        await focus.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await expect(focus).toBeInViewport();
        await page.screenshot({
          path: info.outputPath(size + "-" + step + "-detail.png"),
        });
      }
    }
  };
  await employers.getByText("Buyer and agency checks").click();
  await expect(employers.getByText("Buyer hypothesis")).toBeVisible();
  await employers.getByText("PIPEY approach").click();
  await expect(approach.getByText("Fixture simulation")).toBeVisible();
  await expect(approach).toContainText(description);
  await expect(approach.getByLabel("Offer")).toHaveValue(/free placement/);
  await approach
    .getByLabel("Offer")
    .fill("PIPEY is offering a free placement, with no fee.");
  await approach.getByRole("checkbox").check();
  await approach.getByRole("button", { name: "Save draft" }).click();
  await expect(approach.getByText("Draft saved")).toBeVisible();
  await expect(approach.getByLabel("Sent manually")).toHaveCount(0);
  await capture("draft");
  await approach.getByRole("button", { name: "Approve this draft" }).click();
  await expect(approach.getByText("Copy approved")).toBeVisible();
  await expect(approach.getByText("Hiring owner unverified.")).toBeVisible();
  await approach.getByLabel("Sent manually").fill(today);
  await approach.getByRole("checkbox").check();
  await capture("approved");
  await approach
    .getByRole("button", { name: "Simulate manual send record" })
    .click();
  await expect(approach.getByText("No outcome recorded.")).toBeVisible();
  await approach.getByLabel("Reply or outcome").selectOption("example");
  await approach.getByLabel("Observed on").fill(today);
  await approach.getByRole("checkbox").check();
  await approach.getByRole("button", { name: "Record outcome" }).click();
  await expect(
    approach.getByText("Outcome recorded", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await employers.getByText("PIPEY approach").click();
  await expect(approach.getByRole("status")).toContainText(
    "asks for an example",
  );
  await expect(approach).toContainText("Sent manually · " + today);
  await expect(approach).toContainText("with no fee.");
  await capture("outcome");
  expect(
    await post({ op: "templates", version, command: { action: "view" } }),
  ).toMatchObject({ templates: [], evidence: [], attempts: 0 });
  expect(attempts).toEqual([]);
});
