import { createServer } from "node:http";
import { test, expect } from "@playwright/test";
import { marketPreset } from "../lib/agents/source-planner/markets";
import { initialPlan } from "../lib/ingest/plan";

test("review, approve and log a manual approach against a saved fixture receipt", async ({
  page,
  request,
  baseURL,
}, info) => {
  const origin = process.env.STUDIO_FIXTURE_ORIGIN;
  test.skip(!origin, "Requires loopback acquisition fixture");
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !baseURL)
    throw Error("Expected loopback");
  const today = new Date().toISOString().slice(0, 10);
  const description =
    "You’ll write integration code and own the rollout with customers.";
  const server = createServer((req, res) => {
    if (req.url === "/robots.txt")
      return res
        .writeHead(200, { "Content-Type": "text/plain" })
        .end("User-agent: *\nAllow: /\n");
    res.writeHead(200, { "Content-Type": "text/html" }).end(
      "<title>Northwind careers</title><p>" +
        description +
        '</p><script type="application/ld+json">' +
        JSON.stringify({
          "@type": "JobPosting",
          title: "Forward Deployed Engineer",
          hiringOrganization: { name: "Northwind" },
          jobLocation: {
            address: { addressLocality: "London", addressCountry: "GB" },
          },
          datePosted: today,
          description,
        }) +
        "</script>",
    );
  });
  const post = async (data: object) => {
    const result = await request.post("/api/ingest", {
      headers: { Origin: baseURL },
      data,
    });
    expect(result.ok(), await result.text()).toBeTruthy();
    return result.json();
  };
  const pipey = marketPreset("pipey");
  const config = initialPlan();
  config.name = "PIPEY · London hires (fixture)";
  config.brief = {
    ...config.brief,
    question: pipey.goal,
    thesis: pipey.thesis,
    clues: pipey.proposal.clues,
    against: [pipey.proposal.against],
  };
  config.sources = [
    {
      kind: "website",
      id: "careers",
      path: "/",
      depth: 0,
      pages: 1,
      seeds: [origin + "/careers"],
    },
  ];
  const index = await post({ op: "index" });
  expect(index.fixture).toBe(true);
  const expected =
    index.versions.find((v: { name: string }) => v.name === config.name)
      ?.revision ?? 0;
  const version = await post({ op: "save", config, expected });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(new URL(origin).port), "127.0.0.1", resolve);
  });
  let run: number;
  try {
    run = await post({
      op: "start",
      version,
      allowed: ["careers"],
      step: false,
      nonce: crypto.randomUUID(),
    });
    await expect
      .poll(async () => (await post({ op: "index" })).runs[0].status)
      .toMatch(/^(complete|partial)$/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  // The source is offline for the entire inspector journey.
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
});
