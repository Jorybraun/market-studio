// Opt-in Playwright fixture. Exercises Eve's tool protocol on a synthetic
// workspace. Its behavior depends on the types on the canvas. This file is
// loaded only by an explicitly enabled test server.
import { mockModel } from "eve/evals";
import { z } from "zod";
import { researchModelRefs } from "../../workflow-operations/models";
import { graphDefinition, type GraphDefinition } from "../../workflow/contract";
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
      if (graph.success && toolResults.length === 1) {
        const loop = graph.data.nodes.find((n) => n.kind === "loop");
        if (
          loop &&
          graph.data.outputs.experiments?.type === "enrichment-study"
        ) {
          const { goal } = z
            .object({ goal: z.string() })
            .parse(JSON.parse(lastUserMessage ?? "{}"));
          return call("validate_workflow", {
            summary: "Simulated study title change",
            assumptions: ["The loop body and limits stay pinned."],
            subgraphs: [],
            changes: [
              {
                type: "replaceNode",
                node: { ...loop, title: goal.slice(0, 120) },
              },
            ],
          });
        }
      }
      if (
        graph.success &&
        toolResults.length === 1 &&
        graph.data.inputs.item?.type === "company" &&
        graph.data.outputs.result?.type === "company" &&
        graph.data.nodes.some(
          (n) => n.kind === "operation" && n.operation === "verify-facts",
        )
      ) {
        const { goal } = z
          .object({ goal: z.string() })
          .parse(JSON.parse(lastUserMessage ?? "{}"));
        return call(
          "validate_workflow",
          simulatedSpecialists(graph.data, goal),
        );
      }
      if (
        graph.success &&
        !graph.data.nodes.length &&
        toolResults.length === 1
      ) {
        // This opt-in fixture has no semantic classifier. Look up adjacent
        // words or a supplied code, then stop unless one label fits.
        const { goal } = z
          .object({ goal: z.string() })
          .parse(JSON.parse(lastUserMessage ?? "{}"));
        const tokens = goal.toLowerCase().match(/[a-z0-9]+/g) ?? [];
        const codes = tokens.filter((term) => /^\d{5}$/.test(term));
        const pairs = tokens
          .slice(1)
          .map((word, i) => tokens[i] + " " + word)
          .filter((term) => term.length >= 7 && term.length <= 80);
        const terms = (codes.length ? codes : pairs).slice(0, 8);
        return terms.length
          ? call("lookup_industries", { terms })
          : call("abstain", {
              reason: "Give the simulation a GB industry label or code.",
            });
      }
      if (
        !graph.success ||
        (toolResults.length > 1 &&
          toolResults.at(-1)?.name !== "lookup_industries") ||
        graph.data.nodes.length > 1
      )
        return call("abstain", {
          reason:
            "This simulation edits a market question or adds a handoff to a company investigation.",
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
      const match = z
        .object({ matches: z.array(z.object({ code: z.string() })) })
        .safeParse(toolResults.at(-1)?.output);
      const code =
        match.success && match.data.matches.length === 1
          ? match.data.matches[0].code
          : undefined;
      if (!existing && !code)
        return call("abstain", {
          reason:
            "The simulation needs one unambiguous GB registry label or code.",
        });
      const node = existing ?? {
        id: "market",
        title: "Example market",
        kind: "operation",
        operation: "define-market",
        revision: 1,
        config: {
          name: "Fictional suppliers",
          jurisdiction: "GB",
          industries: [code],
        },
      };
      return call("validate_workflow", {
        summary: "Simulated market question",
        assumptions: [
          existing
            ? "The existing industry is unchanged."
            : "The scripted label search matched SIC " +
              code +
              ". Check the fit before running.",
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

// This model reply only splices the existing company output into two cards.
// The previous reader, verifier, company type and discovery plan stay intact.
function simulatedSpecialists(graph: GraphDefinition, goal: string) {
  const card = (
    id: string,
    title: string,
    prompt: string,
    routes: string[],
  ) => ({
    type: "addNode",
    node: {
      id,
      title,
      kind: "operation",
      operation: "company-specialist",
      revision: 2,
      config: {
        name: id,
        skills: id === "reviewer" ? ["challenge-v1"] : ["handoff-v1"],
        goal,
        prompt,
        assumptions: ["Frequency is unknown."],
        stopConditions: ["Abstain when no checked source is available."],
        model: researchModelRefs.reader,
        tools: [
          "inspect_evidence",
          "inspect_contrary",
          id === "reviewer" ? "inspect_handoff" : "inspect_coverage",
        ],
        choices: routes.map((route) => ({
          route,
          meaning:
            route === "exceptions"
              ? "Check a competing explanation."
              : "Inspect the documented handoff.",
        })),
        maxSteps: 6,
        spendingLimitCents: 20,
      },
    },
  });
  const ending = graph.edges.filter(
    (e) => e.to.node === "output" && e.to.port === "result",
  );
  const connect = (node: string, port: string, to: string) => ({
    type: "connect",
    edge: {
      id: node + "-" + port + "-route",
      from: { node, port },
      to: { node: to, port: to === "output" ? "result" : "company" },
    },
  });
  return {
    summary: "Simulated handoff with two editable Eve specialists",
    assumptions: [
      "Fictional records and a scripted model. Check every proposed route.",
    ],
    subgraphs: [],
    changes: [
      card(
        "triage",
        "Process triage",
        "Compare the reported process with the alternative explanation.",
        ["manual", "exceptions"],
      ),
      card(
        "reviewer",
        "Exception reviewer",
        "Check the previous handoff and identify the next independent source.",
        ["review"],
      ),
      ...ending.flatMap((edge) => [
        { type: "disconnect", id: edge.id },
        connect(edge.from.node, edge.from.port, "triage"),
      ]),
      connect("triage", "manual", "output"),
      connect("triage", "exceptions", "reviewer"),
      connect("triage", "unknown", "output"),
      connect("reviewer", "review", "output"),
      connect("reviewer", "unknown", "output"),
    ],
  };
}
