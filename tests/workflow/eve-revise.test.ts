import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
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
afterEach(() => vi.unstubAllEnvs());

async function setup() {
  vi.stubEnv("STUDIO_MCP_GRANTS", "model.call");
  const catalog = createOperationCatalog();
  const session = connect(workspace(), catalog);
  const mcp = createMcpServer(
    {
      ...session,
      catalog,
      dependencies: {},
      models: { missing: [] },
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
  return { ask, storage: session.storage };
}
it("a stale, malformed, oversized or snapshot-bearing previous patch is refused before model dispatch", async () => {
  const { ask } = await setup();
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
});
