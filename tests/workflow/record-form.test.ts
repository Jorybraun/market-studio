import { expect, it } from "vitest";
import { toRecord } from "../../app/components/graph-studio/RecordForm";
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
