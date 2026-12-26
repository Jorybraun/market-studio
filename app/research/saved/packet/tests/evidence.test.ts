import { expect, test } from "vitest";
import { workflowEvidence, nextCheck } from "../evidence";
import { mentions } from "../../../../../lib/ingest/extract";
function page(text: string) {
  return {
    id: 2,
    hash: "a".repeat(64),
    text,
    mentions: mentions(text, ["analysts"], ["automated"]),
  };
}
test("links verbatim quotes with Unicode offsets and retains every contrary match", () => {
  const doc = page(
    "🗂\nAnalysts  research each case and check ownership.\r\nWe check 12 companies and score each target.\nOur imports are automated.",
  );
  const quotes = workflowEvidence([doc]);
  expect(quotes.map((q) => q.stance)).toEqual(["for", "context", "against"]);
  for (const q of quotes)
    expect(
      Array.from(doc.text).slice(q.locator.start, q.locator.end).join(""),
    ).toBe(q.excerpt);
  expect(nextCheck(quotes)).toContain("contrary");
});
test("does not infer a workflow from an unrelated system or missing evidence", () => {
  const quotes = workflowEvidence([
    page("Our software platform supports all browsers."),
  ]);
  expect(quotes).toEqual([]);
  expect(nextCheck(quotes)).toContain("first-party");
});
test("rejects missing quotes and prefers specific steps to marketing copy", () => {
  const doc = page(
    "Analysts research each case. We find 20 businesses. We check 20 businesses, find owners and score fit.",
  );
  expect(workflowEvidence([doc]).at(1)?.excerpt).toContain("score fit");
  expect(() => workflowEvidence([{ ...doc, text: "changed" }])).toThrow(
    "Missing excerpt",
  );
});
