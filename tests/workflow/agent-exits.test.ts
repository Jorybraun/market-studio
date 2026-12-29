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
