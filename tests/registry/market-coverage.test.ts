import { expect, it } from "vitest";
import type { EmployerResult } from "../../lib/ingest/employers";
import { marketCoverage } from "../../lib/registry/market-coverage";
import { fixture } from "./fixture";

function saved() {
  const { ingest, document, version, run: id } = fixture();
  document("00123456", "First record");
  document("00123456", "Repeat record");
  document("SC123456", "Same name, another company");
  document("00123456", "Printed number", "web");
  document("00000001", "Untrusted number", "web", id, { basis: "register" });
  document("00000002", "Fixture");
  const run = ingest.runs()[0];
  const plan = ingest.version(version);
  plan.brief.thesis = {
    segment: "Engineering firms",
    icp: "Deployment work",
    exclusions: "Sales",
    alternative: "Manufacturing",
    rationale: "Hiring evidence",
    buyer: "Manager",
    approver: "Director",
    trigger: "New role",
    window: "Seven days",
    hold: "Missing evidence",
  };
  const documents = ingest.documents(id);
  for (const doc of documents.slice(0, -1)) doc.origin = "live";
  const doc = documents[3];
  const result: EmployerResult = {
    employer: "Alder Search",
    mode: "saved",
    run: id,
    version,
    revision: run.revision,
    agentId: doc.source,
    document: doc.id,
    sourceUrl: doc.url,
    observed: doc.observed,
    hash: doc.hash,
    origin: "live",
    coverage: "complete",
    kind: "posting",
    title: "Engineer",
    location: "London",
    url: doc.url,
    dated: null,
    decision: "investigate",
    reason: "Supporting posting",
    excerpt: "Deployment work",
  };
  run.branches.find((b) => b.source === doc.source)!.state.status = "complete";
  const summarize = (...employers: EmployerResult[]) =>
    marketCoverage(run, plan, {
      documents,
      companies: ingest.companies(id),
      employers,
    });
  return { result, summarize, plan };
}

it("counts exact registry identities once, never treating sites, labels or fixture rows as accounts", () => {
  const { result, summarize } = saved();
  const summary = summarize(result);
  expect([...summary.accounts]).toEqual(["GB:00123456", "GB:SC123456"]);
  expect(summary.unresolvedNumbers).toBe(2);
  expect(summary.fixtures).toBe(1);
  expect(summary.labels).toHaveLength(1);
});

it("partitions names across matches, exclusions and holds, abstaining on conflicting roles", () => {
  const { result, summarize } = saved();
  const summary = summarize(
    result,
    { ...result, employer: "  ALDER   search ", title: "Senior engineer" },
    { ...result, employer: "Pine", decision: "exclude" },
    { ...result, employer: "Elm", decision: "hold" },
    { ...result, employer: "Birch" },
    { ...result, employer: "Birch", decision: "exclude" },
  );
  expect(summary.counts).toEqual({ investigate: 1, exclude: 1, hold: 2 });
  expect(summary.labels).toHaveLength(4);
  expect(summary.labels.at(-1)).toMatchObject({
    decision: "hold",
    mixed: true,
  });
});

it("does not count board slugs or let a duplicate lead override a screened posting", () => {
  const { result, summarize } = saved();
  const summary = summarize(
    result,
    { ...result, kind: "search", employer: "alder-search", decision: "hold" },
    { ...result, kind: "link", decision: "hold" },
  );
  expect(summary.leads).toBe(2);
  expect(summary.labels).toHaveLength(1);
  expect(summary.counts).toEqual({ investigate: 1, exclude: 0, hold: 0 });
});

it("rejects cross-run, stale, fixture and untraceable results and does not infer a missing ICP", () => {
  const { result, summarize, plan } = saved();
  const invalid: Partial<EmployerResult>[] = [
    { run: 99 },
    { version: 99 },
    { revision: 99 },
    { agentId: "registry1" },
    { origin: "fixture" },
    { document: 99 },
    { hash: "other" },
    { observed: "older" },
    { coverage: "failed" },
    { sourceUrl: "https://other.example" },
  ];
  expect(
    summarize(...invalid.map((fields) => ({ ...result, ...fields }))),
  ).toMatchObject({ labels: [], skipped: invalid.length });
  const replay = { ...result, mode: "replay", evaluatedVersion: 2 };
  expect(summarize(result, replay as EmployerResult)).toMatchObject({
    counts: { investigate: 1, hold: 0, exclude: 0 },
    skipped: 1,
  });
  delete plan.brief.thesis;
  expect(summarize(result).labels).toEqual([]);
});
