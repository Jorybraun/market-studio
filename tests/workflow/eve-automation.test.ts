import { mockModel } from "eve/evals";
import { expect, it } from "vitest";
import type { Proposal } from "../../app/components/graph-studio/model";
import { dataDefinition, dataType } from "../../lib/workflow/data";
import { handle } from "../../lib/workflow-api";
import { createOperationCatalog } from "../../lib/workflow-operations";
import { graph } from "./fixture";
import { connect, save, summary, workspace } from "./workspace";

// The model replies live only in this test. The Studio planner has no
// booking-specific tool, operation, classifier or template.
it("Eve builds an event automation that routes capacity exceptions without any market or research step", async () => {
  const request = dataDefinition.parse({
    id: "booking",
    name: "Room request",
    fields: ["seats", "capacity"].map((name) => ({ name, kind: "number" })),
  });
  const type = dataType(request.id, 1);
  const event = "Room requested";
  const exits = ["fits", "review"];
  const wire = (node: string, port: string, to: string, input: string) => ({
    type: "connect",
    edge: {
      id: "wire-" + port,
      from: { node, port },
      to: { node: to, port: input },
    },
  });
  const operation = (id: string, title: string, config: object) => ({
    type: "addNode",
    node: { id, title, kind: "operation", operation: id, revision: 1, config },
  });
  const changes = [
    { type: "rename", name: "Room capacity" },
    {
      type: "setPorts",
      inputs: {},
      outputs: Object.fromEntries(
        exits.map((name) => [name, { type, required: false }]),
      ),
    },
    operation("event", "Receive request", { event, data: type }),
    operation("function", "Check capacity", {
      inputs: [{ name: "room", type, required: true }],
      outputs: exits.map((name) => ({ name, type })),
      code: "const {seats, capacity} = input.room; const ok = seats.value != null && capacity.value != null && seats.value <= capacity.value; return {output: ok ? 'fits' : 'review', value: input.room};",
    }),
    wire("event", "data", "function", "room"),
    ...exits.map((name) => wire("function", name, "output", name)),
  ];
  const calls: string[] = [];
  const call = (name: string, input: Record<string, unknown>) => {
    calls.push(name);
    return { toolCalls: [{ name, input }] };
  };
  const models = {
    missing: [],
    graphBuilderModel: () =>
      mockModel(({ toolResults }) => {
        switch (toolResults.length) {
          case 0:
            return call("inspect_workflow", {});
          case 1:
            return call("list_capabilities", {});
          case 2:
            return call("inspect_operations", {
              steps: ["event", "function"].map((operation) => ({
                operation,
                revision: 1,
              })),
            });
          case 3:
            return call("validate_workflow", {
              summary: "Check the requested seats against capacity",
              assumptions: ["Unknowns need review."],
              subgraphs: [],
              data: [request],
              changes,
            });
          default: {
            const result = toolResults.at(-1)?.output as { draft?: string };
            if (!result.draft) throw Error(JSON.stringify(result));
            return call("propose_workflow", { draft: result.draft });
          }
        }
      }),
  };
  const file = workspace();
  const planner = connect(file, createOperationCatalog({}));
  const proposal = (await handle(
    {
      ...planner,
      catalog: createOperationCatalog({}),
      dependencies: {},
      models,
    },
    {
      op: "propose",
      layout: {},
      definition: graph("room", {}, {}, [], []),
      goal: "When a room is requested, check whether the seats fit. Flag oversized or incomplete requests.",
      workspace: crypto.randomUUID(),
    },
    new AbortController().signal,
  )) as Proposal;
  expect(calls).toEqual([
    "inspect_workflow",
    "list_capabilities",
    "inspect_operations",
    "validate_workflow",
    "propose_workflow",
  ]);
  expect(proposal.marketReview).toBeUndefined();
  expect(await planner.storage.graphs()).toHaveLength(0);
  expect(await planner.storage.allData()).toHaveLength(0);
  const [data] = proposal.proposal.data;
  await planner.storage.saveData(data, 0);
  const catalog = createOperationCatalog({
    findData: (id, rev) => planner.storage.data(id, rev),
  });
  const executor = connect(file, catalog);
  const ref = await save(executor, proposal.preview);
  for (const seats of [10, 11, null]) {
    const field = (value: number | null) => ({ value, evidence: [] });
    const payload = { seats: field(seats), capacity: field(10) };
    const run = await executor.workflow.start({
      ...ref,
      inputs: {},
      grants: [],
      asOf: "2026-01-02T03:04:05.000Z",
      seed: "room",
      event: { id: "room-" + seats, type: event, payload },
    });
    await executor.drain();
    expect(await summary(executor, run.id)).toMatchObject({
      status: "complete",
      outputs: { [seats === 10 ? "fits" : "review"]: payload },
    });
    expect(await connect(file, catalog).workflow.replay(run.id)).toMatchObject({
      status: "same",
    });
  }
  expect(calls).toHaveLength(5);
});
