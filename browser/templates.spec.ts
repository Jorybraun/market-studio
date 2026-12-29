import { test, expect } from "@playwright/test";
import { initialPlan, marketPreset } from "../tests/ingest/plans";

test("saved ICP opens an empty manual template ledger without activating outbound", async ({
  page,
  request,
  baseURL,
}, info) => {
  // Reopen a saved manual thesis. A blank workflow has no preset buyer.
  const config = initialPlan();
  config.name = "Manual template review";
  config.brief.thesis = marketPreset("advisory").thesis;
  const saved = await request.post("/api/ingest", {
    headers: { Origin: baseURL! },
    data: { op: "save", config, expected: 0 },
  });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  const version = await saved.json();
  const actions: string[] = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/api/ingest")) {
      const { op, command } = req.postDataJSON();
      actions.push(op === "templates" ? command.action : op);
    }
  });
  await page.goto("/ingest?plan=" + version);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const buyer = page.locator('.react-flow__node[data-id="buyer"]');
  const learning = page.getByText("Email template · manual review");
  const profile = page.getByLabel("Ideal customer profile");
  await expect(profile).toHaveValue(config.brief.thesis.icp);
  await profile.fill("Teams that review a new mandate each week");
  await button("Source map").click();
  await buyer.click();
  await expect(
    page.getByText("Save this ICP to review email templates."),
  ).toBeVisible();
  await expect(learning).toHaveCount(0);
  await button("Done").click();
  await button("Save plan").click();
  await expect(page).not.toHaveURL(new RegExp("plan=" + version + "$"));
  await expect(page).toHaveURL(/plan=\d+/);
  await page.reload();
  await expect(profile).toHaveValue(
    "Teams that review a new mandate each week",
  );
  await button("Source map").click();
  await buyer.click();
  await learning.click();
  await expect(page.getByText(/No manual outcomes yet/)).toBeVisible();
  await expect(page.getByText(/0 verified commercial outcomes/)).toBeVisible();
  await expect(page.getByText(/Adopt as/)).toHaveCount(0);
  await learning.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: info.outputPath("empty-template.png") });
  await page.getByLabel("Subject", { exact: true }).fill("Delivery support");
  await page
    .getByLabel("Body", { exact: true })
    .fill("We help teams with {{need}}.");
  await page.getByLabel("Closing question").fill("Is this relevant?");
  await button("Save template v1").click();
  await expect(page.getByText(/0 qualified replies/)).toBeVisible();
  await page.reload();
  await expect(profile).toHaveValue(
    "Teams that review a new mandate each week",
  );
  await button("Source map").click();
  await buyer.click();
  await learning.click();
  await expect(page.getByText("v1 · Delivery support")).toBeVisible();
  await page.getByText("Record manual outcome").click();
  await expect(
    page.getByLabel(/I checked the real manual send/),
  ).not.toBeChecked();
  await expect(page.getByRole("button", { name: /send|adopt/i })).toHaveCount(
    0,
  );
  await page.getByLabel("Ideal customer profile").fill("Another profile");
  await expect(learning).toHaveCount(0);
  expect(actions.filter((op) => op !== "index")).toEqual([
    "save",
    "view",
    "create",
    "view",
  ]);
});
