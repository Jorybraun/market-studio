// Opt-in Playwright fixture. Exercises Eve's tool protocol on a synthetic
// workspace. It can only create or revise one fictional market question.
import { mockModel } from "eve/evals";
import { z } from "zod";
import { graphDefinition } from "../../workflow/contract";
import type { GraphBuilderModel } from ".";

export const simulatedPlanner: GraphBuilderModel = () =>
  mockModel({
    modelId: "studio-playwright-script",
    respond({ lastUserMessage, toolResults }) {
      const call = (name: string, input: Record<string, unknown>) => ({
        toolCalls: [{ name, input }],
      });
      if (!toolResults.length) return call("inspect_workflow", {});
      const checked = z
        .object({ draft: z.string() })
        .safeParse(toolResults.at(-1)?.output);
      if (checked.success)
        return call("propose_workflow", { draft: checked.data.draft });
      const graph = graphDefinition.safeParse(toolResults[0].output);
      if (
        !graph.success ||
        toolResults.length > 1 ||
        graph.data.nodes.length > 1
      )
        return call("abstain", {
          reason: "This simulation only edits one market question.",
        });
      const existing = graph.data.nodes[0];
      if (
        existing &&
        (existing.kind !== "operation" ||
          existing.operation !== "define-market")
      )
        return call("abstain", {
          reason: "Select an empty graph for the simulation.",
        });
      const { goal } = z
        .object({ goal: z.string() })
        .parse(JSON.parse(lastUserMessage ?? "{}"));
      const node = existing ?? {
        id: "market",
        title: "Example market",
        kind: "operation",
        operation: "define-market",
        revision: 1,
        config: {
          name: "Fictional suppliers",
          jurisdiction: "GB",
          industries: ["70229"],
        },
      };
      return call("validate_workflow", {
        summary: "Simulated market question",
        assumptions: [
          "This scripted example uses a sample industry. Check it before running.",
        ],
        subgraphs: [],
        changes: [
          {
            type: existing ? "replaceNode" : "addNode",
            node: { ...node, config: { ...node.config, question: goal } },
          },
          ...(existing
            ? []
            : [
                {
                  type: "setPorts",
                  inputs: {},
                  outputs: { market: { type: "market", required: true } },
                },
                {
                  type: "connect",
                  edge: {
                    id: "market-out",
                    from: { node: "market", port: "market" },
                    to: { node: "output", port: "market" },
                  },
                },
              ]),
        ],
      });
    },
  });
