import {
  graphDefinition,
  type GraphDefinition,
  type GraphEdge,
} from "../../../lib/workflow/contract";
import {
  digest,
  graphKey,
  portsOf,
  type GraphChange,
  type Proposal,
} from "../../components/graph-studio/model";
import { check, type Revisions } from "./compile";
import { step, sub, wires } from "./seeds";

// Scripted replies. No model is called. The reply uses the graph builder's
// proposal shape so the real builder can replace this file.
export const eveCan =
  "This prototype’s Eve is scripted. Ask her to plan a market on an empty graph, add an approval, or keep companies with at least 100 employees.";

function apply(graph: GraphDefinition, changes: GraphChange[]) {
  const next = structuredClone(graph);
  for (const c of changes) {
    if (c.type === "addNode") next.nodes.push(c.node);
    if (c.type === "connect") next.edges.push(c.edge);
    if (c.type === "disconnect")
      next.edges = next.edges.filter((e) => e.id !== c.id);
    if (c.type === "setPorts") {
      next.inputs = c.inputs;
      next.outputs = c.outputs;
    }
  }
  return graphDefinition.parse(next);
}

export function propose(
  graph: GraphDefinition,
  goal: string,
  selected: string | undefined,
  revisions: Revisions,
): Proposal | string {
  const said = goal.toLowerCase();
  const { ports } = check(graph, revisions);
  const fresh = (base: string) => {
    let id = base;
    for (let i = 2; graph.nodes.some((n) => n.id === id); i++)
      id = base + "-" + i;
    return id;
  };
  const edgeId = () => "eve-" + crypto.randomUUID().slice(0, 8);
  const typeOf = (e: GraphEdge) =>
    portsOf(e.from.node, graph, ports).outputs[e.from.port]?.type;
  const finish = (
    summary: string,
    assumptions: string[],
    changes: GraphChange[],
    subgraphs: GraphDefinition[] = [],
  ): Proposal | string => {
    const preview = apply(graph, changes);
    const known = { ...revisions };
    for (const g of subgraphs) known[graphKey(g.id, 1)] = g;
    const checked = check(preview, known);
    const issue = checked.issues.find((i) =>
      changes.some((c) => c.type === "addNode" && c.node.id === i.node),
    );
    if (issue) return `Eve could not make this fit. ${issue.message}`;
    return {
      graph: graph.id,
      baseDigest: digest(graph),
      proposal: { summary, assumptions, subgraphs, changes },
      preview,
      ports: checked.ports,
    };
  };
  const insert = (
    edge: GraphEdge,
    node: ReturnType<typeof step>,
    input: string,
    output: string,
  ): GraphChange[] => [
    { type: "disconnect", id: edge.id },
    { type: "addNode", node },
    {
      type: "connect",
      edge: {
        id: edgeId(),
        from: edge.from,
        to: { node: node.id, port: input },
      },
    },
    {
      type: "connect",
      edge: {
        id: edgeId(),
        from: { node: node.id, port: output },
        to: edge.to,
      },
    },
  ];
  // Prefer the connection into the selected step, then the latest one that fits.
  const pick = (types: string[]) => {
    const fits = graph.edges.filter((e) => types.includes(typeOf(e) ?? ""));
    return fits.find((e) => e.to.node === selected) ?? fits.at(-1);
  };

  if (/approv|sign.?off|check with me/.test(said)) {
    const edge = pick([
      "market",
      "company-list",
      "enriched-list",
      "scored-list",
      "cohort",
      "packet",
    ]);
    if (!edge) return "Connect two steps first, then ask for an approval.";
    const node = step(fresh("approval"), "Approve this step", "ask-person", {
      dataType: typeOf(edge) ?? "cohort",
      question: "Continue with this result?",
      choices: ["approve", "decline"],
    });
    return finish(
      "Hold for approval before the next step.",
      ["Decline ends this path."],
      insert(edge, node, "value", "approve"),
    );
  }

  const size = said.match(/(?:at least|over|more than)\s+(\d{1,6})/)?.[1];
  if (size && graph.nodes.length) {
    const edge = pick(["company-list"]);
    if (!edge) return "This graph has no company list to filter yet.";
    const node = step(
      fresh("size"),
      `At least ${size} employees`,
      "filter-companies",
      {
        match: "all",
        rules: [{ field: "employees", test: "at least", value: size }],
      },
    );
    return finish(
      `Keep companies with at least ${size} employees.`,
      ["Uses the headcount reported by the source."],
      insert(edge, node, "companies", "matched"),
    );
  }

  if (!graph.nodes.length && /market|plan|find|compan|launch/.test(said)) {
    const industries = [
      "industrial services",
      "food manufacturing",
      "logistics",
    ].filter((x) => said.includes(x));
    const countries = [
      [/\buk\b|united kingdom|britain/, "UK"],
      [/ireland/, "Ireland"],
    ].flatMap(([test, name]) =>
      (test as RegExp).test(said) ? [name as string] : [],
    );
    const qualify = graphDefinition.parse({
      schemaVersion: 1,
      id: "qualify-" + crypto.randomUUID().slice(0, 6),
      name: "Qualify companies",
      inputs: { companies: { type: "company-list" } },
      outputs: { companies: { type: "company-list" } },
      nodes: [
        step("size", "Large enough", "filter-companies", {
          match: "all",
          rules: [
            { field: "employees", test: "at least", value: size ?? "50" },
          ],
        }),
      ],
      edges: wires(
        "input.companies>size.companies",
        "size.matched>output.companies",
      ),
    });
    const latest = (id: string) =>
      Math.max(
        ...Object.keys(revisions)
          .filter((k) => k.startsWith(id + "@"))
          .map((k) => Number(k.split("@")[1])),
      );
    const nodes = [
      step("market", "Define market", "define-market", {
        industries: industries.join(", ") || "industrial services",
        countries: countries.join(", ") || "UK",
      }),
      sub(
        "discover",
        "Discover companies",
        "discover-companies",
        latest("discover-companies"),
      ),
      sub("qualify", "Qualify companies", qualify.id),
      sub(
        "evidence",
        "Research every company",
        "build-evidence",
        latest("build-evidence"),
      ),
      sub(
        "cohort",
        "Choose a cohort",
        "choose-cohort",
        latest("choose-cohort"),
      ),
      step("review", "Review cohort", "ask-person"),
    ];
    return finish(
      "Define the market, find companies, research each one and hold the cohort for review.",
      [
        industries.length
          ? `Industry: ${industries.join(", ")}`
          : "No industry recognised, so industrial services is a placeholder.",
        countries.length
          ? `Geography: ${countries.join(", ")}`
          : "No geography recognised, so UK is a placeholder.",
        `Large enough means ${size ?? "50"} employees.`,
      ],
      [
        {
          type: "setPorts",
          inputs: { request: { type: "campaign-request", required: true } },
          outputs: { cohort: { type: "cohort", required: true } },
        },
        ...nodes.map((node) => ({ type: "addNode" as const, node })),
        ...wires(
          "input.request>market.request",
          "market.market>discover.market",
          "discover.companies>qualify.companies",
          "qualify.companies>evidence.companies",
          "evidence.companies>cohort.companies",
          "cohort.cohort>review.value",
          "review.approve>output.cohort",
        ).map((edge) => ({ type: "connect" as const, edge })),
      ],
      [qualify],
    );
  }
  return eveCan;
}
