import { expect, test } from "vitest";
import { readRunInputs } from "../../app/components/graph-studio/run-inputs";
import type { SavedData } from "../../lib/workflow/data";

const data: SavedData[] = [
  {
    revision: 2,
    definition: {
      id: "order",
      name: "Order",
      description: "",
      fields: [{ name: "sku", kind: "text", description: "" }],
    },
  },
  {
    revision: 1,
    definition: {
      id: "order",
      name: "Order",
      description: "",
      fields: [{ name: "cases", kind: "number", description: "" }],
    },
  },
];
const inputs = {
  rows: { type: "Item<data:order@1>[]", required: true },
  sample: { type: "data:order@2", required: false },
};
const citation = {
  source: "Fictional export",
  url: null,
  observedAt: "2026-12-01T12:00:00Z",
  quote: "3 cases",
};
const row = {
  key: "0001",
  value: { cases: { value: 3, evidence: [citation] } },
};
const sample = { sku: { value: "Crème 🍨", evidence: [] } };
const load = (value: unknown) =>
  readRunInputs(JSON.stringify(value), inputs, data);

test("loads pinned records and keyed lists with exact evidence and no missing optionals", () => {
  const empty = {
    key: "0002",
    value: { cases: { value: null, evidence: [] } },
  };
  const batch = { rows: [row, empty], sample };
  expect(load(batch)).toStrictEqual(batch);
  expect(load({ rows: [] })).toStrictEqual({ rows: [] });
  expect(() => load({ rows: [row], sample: row.value })).toThrow(/sample/);
  expect(() => load({ rows: [{ ...row, value: sample }] })).toThrow(/row 1/);
  expect(() => readRunInputs('{"rows":[]}', inputs, [data[0]])).toThrow(
    /order.*revision 1/,
  );
});

test("file inputs cannot cite a social post or bot alongside independent evidence", () => {
  const lead = { ...citation, url: "https://chatgpt.com/share/fixture" };
  const cases = { value: 3, evidence: [citation, lead] };
  expect(() =>
    load({ rows: [row, { key: "0002", value: { cases } }] }),
  ).toThrow(/row 2.*cases.*independent source/);
  expect(() =>
    load({
      rows: [row],
      sample: {
        sku: {
          value: "Mint",
          evidence: [
            { ...lead, url: "https://www.linkedin.com/posts/fixture" },
          ],
        },
      },
    }),
  ).toThrow(/sample.*sku.*independent source/);
  expect(load({ rows: [row], sample })).toEqual({ rows: [row], sample });
});

test("file input citations reject incomplete links and embedded user info without exposing the row", () => {
  for (const url of [
    "//www.linkedin.com/posts/fixture",
    "https://reader@policy.example/terms",
    "file:///example",
  ]) {
    const cases = { value: 3, evidence: [{ ...citation, url }] };
    expect(() =>
      load({ rows: [{ key: "fixture", value: { cases } }] }),
    ).toThrow(/row 1.*cases.*absolute HTTP/);
  }
});

test("requires a raw input object with the exact declared ports", () => {
  for (const invalid of [
    null,
    1,
    [],
    {},
    { Rows: [] },
    { inputs: { rows: [] } },
  ])
    expect(() => load(invalid)).toThrow();
  expect(() => load({ sample })).toThrow(/required input.*rows/);
  expect(() => load({ rows: [], grants: [] })).toThrow(/declared inputs/);
  expect(() => load({ rows: [], constructor: true })).toThrow();
  expect(() => load({ rows: row })).toThrow(/list/);
  expect(() => load({ rows: [], sample: [row] })).toThrow(/sample/);
  expect(() => readRunInputs(" \t\n", inputs, data)).toThrow(/empty/);
  expect(() => readRunInputs('{"rows": [}', inputs, data)).toThrow(/JSON/);
});

test("refuses built-ins, results and nested lists even with empty input lists", () => {
  for (const type of [
    "number",
    "company",
    "Item<company>[]",
    "ItemResult<data:order@1>[]",
    "Item<Item<data:order@1>[]>[]",
    "data:order",
  ]) {
    const ports = { rows: { type, required: true } };
    expect(() => readRunInputs('{"rows":[]}', ports, data)).toThrow(
      /cannot be loaded/,
    );
  }
});

test("reports the row for invalid keys and rejects extra item properties", () => {
  for (const key of ["", "  ", "x".repeat(201), null, 1])
    expect(() => load({ rows: [{ ...row, key }] })).toThrow(/row 1.*key/);
  expect(() => load({ rows: [row, row] })).toThrow(/row 2.*key/);
  expect(() => load({ rows: [{ ...row, status: "complete" }] })).toThrow();
});

test("rejects invalid fields and evidence without coercing or repairing them", () => {
  for (const cases of [
    3,
    { value: 3 },
    { value: "3", evidence: [] },
    { value: null, evidence: [citation] },
    { value: 3, evidence: [], note: "hidden" },
    { value: 3, evidence: [{ ...citation, quote: "" }] },
    { value: 3, evidence: [{ ...citation, url: undefined }] },
    { value: 3, evidence: [{ ...citation, note: "hidden" }] },
  ]) {
    const rows = [{ ...row, value: { cases } }];
    expect(() => load({ rows })).toThrow(/row 1.*cases/);
  }
});

test("never echoes private JSON, property names, keys or values in errors", () => {
  const secret = "sensitive-fixture";
  const item = { ...row, key: secret };
  for (const text of [
    `{"rows": "${secret}" oops}`,
    JSON.stringify({ rows: [], [secret]: true }),
    JSON.stringify({ rows: [item, item] }),
    JSON.stringify({
      rows: [{ ...item, value: { ...row.value, [secret]: 3 } }],
    }),
    JSON.stringify({
      rows: [],
      sample: { sku: { value: [secret], evidence: [] } },
    }),
  ]) {
    expect(() => readRunInputs(text, inputs, data)).toThrow(
      /^(?![\s\S]*sensitive-fixture).+/,
    );
  }
});

test("measures the one-million-byte limit in UTF-8, including surrounding whitespace", () => {
  const batch = { rows: [], sample };
  const json = JSON.stringify(batch);
  const padded =
    json + " ".repeat(1_000_000 - new TextEncoder().encode(json).length);
  expect(readRunInputs(padded, inputs, data)).toEqual(batch);
  expect(() => readRunInputs(padded + " ", inputs, data)).toThrow(/1,000,000/);
  expect(readRunInputs("\uFEFF" + json, inputs, data)).toEqual(batch);
});
