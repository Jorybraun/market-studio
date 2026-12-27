import { test, expect } from "@playwright/test";

test("saved workflow opens employer research without polling and retains a valid return link", async ({
  page,
}) => {
  const calls: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().endsWith("/research/saved/packet"))
      calls.push(req.postDataJSON().op);
  });
  await page.goto("/research/saved?boards&plan=42");
  await expect(
    page.getByRole("link", { name: "Return to workflow" }),
  ).toHaveAttribute("href", "/ingest?plan=42");
  await expect(
    page.getByRole("button", { name: "Read five Ashby boards" }),
  ).toBeEnabled();
  expect(calls).toContain("boardIndex");
  expect(calls).not.toContain("boardPoll");
  await page.goto("/research/saved?boards&plan=42x");
  await expect(page.getByRole("link", { name: "Workspace" })).toHaveAttribute(
    "href",
    "/ingest",
  );
});
