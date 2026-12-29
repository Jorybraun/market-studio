import { parse } from "csv-parse/sync";
import { expect, test } from "vitest";
import {
  researchCSV,
  researchRows,
} from "../../app/components/graph-studio/research-list";

const context = {
  run: "run-fixture",
  graph: "food-review",
  revision: 3,
  question: "How do orders reach dispatch?",
  review: "needsResearch",
};
const company = {
  accountId: "GB:00000011",
  name: 'Crème, "Fictional" Dairy',
  facts: [],
  counterevidence: [],
  unknowns: [],
};
const passage = {
  url: "https://dairy.example/terms",
  dated: "2026-03-07",
  observedAt: "2026-04-01T09:00:00.000Z",
  excerpt: 'We no longer use paper.\nOrders appear in “Packing”, then "Ready".',
};
function claim(verdict: "supported" | "contradicted") {
  return {
    id: "claim-" + verdict,
    kind: "workflow_step",
    status: verdict,
    value: {
      kind: "workflow_step",
      actor: "Dispatch",
      action: "copy orders by hand",
      input: null,
      output: null,
      tool: null,
      mode: "manual",
    },
    fact: {
      proposal: {
        polarity: verdict === "supported" ? "negated" : "affirmed",
        passage: { excerpt: "Private reader draft" },
      },
    },
    check: { verdict, passage },
  };
}
const supported = claim("supported");
const contradicted = {
  ...claim("contradicted"),
  check: {
    verdict: "contradicted",
    passage: {
      ...passage,
      url: "https://dairy.example/dispatch",
      excerpt: "The tablet imports orders automatically.",
    },
  },
};
const packet = {
  note: "Private reviewer note",
  companies: [
    {
      ...company,
      facts: [supported],
      counterevidence: [contradicted],
      contacts: ["Private contact"],
      decisions: { unrelated: { reason: "Private reason" } },
    },
    {
      ...company,
      name: "Other Dairy",
      accountId: "GB:00000012",
      unknowns: ["No linked document"],
    },
  ],
  held: [
    { accountId: null, name: "Unknown Dairy", reason: "Check identity" },
    { accountId: null, name: "Unknown Dairy", reason: "Check site" },
  ],
};

function exportRows(csv: string) {
  return parse(csv, { bom: true, columns: true }) as Record<string, string>[];
}

test("post and bot leads survive as gaps while only independent company evidence reaches the CSV", () => {
  const lead = (url: string) => ({
    ...supported,
    check: {
      verdict: "supported",
      passage: { ...passage, url, excerpt: "Unverified reply" },
    },
  });
  const leads = [
    lead("https://mobile.twitter.com./example/status/12"),
    lead("https://grok.com/share/sample"),
  ];
  const input = { companies: [{ ...company, facts: leads }], held: [] };
  const first = researchRows(input);
  expect(first[0]).toMatchObject({ status: "unknown", claims: [] });
  expect(first[0].gaps.join(" ")).toContain("independent source");
  const rows = researchRows({
    ...input,
    companies: [{ ...input.companies[0], counterevidence: [contradicted] }],
  });
  expect(rows[0].status).toBe("contradicted");
  expect(rows[0].claims).toHaveLength(1);
  const csv = researchCSV(rows, context);
  expect(csv).toContain(contradicted.check.passage.excerpt);
  expect(csv).not.toContain("Unverified reply");
  expect(csv).not.toContain("example/status");
  expect(researchRows(input)).toEqual(first);
});

test("the research list keeps both verdicts, reader polarity, verifier passages and unresolved rows", () => {
  const rows = researchRows(packet);
  expect(rows.map((r) => r.status)).toEqual([
    "mixed",
    "unknown",
    "held",
    "held",
  ]);
  expect(new Set(rows.map((r) => r.key)).size).toBe(4);
  const [first, other, held] = rows;
  expect(first.claims[0].proposition).toContain("negated");
  expect(first.claims[1].proposition).toContain("affirmed");
  expect(first.claims[1].proposition).toContain("copy orders by hand");
  expect(first.claims[1].quote).toBe(contradicted.check.passage.excerpt);
  expect(other.gaps).toContain("No linked document");
  expect(held).toMatchObject({ accountId: null, gaps: ["Check identity"] });
  expect(JSON.stringify(rows)).not.toContain("Private");
  expect(researchRows({ message: "Other hold" })).toEqual([]);
});

test("invalid evidence becomes a gap without losing unrelated claims", () => {
  const only = (facts: unknown[], counterevidence: unknown[] = []) =>
    researchRows({
      companies: [{ ...company, facts, counterevidence }],
      held: [],
    })[0];
  const invalid = [
    { ...supported, status: "contradicted" },
    { ...supported, check: contradicted.check },
    { ...supported, check: null },
    {
      ...supported,
      check: { ...supported.check, context: { accountId: "GB:00000012" } },
    },
    {
      ...supported,
      check: { ...supported.check, passage: { ...passage, claimId: "other" } },
    },
    { ...supported, fact: { proposal: { polarity: "uncertain" } } },
    { ...supported, value: { kind: "workflow_step" } },
    ...[
      "javascript:alert(1)",
      "https://user:password@dairy.example",
      "bad",
      null,
    ].map((url) => ({
      ...supported,
      check: { verdict: "supported", passage: { ...passage, url } },
    })),
  ];
  for (const bad of invalid) {
    const row = only([bad]);
    expect(row.status).toBe("unknown");
    expect(row.claims).toHaveLength(0);
    expect(row.gaps.length).toBeGreaterThan(0);
    expect(only([bad], [contradicted]).status).toBe("contradicted");
  }
  const undated = only([
    {
      ...supported,
      check: { verdict: "supported", passage: { ...passage, dated: null } },
    },
  ]);
  expect(undated.status).toBe("supported");
  expect(undated.claims[0].dated).toBeNull();
  expect(undated.gaps.join(" ")).toMatch(/date/i);
});

test("CSV preserves a row per company, claim associations, exact identifiers and run context", () => {
  const csv = researchCSV(researchRows(packet), context);
  const rows = exportRows(csv);
  expect(rows).toHaveLength(4);
  expect(rows[0]).toMatchObject({
    Company: company.name,
    "Account ID": company.accountId,
    Status: "mixed",
    "Claim 1 verdict": "supported",
    "Claim 1 verifier passage": passage.excerpt,
    "Claim 1 URL": passage.url,
    "Claim 1 source date": passage.dated,
    "Claim 1 observed at": passage.observedAt,
    "Claim 2 verdict": "contradicted",
    "Claim 2 URL": contradicted.check.passage.url,
    "Claim 2 verifier passage": contradicted.check.passage.excerpt,
    Run: context.run,
    Graph: context.graph,
    Revision: "3",
    Question: context.question,
    Review: context.review,
  });
  expect(rows[0]["Claim 1 proposition"]).toContain("negated");
  expect(rows[2]).toMatchObject({
    Status: "held",
    Gaps: "Check identity",
    "Account ID": "",
  });
  expect(csv).not.toContain("Private");
  expect(exportRows(researchCSV([], context))).toEqual([]);
});

test("CSV labels the original run mode and marks missing historical pins as unknown", () => {
  const rows = researchRows(packet);
  for (const [dataMode, expected] of [
    ["test", "Fictional test data"],
    ["live", "Workspace"],
    ["unknown", "Data mode unknown"],
    [undefined, "Data mode unknown"],
  ] as const) {
    const csv = researchCSV(rows, { ...context, dataMode });
    const [withExample, withoutEvidence] = exportRows(csv);
    expect(withoutEvidence["Data mode"]).toBe(expected);
    expect(withExample["Data mode"]).toBe(
      dataMode === "test"
        ? expected
        : expected + " · includes fixture evidence",
    );
  }
});

test("a recorded fixture source stays marked even on a regular URL in live mode", () => {
  const copy = structuredClone(packet);
  Object.assign(copy.companies[0].facts[0].check.passage, {
    url: "https://dairy.test/terms",
    origin: "fixture",
  });
  copy.companies[0].counterevidence = [];
  const rows = researchRows(copy);
  expect(rows[0].claims[0].fixture).toBe(true);
  const csv = researchCSV(rows, { ...context, dataMode: "live" });
  expect(exportRows(csv)[0]["Data mode"]).toContain(
    "includes fixture evidence",
  );
});

test("CSV neutralises spreadsheet formulas behind whitespace, control and format characters", () => {
  const [row] = researchRows(packet);
  for (const cell of [
    " =1+1",
    "\t+3",
    "\r\n-1",
    "\u200b@SUM(A1)",
    "\u0001=2",
    "＝3",
  ]) {
    const csv = researchCSV(
      [
        {
          ...row,
          name: cell,
          gaps: [cell],
          claims: [{ ...row.claims[0], quote: cell }],
        },
      ],
      { ...context, question: cell },
    );
    const [saved] = exportRows(csv);
    for (const field of [
      "Company",
      "Gaps",
      "Claim 1 verifier passage",
      "Question",
    ])
      expect(saved[field]).toBe("'" + cell);
  }
});
