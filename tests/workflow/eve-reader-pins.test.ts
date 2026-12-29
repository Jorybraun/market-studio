import { expect, it } from "vitest";
import { researchBindingProblems } from "../../lib/agents/graph-builder/market-catalogue";
import { createResearchModels } from "../../lib/agents/workflow-models/research";
import { researchModelRefs } from "../../lib/workflow-operations/models";
import { researchModelKey } from "../../lib/workflow-operations/dependencies";
import { graph, op } from "./fixture";

it("checks registered model roles and aliases without executing a reader", () => {
  const kind = "workflow_step";
  const key = (name: string) => researchModelKey(name, kind);
  const researchModels = createResearchModels({});
  const { reader, verifier } = researchModelRefs;
  const problems = (reader: string, verifier: string) =>
    researchBindingProblems(
      { researchModels },
      graph(
        "check",
        {},
        {},
        [op("read", "read-facts", { reader, verifier, kind })],
        [],
      ),
    );
  expect(problems(reader, verifier)).toEqual([]);
  expect(problems(verifier, reader)).toHaveLength(2);
  expect(problems("missing", verifier)).toHaveLength(1);
  const check = researchModels.get(key(verifier))!;
  researchModels.set(key("alias"), check);
  expect(problems(reader, "alias")).toEqual([]);
  researchModels.set(key("alias"), researchModels.get(key(reader))!);
  expect(problems(reader, "alias")).toEqual([
    expect.stringContaining("pinned verifier"),
  ]);
});
