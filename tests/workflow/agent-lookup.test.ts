import { expect, test } from "vitest";
import { dataDefinition, dataType, listOf } from "../../lib/workflow/data";
import { createOperationCatalog } from "../../lib/workflow-operations";
import {
  bindInputs,
  searchInput,
} from "../../lib/workflow-operations/input-lookup";
const definition = dataDefinition.parse({
  id: "clause",
  name: "Clause",
  fields: [
    { name: "rule", kind: "text" },
    { name: "other", kind: "text" },
  ],
});
const type = dataType(definition.id, 1);
const clause = (value: string) => ({
  value,
  evidence: [
    { source: "Handbook", url: null, observedAt: "2026-05-01", quote: value },
  ],
});
const secret = "Unrelated filing rule";
const binding = {
  name: "find_terms",
  description: "Find a clause in the attached manual",
  input: "terms",
};
const model = "synthetic/editor";
const config = {
  model,
  goal: "What needs a counter signature?",
  prompt: "Find and cite the approval rule.",
  stopConditions: ["No relevant clause."],
  maxSteps: 4,
  spendingLimitCents: 10,
  inputs: [{ name: "terms", type: listOf(type), required: true }],
  outputs: [{ name: "found", type }],
  lookups: [binding],
  tools: [],
};
test("lookup bindings cannot shadow native tools, select built-in records or change old card contracts", () => {
  const catalog = createOperationCatalog();
  const schema = catalog.get("agent@4")!.config;
  for (const name of [
    "answer",
    "unanswered",
    "eve__skill",
    "constructor",
    "read-page",
  ])
    expect(
      schema.safeParse({ ...config, lookups: [{ ...binding, name }] }).success,
    ).toBe(false);
  expect(
    schema.safeParse({ ...config, lookups: [binding, binding] }).success,
  ).toBe(false);
  expect(
    schema.safeParse({ ...config, lookups: [{ ...binding, input: "missing" }] })
      .success,
  ).toBe(false);
  expect(
    schema.safeParse({
      ...config,
      inputs: [{ name: "terms", type: "company" }],
    }).success,
  ).toBe(false);
  expect(schema.safeParse({ ...config, maxSteps: 1 }).success).toBe(false);
  expect(schema.safeParse(config).success).toBe(true);
  expect(catalog.get("agent@3")!.config.safeParse(config).success).toBe(false);
});
test("lookup pages count cited field matches and bound oversized results", () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({
    key: String(i),
    value: { rule: clause("Rule " + i) },
  }));
  expect(searchInput(rows, { query: "rule", offset: 0 }).next).toBe(5);
  expect(searchInput(rows, { query: "rule", offset: 5 }).matches).toHaveLength(
    2,
  );
  expect(
    searchInput(
      { rule: { value: "Rule", evidence: [] } },
      { query: "rule", offset: 0 },
    ).matches,
  ).toEqual([]);
  expect(
    searchInput(
      { rule: { ...clause("Rule"), value: "Rule".repeat(4500) } },
      { query: "rule", offset: 0 },
    ),
  ).toMatchObject({ matches: [], problem: expect.stringContaining("large") });
  rows[5].value.rule.value = "Rule".repeat(4500);
  const page = searchInput(rows, { query: "rule", offset: 0 });
  expect(page.matches).toHaveLength(5);
  expect(page.next).toBe(5);
  expect(searchInput(rows, { query: "rule", offset: 5 })).toMatchObject({
    matches: [],
    next: 6,
  });
  expect(searchInput(rows, { query: "rule", offset: 6 }).matches).toHaveLength(
    1,
  );
});
test("one source cannot reach Eve through a lookup and a duplicate ordinary port", () => {
  const terms = [{ key: "customer", value: { rule: clause(secret) } }];
  expect(() =>
    bindInputs([binding], { terms, duplicate: structuredClone(terms) }),
  ).toThrow(/duplicate connection/);
  expect(() => bindInputs([binding], { terms: [], empty: [] })).not.toThrow();
});
