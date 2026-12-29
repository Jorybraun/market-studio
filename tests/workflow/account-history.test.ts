import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { AccountHistory } from "../../app/components/graph-studio/AccountHistory";
import {
  accountRecords,
  matchesAccount,
  type AccountEntry,
} from "../../app/components/graph-studio/account-history";
import { researchRows } from "../../app/components/graph-studio/research-list";

const company = {
  accountId: "GB:00000019",
  name: "Fictional Dairy",
  facts: [],
  counterevidence: [],
  unknowns: [],
};
const rows = (...ids: string[]) =>
  researchRows({
    companies: ids.map((accountId) => ({ ...company, accountId })),
    held: [],
  });

function entry(
  number: number,
  overrides: Partial<AccountEntry> = {},
): AccountEntry {
  return {
    run: "run-" + number,
    number,
    graph: "dairy",
    revision: number,
    dataMode: "test",
    listName: "Dairies",
    question: "Which suppliers handle packing?",
    rows: rows(company.accountId),
    ...overrides,
  };
}

function packet(verdict: "supported" | "contradicted") {
  const supported = verdict === "supported";
  const claim = {
    id: "packing",
    status: verdict,
    kind: "service_offering",
    value: {
      kind: "service_offering",
      workflow: "Contract packing",
      client: null,
      promisedOutput: null,
    },
    fact: { proposal: { polarity: "affirmed" } },
    check: {
      verdict,
      passage: {
        url: "https://dairy.example/services",
        excerpt: supported ? "We pack on request." : "We stopped packing.",
        dated: supported ? "2026-01-02" : null,
        observedAt: "2026-02-04T08:00:00.000Z",
      },
    },
  };
  return researchRows({
    companies: [
      {
        ...company,
        name: supported ? "Fictional Creamery" : company.name,
        facts: supported ? [claim] : [],
        counterevidence: supported ? [] : [claim],
        unknowns: supported ? [] : ["Volume unknown"],
        decisions: { note: "Private decision" },
      },
    ],
    held: [],
    note: "Private reviewer note",
  });
}

const render = (entries: AccountEntry[]) =>
  renderToStaticMarkup(
    createElement(AccountHistory, { entries, openRun: () => {} }),
  );

test("company history keeps exact registry numbers and never joins names or malformed IDs", () => {
  const exact = ["GB:00000019", "GB:SC000019", "GB:A0000019"];
  const invalid = ["GB:19", "GB:sc000019", "IE:00000019", " GB:00000019", ""];
  const entries = [1, 2].map((n) =>
    entry(n, { rows: rows(...exact, ...invalid) }),
  );
  const records = accountRecords(entries);
  expect(
    records.filter((r) => r.runs === 2).map((r) => r.latest.row.accountId),
  ).toEqual(exact);
  expect(records.filter((r) => r.separate)).toHaveLength(invalid.length * 2);
});

test("held, unresolved and duplicate identities stay isolated from each other and exact matches", () => {
  const held = researchRows({
    companies: [],
    held: [company.accountId, null, null].map((accountId) => ({
      accountId,
      name: company.name,
      reason: "Check the registry",
    })),
  });
  const records = accountRecords([
    entry(1),
    entry(2, { rows: rows(company.accountId, company.accountId) }),
    entry(3, { rows: held }),
    entry(4),
    entry(5, {
      rows: researchRows({ companies: [{ ...company, name: " " }], held: [] }),
    }),
  ]);
  expect(records).toHaveLength(7);
  expect(new Set(records.map((r) => r.key)).size).toBe(7);
  expect(records.filter((r) => r.separate)).toHaveLength(6);
  expect(
    records.find((r) => !r.separate)?.history.map((item) => item.number),
  ).toEqual([4, 1]);
  expect(records.filter((r) => matchesAccount(r, "registry"))).toHaveLength(3);
});

test("company history separates fictional, unpinned and mixed-source records from live runs", () => {
  const records = accountRecords([
    entry(1),
    entry(2, { dataMode: "live" }),
    entry(3, { dataMode: "unknown" }),
    entry(4, { dataMode: "unknown" }),
    entry(5, { dataMode: "live", rows: packet("supported") }),
    entry(6, { dataMode: "live" }),
  ]);
  expect(records.map((r) => r.history.map((item) => item.number))).toEqual([
    [6, 2],
    [5],
    [4],
    [3],
    [1],
  ]);
  expect(records[1].separate).toContain("fixture");
});

test("every list preserves its own name, question, evidence, dates, contradictions and gaps", () => {
  const entries = [
    entry(1, { rows: packet("supported") }),
    entry(2, {
      graph: "packing",
      listName: "Packers",
      question: "Is packing still offered?",
      rows: packet("contradicted"),
    }),
    entry(2, { listName: "Regional suppliers" }),
  ];
  const [record] = accountRecords(entries);
  expect(record).toMatchObject({ runs: 2, supported: 1, contradictions: 1 });
  expect(record.history).toHaveLength(3);
  for (const query of [
    "00000019",
    "creamery",
    "DAIRY",
    "on request",
    "regional",
    "Volume",
  ]) {
    expect(matchesAccount(record, query)).toBe(true);
  }
  expect(matchesAccount(record, "Private")).toBe(false);
  const html = render(entries);
  for (const text of [
    "Fictional test data",
    "Fictional Dairy",
    "Fictional Creamery",
    "Dairies",
    "Packers",
    "Regional suppliers",
    "Is packing still offered?",
    "Open run 1",
    "Open run 2",
    "Revision 1",
    "Revision 2",
    "Supported",
    "Contradicted",
    "We pack on request.",
    "We stopped packing.",
    'href="https://dairy.example/services"',
    "Fixture source",
    "Source dated 2026-01-02",
    "Source date unknown",
    "Observed 2026-02-04",
    "Volume unknown",
  ])
    expect(html).toContain(text);
  expect(html).not.toContain("Private");
  expect(render([])).toContain("Approve a research packet");
});
