import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mockModel } from "eve/evals";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";
import { digest, type Proposal } from "../../app/components/graph-studio/model";
import { graphProposal } from "../../lib/agents/graph-builder/proposal";
import { createMcpServer } from "../../lib/mcp/server";
import { defaultDashboard } from "../../lib/workflow/dashboard";
import { createOperationCatalog } from "../../lib/workflow-operations";
import { body, graph, op, port } from "./fixture";
import { connect, workspace } from "./workspace";

const marker = "run-11111111-1111-1111-1111-111111111111";
const definition = graph("work", {}, {}, [], []);
definition.dashboard = {
  ...defaultDashboard,
  snapshot: { mode: "test", runs: [marker] },
};
const child = graph(
  "market",
  {},
  { scope: port("market") },
  [
    op("target", "define-market", {
      name: "Collections",
      industries: ["91020"],
      jurisdiction: "GB",
      question: "Who signs the intake record?",
    }),
  ],
  ["target.market > output.scope"],
);
const patch = graphProposal.parse({
  summary: "Study museum intake",
  assumptions: ["SIC 91020 may include museums with collections on loan."],
  subgraphs: [child],
  changes: [
    { type: "addNode", node: body("scope", "subgraph", child.id) },
    { type: "setPorts", inputs: {}, outputs: child.outputs },
    {
      type: "connect",
      edge: {
        id: "result",
        from: { node: "scope", port: "scope" },
        to: { node: "output", port: "scope" },
      },
    },
  ],
});
const prior = { baseDigest: digest(definition), proposal: patch };
const goal = "Check who reconciles failed imports instead.";
const call = (name: string, input: Record<string, unknown>) => ({
  toolCalls: [{ name, input }],
});

afterEach(() => vi.unstubAllEnvs());

async function setup(
  skip: "inspection" | "lookup" | "batch" | "batchLookup" | "none" = "none",
) {
  vi.stubEnv("STUDIO_TEST_DATA", "1");
  const catalog = createOperationCatalog();
  const session = connect(workspace(), catalog);
  const views: string[] = [];
  const graphBuilderModel = vi.fn(() =>
    mockModel(({ toolResults, lastUserMessage }) => {
      views.push(JSON.stringify({ toolResults, lastUserMessage }));
      const request = JSON.parse(lastUserMessage!);
      const last = toolResults.at(-1);
      if (skip === "batch" && !last)
        return {
          toolCalls: [
            { name: "inspect_workflow", input: { previous: true } },
            { name: "lookup_industries", input: { terms: ["91020"] } },
            { name: "validate_workflow", input: patch },
          ],
        };
      if (skip === "batchLookup" && last?.name === "inspect_workflow")
        return {
          toolCalls: [
            { name: "lookup_industries", input: { terms: ["91020"] } },
            { name: "validate_workflow", input: patch },
          ],
        };
      if (last?.name === "validate_workflow") {
        const result = last.output as { draft?: string };
        return result.draft
          ? call("propose_workflow", { draft: result.draft })
          : "Stop";
      }
      if (request.revising && !last && skip !== "inspection")
        return call("inspect_workflow", { previous: true });
      if (request.selected && toolResults.length === 1)
        return call("inspect_workflow", { node: request.selected });
      if (last?.name !== "lookup_industries" && skip !== "lookup")
        return call("lookup_industries", { terms: ["91020"] });
      const read = toolResults.find((t) => t.name === "inspect_workflow");
      const next = graphProposal.parse(read ? read.output : patch);
      const card = next.subgraphs[0].nodes[0];
      if (read && card.kind === "operation")
        card.config.question = request.goal;
      return call("validate_workflow", next);
    }),
  );
  const mcp = createMcpServer(
    {
      ...session,
      catalog,
      dependencies: {},
      models: { missing: [], graphBuilderModel },
    },
    new AbortController().signal,
  );
  const client = new Client({ name: "revision-test", version: "1" });
  const [near, far] = InMemoryTransport.createLinkedPair();
  await mcp.connect(far);
  await client.connect(near);
  onTestFinished(async () => {
    await client.close();
    await mcp.close();
  });
  async function ask(previous?: unknown, selected?: string) {
    const result = await client.callTool({
      name: "ask_eve",
      arguments: {
        definition,
        goal: previous ? goal : "Study museum intake",
        selected,
        ...(previous ? { previous } : {}),
      },
    });
    const [{ text }] = z
      .array(z.object({ text: z.string() }))
      .parse(result.content);
    if (result.isError) throw Error(text);
    return JSON.parse(text) as Proposal;
  }
  return { ask, graphBuilderModel, views, storage: session.storage };
}

it("MCP revises a nested card through Eve before applying, without disclosing dashboard pins or saving work", async () => {
  const { ask, views, storage } = await setup();
  const first = await ask();
  const next = await ask({
    baseDigest: first.baseDigest,
    proposal: first.proposal,
  });
  expect(first.proposal).toEqual(patch);
  expect(next.preview).toEqual(first.preview);
  expect(next.proposal.subgraphs[0].nodes[0]).toMatchObject({
    config: { question: goal, industries: ["91020"] },
  });
  expect(views.join(" ")).toContain("Who signs the intake record?");
  expect(views.join(" ")).not.toContain(marker);
  expect(next.preview.dashboard?.snapshot?.runs).toEqual([marker]);
  expect(await storage.graphs()).toEqual([]);
  expect(await storage.runs()).toEqual([]);
});

it("a stale, malformed, oversized or snapshot-bearing previous patch is refused before model dispatch", async () => {
  const { ask, graphBuilderModel } = await setup();
  await expect(ask({ ...prior, baseDigest: "changed" })).rejects.toThrow(
    /graph changed/,
  );
  await expect(
    ask({
      ...prior,
      proposal: { ...patch, changes: [{ type: "removeNode", id: "missing" }] },
    }),
  ).rejects.toThrow(/no longer fit/);
  await expect(
    ask({
      ...prior,
      proposal: {
        ...patch,
        subgraphs: [{ ...child, dashboard: definition.dashboard }],
      },
    }),
  ).rejects.toThrow();
  await expect(
    ask({
      ...prior,
      proposal: {
        ...patch,
        subgraphs: [
          {
            ...child,
            nodes: Array.from({ length: 18 }, (_, index) => ({
              ...child.nodes[0],
              id: "card-" + index,
              brief: "x".repeat(3900),
            })),
          },
        ],
      },
    }),
  ).rejects.toThrow(/too large/);
  expect(graphBuilderModel).not.toHaveBeenCalled();
});
it("a revision cannot reuse earlier validation or industry lookup authority", async () => {
  const first = await setup("inspection");
  await expect(first.ask(prior)).rejects.toThrow(/Read the prior draft/);
  const second = await setup("lookup");
  await expect(second.ask(prior)).rejects.toThrow(/lookup_industries match/);
});

it("Eve must receive the draft and registry results before validating a revision", async () => {
  await expect((await setup("batch")).ask(prior)).rejects.toThrow(
    /Read the prior draft/,
  );
  await expect((await setup("batchLookup")).ask(prior)).rejects.toThrow(
    /lookup_industries match/,
  );
});

it("MCP can select a newly proposed card and inspect its pending connections", async () => {
  const { ask, views } = await setup();
  await ask(prior, "scope");
  expect(
    views.some((v) =>
      JSON.parse(v).toolResults.some(
        (r: { output?: { id?: string } }) => r.output?.id === "scope",
      ),
    ),
  ).toBe(true);
  await expect(ask(prior, "absent")).rejects.toThrow(/Choose a step/);
});

it("a saved graph or record cannot take over a draft pin between revisions", async () => {
  const { ask, storage, graphBuilderModel } = await setup();
  const record = {
    id: "condition",
    name: "Condition",
    description: "",
    fields: [{ name: "report", kind: "text" as const, description: "" }],
  };
  await storage.saveData(record, 0);
  await expect(
    ask({ ...prior, proposal: { ...patch, data: [record] } }),
  ).rejects.toThrow(/now in use/);
  await storage.saveGraph(child, 0);
  await expect(ask(prior)).rejects.toThrow(/now in use/);
  expect(graphBuilderModel).not.toHaveBeenCalled();
});
