import { expect, it } from "vitest";
import {
  toRecord,
  citationOf,
  pendingSource,
} from "../../app/components/graph-studio/RecordForm";
import { searchInput } from "../../lib/workflow-operations/input-lookup";
import { dataDefinition } from "../../lib/workflow";

it("keeps an empty field unknown, whatever its name", () => {
  const definition = dataDefinition.parse({
    id: "odd",
    name: "Odd",
    fields: [
      { name: "constructor", kind: "text" },
      { name: "tags", kind: "list" },
    ],
  });
  expect(toRecord(definition, { tags: "a\n\nb" })).toEqual({
    constructor: { value: null, evidence: [] },
    tags: { value: ["a", "b"], evidence: [] },
  });
});

const source = {
  source: "Receiving handbook",
  url: "https://POLICY.example/terms",
  observedAt: "2026-05-05",
  quote: "  A second signature\nrequires manager approval.  ",
  attachedTo: "Approval",
};

it("a specialist lookup can cite only the exact supplied passage attached to this field", () => {
  const definition = dataDefinition.parse({
    id: "clause",
    name: "Clause",
    fields: [
      { name: "rule", kind: "text" },
      { name: "other", kind: "text" },
    ],
  });
  const values = { rule: "Approval", other: "Approval reference for staff" };
  const sources = { rule: source };
  expect(pendingSource({ values, sources })).toBe(false);
  const record = toRecord(definition, values, sources);
  expect(
    searchInput([{ key: "row-1", value: record }], {
      query: "approval",
      offset: 0,
    }),
  ).toEqual({
    matches: [
      {
        field: "rule",
        value: "Approval",
        evidence: [
          {
            source: source.source,
            observedAt: source.observedAt,
            quote: source.quote,
            url: "https://policy.example/terms",
          },
        ],
      },
    ],
    next: null,
  });
  for (const rule of ["", "Rejected"]) {
    expect(pendingSource({ values: { ...values, rule }, sources })).toBe(true);
    expect(() => toRecord(definition, { ...values, rule }, sources)).toThrow(
      /pending source/,
    );
  }
});

it("blocks a post or bot URL even on a previously attached field and allows independent evidence", () => {
  const definition = dataDefinition.parse({
    id: "rule",
    name: "Rule",
    fields: [{ name: "rule", kind: "text" }],
  });
  const values = { rule: source.attachedTo };
  for (const patch of [
    { url: "https://www.LinkedIn.com./posts/fixture" },
    { url: "https://chatgpt.com/share/fixture" },
    { source: "https://x.com/posts/fixture", url: null },
  ]) {
    const sources = { rule: { ...source, ...patch } };
    expect(citationOf(sources.rule)).toBeUndefined();
    expect(pendingSource({ values, sources })).toBe(true);
    expect(() => toRecord(definition, values, sources)).toThrow(
      /pending source/,
    );
  }
  const sources = {
    rule: { ...source, url: "https://linkedin.com.example/handbook" },
  };
  expect(pendingSource({ values, sources })).toBe(false);
  expect(toRecord(definition, values, sources)).toMatchObject({
    rule: { evidence: [{ url: sources.rule.url }] },
  });
});

it("does not invent a date or a URL and rejects malformed or incomplete citations", () => {
  expect(citationOf({ ...source, url: null })).toEqual({
    source: source.source,
    quote: source.quote,
    observedAt: source.observedAt,
    url: null,
  });
  for (const patch of [
    { source: " " },
    { observedAt: "" },
    { observedAt: "2026-02-29" },
    { quote: "\n" },
    { quote: "x".repeat(5001) },
    { url: "file:///example" },
    { url: "//www.linkedin.com/posts/fixture" },
    { source: "//x.com/posts/fixture", url: null },
    { url: "not a link" },
    { url: "https://reader@policy.example/terms" },
  ])
    expect(citationOf({ ...source, ...patch })).toBeUndefined();
});
