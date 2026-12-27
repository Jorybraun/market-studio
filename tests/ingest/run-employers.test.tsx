import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { RunEmployers } from "../../app/components/research/RunEmployers";
import type { EmployerResult } from "../../lib/ingest/employers";

const row: EmployerResult = {
  mode: "saved",
  run: 4,
  version: 9,
  revision: 2,
  agentId: "careers",
  document: 31,
  sourceUrl: "https://example.test/careers",
  hash: "abc",
  observed: "2026-12-26T10:00:00Z",
  origin: "fixture",
  coverage: "complete",
  employer: "Northwind",
  title: "Forward Deployed Engineer",
  url: "https://example.test/opening",
  kind: "posting",
  dated: null,
  location: "London",
  decision: "hold",
  reason: "Fixture only — not public evidence",
  excerpt: "Forward Deployed Engineer",
};
const render = (employers: EmployerResult[]) =>
  renderToStaticMarkup(<RunEmployers employers={employers} open={() => {}} />);

test("leads with the employer to research and never implies clearance", () => {
  const html = render([
    row,
    {
      ...row,
      employer: "Contoso",
      origin: "live",
      decision: "investigate",
      reason: "Role matches the saved market",
      excerpt: "You will deploy with customers",
    },
    { ...row, employer: "Fabrikam", decision: "exclude" },
  ]);
  expect(html).toContain("Research Contoso first");
  expect(html).toContain("not cleared to approach");
  expect(html.indexOf("Investigate · Contoso")).toBeLessThan(
    html.indexOf("Hold · Northwind"),
  );
  expect(html.indexOf("Hold · Northwind")).toBeLessThan(
    html.indexOf("Excluded · Fabrikam"),
  );
  expect(html).toContain("“You will deploy with customers”");
  expect(html).toContain("Public page");
  expect(html).toContain("Fixture, not evidence");
  expect(html).toContain("Saved receipt #31");
  expect(html).not.toContain("Buyer and agency checks");
});

test("marks every conflicting receipt without recommending the held employer", () => {
  const rows: EmployerResult[] = [
    { ...row, origin: "live", decision: "investigate" },
    { ...row, origin: "live", decision: "exclude", document: 32 },
  ];
  const html = renderToStaticMarkup(
    <RunEmployers employers={rows} mixed={new Set(rows)} open={() => {}} />,
  );
  expect(html).not.toContain("Research Northwind first");
  expect(html.match(/Employer name on hold/g)).toHaveLength(2);
  expect(html).toContain("Saved receipt #31");
  expect(html).toContain("Saved receipt #32");
});

test("search and link leads are board labels, not employers or buyer hypotheses", () => {
  const html = render([
    { ...row, kind: "search", origin: "live" },
    { ...row, kind: "link", origin: "live", employer: "other-board" },
  ]);
  expect(html).toContain("Search lead · Board: Northwind");
  expect(html).toContain("Link lead · Board: other-board");
  expect(html).toContain("Board names do not identify employers");
  expect(html).toContain("Search result · careers · complete · observed");
  expect(html).toContain("Board link · careers · complete · observed");
  expect(html).not.toContain("Public page");
  expect(html).not.toContain("Employers from this run");
  expect(html).not.toContain("Buyer and agency checks");
});

test("keeps a job ID that the saved source carries in its query", () => {
  const html = render([
    {
      ...row,
      kind: "search",
      url: "https://careers.example.test/jobs/",
      sourceUrl: "https://careers.example.test/jobs/?id=123",
    },
  ]);
  expect(html).toContain('href="https://careers.example.test/jobs/?id=123"');
  expect(render([row])).toContain('href="https://example.test/opening"');
});

test("says so when nothing is ready or nothing was found", () => {
  expect(render([row])).toContain("No employer is ready to research");
  expect(render([])).toContain("saved no job postings");
});

test("offers a comparison only when another saved market and a replay exist", () => {
  const market = { id: 10, name: "London", revision: 3, config: {} as never };
  expect(render([row])).not.toContain("Compare saved market");
  const html = renderToStaticMarkup(
    <RunEmployers
      employers={[row]}
      open={() => {}}
      markets={[market]}
      replay={async () => ({ employers: [], replayed: [] })}
    />,
  );
  expect(html).toContain("Compare saved market");
  expect(html).toContain("v3");
  expect(html).toContain("same saved postings");
});
