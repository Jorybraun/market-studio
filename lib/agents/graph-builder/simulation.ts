// Opt-in Playwright fixture. Exercises Eve's tool protocol on a synthetic
// workspace. Its behavior depends on the types on the canvas. This file is
// loaded only by an explicitly enabled test server.
import { mockModel } from "eve/evals";
import { z } from "zod";
import { researchModelRefs } from "../../workflow-operations/models";
import { graphDefinition, type GraphDefinition } from "../../workflow/contract";
import type { AgentGraph } from "./agent-graph";
import { graphProposal } from "./proposal";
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
      const request = z
        .object({
          goal: z.string(),
          revising: z.boolean().optional(),
          reviewingRun: z.boolean().optional(),
          selected: z.string().nullish(),
        })
        .parse(JSON.parse(lastUserMessage ?? "{}"));
      if (request.revising) {
        if (toolResults.length === 1)
          return call("inspect_workflow", { previous: true });
        const prior = graphProposal.safeParse(toolResults[1].output);
        if (prior.success && toolResults.length === 2) {
          const cards = prior.data.changes.flatMap((c) =>
            c.type === "addNode" &&
            c.node.kind === "operation" &&
            c.node.operation === "company-specialist"
              ? [c.node]
              : [],
          );
          const agents = prior.data.changes.flatMap((c) =>
            c.type === "addNode" &&
            c.node.kind === "operation" &&
            c.node.operation === "agent"
              ? [c.node]
              : [],
          );
          if (agents.length) {
            agents[0].config.goal = request.goal;
            return call("validate_workflow", {
              ...prior.data,
              summary: "Simulated revision of the first agent’s goal",
            });
          }
          const reviewer = cards.find(
            (n) =>
              Array.isArray(n.config.tools) &&
              n.config.tools.includes("inspect_handoff"),
          );
          if (reviewer) {
            reviewer.config.goal = request.goal;
            return call("validate_workflow", {
              ...prior.data,
              summary: "Simulated revision of the handoff reviewer’s goal",
            });
          }
        }
        return call("abstain", {
          reason:
            "This simulation can only revise the goal of a proposed handoff reviewer.",
        });
      }
      const graph = graphDefinition.safeParse(toolResults[0].output);
      if (request.reviewingRun) {
        if (toolResults.length === 1) return call("inspect_run", {});
        const report = z
          .object({
            routes: z.array(
              z.object({
                path: z.array(z.string()),
                status: z.string(),
                port: z.string().nullable(),
              }),
            ),
          })
          .safeParse(toolResults[1]?.output);
        const root = report.success
          ? report.data.routes.filter(
              (r) =>
                r.path.length === 1 &&
                (!request.selected || r.path[0] === request.selected),
            )
          : [];
        const issue =
          root.find((r) =>
            ["failed", "blocked", "skipped"].includes(r.status),
          ) ?? root.find((r) => r.port === "unanswered");
        const node =
          issue &&
          graph.success &&
          graph.data.nodes.find((n) => n.id === issue.path[0]);
        if (!node || !issue || toolResults.length !== 2)
          return call("abstain", {
            reason:
              "No supported change in this scripted run review. Inspect the recorded paths in Studio.",
          });
        const observed =
          issue.port === "unanswered" ? "unanswered" : issue.status;
        return call("validate_workflow", {
          summary:
            "Scripted run review. " +
            node.title +
            " was " +
            observed +
            ". Add a check to the card brief.",
          assumptions: [
            "The route alone does not establish a cause. Check the incoming ports against the supplied input.",
          ],
          subgraphs: [],
          changes: [
            {
              type: "replaceNode",
              node: {
                ...node,
                brief: (
                  node.brief +
                  "\nCheck the incoming ports before treating a " +
                  observed +
                  " result as an error."
                ).trim(),
              },
            },
          ],
        });
      }
      if (toolResults.at(-1)?.name === "compose_agent_graph") {
        const composed = z
          .object({ proposal: graphProposal })
          .safeParse(toolResults.at(-1)?.output);
        if (composed.success)
          return call("validate_workflow", composed.data.proposal);
        return call("abstain", {
          reason: "Check the fixture pages and handoffs.",
        });
      }
      if (
        graph.success &&
        !graph.data.nodes.length &&
        toolResults.length === 1
      ) {
        const pages = [
          ...new Set(
            request.goal.match(
              /https:\/\/[a-z0-9.-]+\.example\/[a-z0-9/-]*/gi,
            ) ?? [],
          ),
        ];
        if (pages.length > 3)
          return call("abstain", {
            reason: "Supply at most three fictional pages to the simulation.",
          });
        if (pages.length >= 2)
          return call(
            "compose_agent_graph",
            pageTeam(graph.data.id, request.goal, pages),
          );
      }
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
              reason:
                "Try a fictional brief from Agent graph or a research sample. Other workflows can be built with Add step.",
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
            "This scripted model cannot make that change. Edit the steps directly or use a supported sample.",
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
            "This scripted model supports two or three fictional .example pages or one unambiguous GB registry label or code. Use Add step for other workflows.",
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

// Offline model reply for operator testing. Read the supplied fixture pages
// independently, then inspect the final page with the previous records.
function pageTeam(graph: string, goal: string, pages: string[]): AgentGraph {
  const record = "proof-" + graph.slice(-45);
  return {
    name:
      pages.length === 2
        ? "Check a process handoff"
        : "Compare three process records",
    summary: "Simulated agent graph from supplied pages",
    assumptions: [
      "Synthetic model and sources. Each reader quotes its page. This fixture does not verify business claims.",
    ],
    data: [
      {
        id: record,
        name: pages.length === 2 ? "Process evidence" : "Comparison evidence",
        description: "A cited statement from a fictional page.",
        fields: ["company", "process", "clue"].map((name) => ({
          name,
          kind: "text" as const,
          description: "A quoted observation.",
        })),
      },
    ],
    agents: pages.map((page, i) => {
      const final = i === pages.length - 1;
      const label = new URL(page).pathname.slice(1).replaceAll("-", " ");
      return {
        id: final ? "compare" : "reader-" + (i + 1),
        title: final
          ? "Comparison reader"
          : (label
              ? label[0].toUpperCase() + label.slice(1)
              : "Source " + (i + 1)) + " reader",
        goal: final
          ? goal
          : "Identify the published process and responsible team on " + page,
        prompt: final
          ? "Check a separate page against the incoming records. Cite its stated process without inferring a private problem."
          : "Read the assigned page and quote the relevant process.",
        model: researchModelRefs.reader,
        tools: ["read-page" as const],
        allowedPages: [page],
        sites: [new URL(page).hostname],
        assumptions: [
          "A process description is a lead for independent review.",
        ],
        stopConditions: [
          "Stop if the account or process cannot be attributed.",
        ],
        spendingLimitCents: 10,
        maxSteps: 3,
        routes: [
          {
            name: final ? "finding" : "observed",
            record,
            when: "the source states a process",
            targets: [
              {
                agent: final ? "output" : "compare",
                input: final ? "finding" : "source" + (i + 1),
              },
            ],
          },
        ],
      };
    }),
  };
}
