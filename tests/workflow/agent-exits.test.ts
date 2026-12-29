import { expect, test } from "vitest";
import { createOperationCatalog } from "../../lib/workflow-operations";
import { connect, save, workspace } from "./workspace";
import {
  agentHandoffProblems,
  agentGraphProblems,
} from "../../lib/agents/graph-builder/agent-graph";
import { graph, op, port } from "./fixture";

const team = (maxSteps: number, site: string) => {
  const card = (id: string, settings: Record<string, string[] | number>) => ({
    ...op(id, "agent", settings),
    revision: 3,
  });
  return graph(
    "team",
    {},
    { result: port("finding"), unanswered: port("unanswered", false) },
    [
      card("research", {
        tools: ["read-page"],
        maxSteps,
        sites: [site],
        allowedPages: ["https://docs.source.example/faq"],
      }),
      card("review", {}),
    ],
    [
      "research.observed > review.finding",
      "review.result > output.result",
      "review.unanswered > output.unanswered",
    ],
  );
};
test("a graph cannot require two mutually exclusive exits from one agent", () => {
  const g = team(3, "source.example");
  expect(agentHandoffProblems(g)).toEqual([]);
  g.outputs.unanswered.required = true;
  expect(agentHandoffProblems(g)).toContainEqual(
    expect.stringMatching(/output needs mutually exclusive/),
  );
});
test("a tool-only reader needs a reachable source and time to answer", () => {
  expect(agentGraphProblems(team(2, "source.example"))).toEqual([]);
  expect(agentGraphProblems(team(2, "other.example"))).toContainEqual(
    expect.stringMatching(/outside its allowed sites/),
  );
  expect(agentGraphProblems(team(1, "source.example"))).toContainEqual(
    expect.stringMatching(/separate step/),
  );
});

test("a reviewer needs a wired primary, but an independent root and a supplied primary remain valid", () => {
  const g = team(3, "source.example");
  const [reader, reviewer] = g.nodes;
  if (reader.kind !== "operation" || reviewer.kind !== "operation")
    throw Error("Expected agent cards");
  g.inputs = { source: port("finding") };
  reader.config.inputs = [];
  reviewer.config.inputs = [
    { name: "finding", type: "finding", required: false },
    { name: "primary", type: "finding" },
  ];
  const required =
    "review needs at least one connected required evidence input.";
  // A disconnected required input and an unanswered exit are not evidence.
  expect(agentHandoffProblems(g)).toEqual([required]);
  const wire = {
    id: "supply",
    from: { node: "research", port: "unanswered" },
    to: { node: "review", port: "primary" },
  };
  g.edges.push(wire);
  expect(agentHandoffProblems(g)).toEqual([required]);
  wire.from = { node: "input", port: "source" };
  expect(agentHandoffProblems(g)).toEqual([]);
  // Even a root with its own page reader cannot search an optional supply.
  reader.config.inputs = [{ name: "terms", type: "finding", required: false }];
  g.edges.push({
    id: "terms",
    from: { node: "input", port: "source" },
    to: { node: "research", port: "terms" },
  });
  g.inputs.source.required = false;
  expect(agentHandoffProblems(g)).toEqual([]);
  reader.config.maxSteps = 1;
  expect(agentHandoffProblems(g)).toContainEqual(
    expect.stringMatching(/research needs at least one connected required/),
  );
  reader.config.maxSteps = 2;
  reader.revision = 4;
  reader.config.lookups = [{ input: "terms" }];
  expect(agentHandoffProblems(g)).toEqual([
    "research.terms is a lookup input and must be required.",
  ]);
  reader.config.inputs = [{ name: "terms", type: "finding" }];
  expect(agentHandoffProblems(g)).toEqual([]);
});

test("manual wiring refuses simultaneous supplies to one port before a run exists", async () => {
  const session = connect(workspace(), createOperationCatalog());
  const g = team(3, "source.example");
  g.inputs = { one: port("finding"), two: port("finding") };
  for (const name of Object.keys(g.inputs))
    g.edges.push({
      id: name,
      from: { node: "input", port: name },
      to: { node: "review", port: "finding" },
    });
  expect(await session.workflow.check(g)).toContainEqual(
    expect.stringMatching(/review.finding can receive two values/),
  );
  const ref = await save(session, g);
  await expect(
    session.workflow.start({
      ...ref,
      inputs: {},
      event: { id: "test", type: "test" },
    }),
  ).rejects.toThrow(/can receive two values/);
  expect(await session.storage.runs()).toEqual([]);
});
