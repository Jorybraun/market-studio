import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { BuyerChecks } from "../../app/components/research/BuyerChecks";
import { initialPlan } from "../../lib/ingest/plan";
import type { SavedEmployer } from "../../lib/research/buyer-checks";

const result: SavedEmployer = {
  mode: "saved",
  origin: "fixture",
  version: 9,
  revision: 1,
  url: "https://example.test/opening",
  observed: "2026-12-26T10:00:00Z",
  kind: "posting",
  decision: "hold",
  reason: "Location not established",
};

test("labels the saved hypothesis, not the approver or role as a verified owner", () => {
  const config = initialPlan();
  const version = { id: 9, revision: 1, name: config.name, config };
  const render = () =>
    renderToStaticMarkup(<BuyerChecks result={result} version={version} />);
  expect(render()).toContain("No matching saved hypothesis");
  config.brief.thesis = {
    segment: "Engineering",
    alternative: "Sales",
    rationale: "UK hire",
    icp: "Software",
    buyer: "Team manager",
    approver: "Talent partner",
    trigger: "New role",
    window: "Seven days",
    exclusions: "Pre-sales",
    hold: "Check location",
  };
  const html = render();
  expect(html).toContain("Team manager");
  expect(html).toContain("Talent partner");
  expect(html).toContain("Hiring owner unverified");
  expect(html).toContain("Location not established");
  expect(html).toContain("No current agency permission");
  expect(html).toContain("No outbound proposal");
  expect(html).toContain("two independent, current sources");
  expect(html).toContain("No generic inboxes");
  version.id++;
  expect(render()).not.toContain("Team manager");
  version.id--;
  version.revision++;
  expect(render()).not.toContain("Team manager");
  version.revision--;
  config.revision++;
  expect(render()).not.toContain("Team manager");
});

test("an exclusion stops every channel even without a saved thesis", () => {
  const html = renderToStaticMarkup(
    <BuyerChecks result={{ ...result, decision: "exclude" }} />,
  );
  expect(html).toContain("Stop on every channel");
  expect(html).not.toContain("Verify who owns");
});
