import { marketPreset, initialPlan } from "./plans";
import type { Collected } from "../../lib/ingest/collect";
import type { Ingest } from "../../lib/ingest/store";

export const hiring = {
  kind: "hiring",
  number: "00123456",
  name: "Northwind (fixture)",
  date: "2025-02-01",
  url: "https://jobs.example.test/opening?id=43",
  quote: "Build integrations with customers in London.",
};

export function savePosting(
  ingest: Ingest,
  titles = ["Forward Deployed Engineer"],
  posting = hiring,
) {
  const config = initialPlan();
  config.name = "Watched roles (fixture)";
  config.brief.thesis = marketPreset("pipey").thesis;
  config.sources = [
    {
      id: "jobs",
      kind: "website",
      seeds: [posting.url],
      depth: 0,
      pages: 1,
      path: "/",
    },
  ];
  const version = ingest.save(
    config,
    ingest.versions().find((v) => v.name === config.name)?.revision ?? 0,
  );
  const run = ingest.start(version, ["jobs"], false, crypto.randomUUID());
  const jobs = titles.map((title) => ({
    "@type": "JobPosting",
    title,
    hiringOrganization: { name: posting.name },
    datePosted: posting.date,
    description: posting.quote,
  }));
  const page: Collected & { fixture: true } = {
    fixture: true,
    kind: "page",
    url: posting.url,
    title: "Careers",
    publisher: "Example",
    dated: null,
    dateBasis: null,
    text: posting.quote,
    raw: Buffer.from(
      '<script type="application/ld+json">' +
        JSON.stringify(jobs) +
        "</script>",
    ),
    receipt: { contentType: "text/html" },
    companies: [],
  };
  ingest.commit(run, 1, "jobs", {
    label: "Fixture",
    detail: {},
    state: { ...ingest.branches(run)[0].state, status: "complete" },
    documents: [page],
  });
  ingest.settle(run, 1);
  return run;
}
