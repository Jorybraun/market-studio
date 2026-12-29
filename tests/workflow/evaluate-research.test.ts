import { expect, test } from "vitest";
import {
  evaluateResearch,
  planResearchEval,
} from "../../lib/mcp/evaluate-research";
import type { Hold } from "../../lib/workflow";
import { toJson } from "../../lib/workflow/json";
import { buildPacket } from "../../lib/workflow-operations/packet";
import {
  digest,
  market,
  portTypes,
  sealCohort,
  type Claim,
  type Company,
} from "../../lib/workflow-operations/values";

const kind = "service_offering";
const at = "2026-01-01T00:00:00.000Z";
const id = (i: number) => "GB:" + String(i).padStart(8, "0");
const label = (i: number, expected = "supported") => ({
  accountId: id(i),
  expected,
});
const args = { run: "run-1", kind, labels: [label(1)] };

function company(i: number, ...statuses: Claim["status"][]): Company {
  return {
    accountId: id(i),
    row: { company_name: "Private name" },
    identity: "register",
    documents: [],
    reason: "Private rationale",
    observations: [],
    sources: [],
    decisions: {},
    claims: statuses.map((status, n) => ({
      id: digest([i, n]),
      kind,
      documentId: n + 1,
      cutoffAt: at,
      focus: null,
      reader: "reader",
      verifier: "verifier",
      status,
      value: {
        kind,
        workflow: "Private value",
        client: null,
        promisedOutput: null,
      },
      fact: { excerpt: "Private source" },
      check: { verdict: status },
    })),
  };
}

function result(...members: Company[]) {
  const cohort = sealCohort({
    input: digest("input"),
    market: market.parse({
      name: "Market",
      question: "Which services?",
      jurisdiction: "GB",
      industries: ["70229"],
    }),
    rules: [],
    members,
    excluded: [],
    coverage: [],
    held: [
      {
        accountId: id(8),
        name: "Private",
        verdict: "unknown",
        rule: null,
        reason: "Private",
        evidence: digest("held"),
      },
    ],
  });
  const note = "Private note";
  const run = {
    id: args.run,
    graph: "plan",
    revision: 2,
    status: "complete" as const,
    outputs: {
      renamed: toJson(buildPacket(cohort, note)),
      other: { comparison: true },
    },
  };
  const hold: Hold = {
    run: run.id,
    id: "hold",
    path: ["review"],
    kind: "wait",
    subject: "Review",
    reason: "Review",
    choices: ["approved", "needsResearch", "rejected"],
    payload: toJson(buildPacket(cohort, "")),
    decision: { choice: "needsResearch", note, by: "Private reviewer", at },
  };
  return { run, hold };
}

test("a worksheet cannot use a missing cohort or a different review payload", async () => {
  const { run, hold } = result(company(1, "supported"));
  const input = { run: run.id, kind };
  await expect(
    planResearchEval(run, [hold], [], undefined, input),
  ).rejects.toThrow("complete cohort");
  await expect(
    planResearchEval(run, [{ ...hold, payload: {} }], [], undefined, input),
  ).rejects.toThrow("matching recorded packet");
});

test("scores one verdict per labelled company and separates omissions from contrary evidence", () => {
  const { run, hold } = result(
    company(1, "supported", "supported"),
    company(2, "contradicted"),
    company(3, "supported", "contradicted"),
    company(4, "not observed"),
    company(5, "supported"),
    company(6, "supported"),
    company(9, "supported"),
  );
  const report = evaluateResearch(run, [hold], {
    ...args,
    labels: [
      label(1),
      label(2),
      label(3),
      label(4),
      label(5, "contradicted"),
      label(6, "unknown"),
      label(7),
      label(8),
    ],
  });
  expect(report).toMatchObject({
    dataMode: "unknown",
    review: "needsResearch",
    graph: "plan",
    revision: 2,
    kind,
    coverage: {
      labelled: 8,
      supported: 3,
      contradicted: 1,
      conflicting: 1,
      unknown: 1,
      missing: 2,
      expectedUnknown: 1,
      visible: 7,
      held: 1,
      unlabelled: 1,
    },
    precision: { numerator: 1, denominator: 2, value: 0.5 },
    recall: { numerator: 1, denominator: 6, value: 1 / 6 },
    wrongIds: [id(2), id(5)],
    missingIds: [id(7), id(8)],
    unlabelledIds: [id(9)],
  });
  expect(report.differences.slice(-2)).toMatchObject([
    { accountId: id(7), reason: "Absent from the packet" },
    { accountId: id(8), reason: "Held outside the cohort" },
  ]);
  expect(JSON.stringify(report)).not.toContain("Private");
});

test("other claim kinds and unavailable sources stay unknown with null scores for empty denominators", () => {
  const { run, hold } = result(
    company(1, "supported"),
    company(2, "source unavailable"),
  );
  const report = evaluateResearch(run, [hold], {
    ...args,
    kind: "work_volume",
    labels: [label(1, "contradicted"), label(2, "unknown")],
  });
  expect(report).toMatchObject({
    coverage: { unknown: 2, contradicted: 0 },
    precision: { denominator: 0, value: null },
    recall: { denominator: 0, value: null },
    wrongIds: [],
  });
});

test("a run pin cannot promote a fixture citation or combine it with live claims", () => {
  const manifest = {
    graphs: {},
    operations: {},
    dependencies: { data: "live" },
  };
  const local = company(1, "supported");
  local.claims[0].check = {
    verdict: "supported",
    passage: { origin: "live", url: "https://company.example/about" },
  };
  const live = company(2, "contradicted");
  live.claims[0].check = {
    verdict: "contradicted",
    passage: { origin: "live", url: "https://company.invalid/operations" },
  };
  function evaluate(...companies: Company[]) {
    const { run, hold } = result(...companies);
    return evaluateResearch({ ...run, manifest }, [hold], args);
  }
  expect(evaluate(local).dataMode).toBe("test");
  expect(evaluate(live).dataMode).toBe("live");
  expect(evaluate(company(1, "supported")).dataMode).toBe("unknown");
  expect(() => evaluate(local, live)).toThrow("Mixed evidence origins");
  expect(() => evaluate(company(1, "supported"), live)).toThrow(
    "Mixed evidence origins",
  );
  live.claims[0].fact = { evidence: { origin: "fixture" } };
  expect(() => evaluate(live)).toThrow("Mixed evidence origins");
});

test("rejects overrides, duplicate labels and invalid inputs", () => {
  const { run, hold } = result(company(1, "supported"));
  for (const change of [
    { run: "other" },
    { packet: run.outputs.renamed },
    { kind: "other" },
    { labels: [] },
    { labels: [label(1), label(1, "unknown")] },
    { labels: [label(1, "probably")] },
    { labels: [{ accountId: "Private name", expected: "supported" }] },
  ])
    expect(() =>
      evaluateResearch(run, [hold], { ...args, ...change }),
    ).toThrow();
});

test("requires one complete packet and a unique matching recorded review", () => {
  const { run, hold } = result(company(1, "supported"));
  expect(() =>
    evaluateResearch({ ...run, status: "held" }, [hold], args),
  ).toThrow(/complete/);
  for (const outputs of [
    null,
    { ...run.outputs, duplicate: run.outputs.renamed },
  ])
    expect(() => evaluateResearch({ ...run, outputs }, [hold], args)).toThrow(
      /exactly one/,
    );
  for (const holds of [
    [],
    [hold, hold],
    [{ ...hold, run: "other" }],
    [{ ...hold, decision: null }],
    [{ ...hold, decision: { ...hold.decision!, by: "timer" } }],
    [{ ...hold, decision: { ...hold.decision!, note: "Different note" } }],
    [result(company(2, "supported")).hold],
  ])
    expect(() => evaluateResearch(run, holds, args)).toThrow(/review/);
});

test("rejects an altered packet without returning its contents", () => {
  const { run, hold } = result(company(1, "supported"));
  const packet = portTypes.packet.parse(run.outputs.renamed);
  const outputs = { renamed: toJson({ ...packet, id: digest("altered") }) };
  expect(() => evaluateResearch({ ...run, outputs }, [hold], args)).toThrow(
    "Invalid research packet digest",
  );
});

test("rejects duplicate or simultaneously held accounts and claims without a matching check", () => {
  const unchecked = company(1, "supported");
  unchecked.claims[0].check = null;
  for (const { run, hold } of [
    result(company(1), company(1)),
    result(company(8)),
    result(unchecked),
  ])
    expect(() => evaluateResearch(run, [hold], args)).toThrow(
      /Ambiguous|inconsistent/,
    );
});
