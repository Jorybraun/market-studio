import { z } from "zod";
import {
  id,
  type GraphDefinition,
  type GraphEdge,
  type GraphNode,
  type Port,
} from "../../workflow/contract";
import { dataDefinition, dataType } from "../../workflow/data";
import { graphProposal, type GraphProposal } from "./proposal";

const port = z.string().regex(/^[a-z][a-zA-Z0-9]{0,39}$/);
const line = z.string().trim().min(3).max(500);
const route = z.strictObject({
  name: port,
  record: id.describe("ID of one of the new record types"),
  when: line.describe(
    "Evidence required to choose this route rather than the others",
  ),
  targets: z
    .array(
      z.strictObject({
        agent: id.describe(
          "Receiving agent ID, or output to return a graph result",
        ),
        input: port.describe("Name on the receiving card or graph output"),
      }),
    )
    .min(1)
    .max(8),
});
export const agentGraph = z.strictObject({
  name: z.string().trim().min(1).max(100),
  summary: graphProposal.shape.summary,
  assumptions: graphProposal.shape.assumptions,
  data: z.array(dataDefinition).min(1).max(12),
  agents: z
    .array(
      z.strictObject({
        id,
        title: z.string().trim().min(1).max(120),
        goal: line,
        prompt: z.string().trim().min(3).max(2000),
        assumptions: z.array(line).max(8),
        stopConditions: z.array(line).min(1).max(8),
        model: z.string().trim().min(1).max(120),
        tools: z.array(z.enum(["read-page", "search-companies-house"])).max(2),
        sites: z.array(z.string()).max(50),
        allowedPages: z.array(z.string()).max(5),
        spendingLimitCents: z.int().min(1).max(100),
        maxSteps: z.int().min(1).max(20),
        routes: z.array(route).min(1).max(8),
      }),
    )
    .min(2)
    .max(12),
});
export type AgentGraph = z.infer<typeof agentGraph>;

// The model supplies the nodes, output contracts, fan-out, joins and exits.
// Materialize its choices as ordinary editable Studio cards and typed wires.
export function agentProposal(plan: AgentGraph): GraphProposal {
  const inputs = new Map<string, Map<string, string>>();
  for (const { id } of plan.agents) {
    if (inputs.has(id) || id === "input" || id === "output")
      throw Error("Choose a unique agent ID instead of " + id);
    inputs.set(id, new Map());
  }
  const outputs = new Map<string, Port>();
  const edges: GraphEdge[] = [];
  const wire = (node: string, port: string, to: string, input: string) =>
    edges.push({
      id: "wire-" + (edges.length + 1),
      from: { node, port },
      to: { node: to, port: input },
    });
  const records = new Set(plan.data.map((d) => d.id));
  for (const [i, a] of plan.agents.entries()) {
    for (const r of a.routes) {
      if (!records.has(r.record))
        throw Error("Define the record " + r.record + " before using it");
      const type = dataType(r.record, 1);
      for (const { agent, input } of r.targets) {
        if (agent === "output") {
          if (outputs.has(input))
            throw Error("Choose a unique result name instead of " + input);
          outputs.set(input, { type, required: false });
        } else {
          const receiving = inputs.get(agent);
          if (!receiving) throw Error("Unknown receiving agent " + agent);
          if (receiving.has(input) && receiving.get(input) !== type)
            throw Error("Different record types reach " + agent + "." + input);
          receiving.set(input, type);
        }
        wire(a.id, r.name, agent, input);
      }
    }
    const gap = "unanswered" + (i + 1);
    if (outputs.has(gap)) throw Error("Reserve " + gap + " for abstention");
    outputs.set(gap, { type: "unanswered", required: false });
    wire(a.id, "unanswered", "output", gap);
  }
  const nodes: GraphNode[] = plan.agents.map((a) => {
    const incoming = [...inputs.get(a.id)!].map(([name, type]) => ({
      name,
      type,
      required: true,
    }));
    return {
      kind: "operation",
      id: a.id,
      title: a.title,
      operation: "agent",
      revision: 3,
      brief: a.goal,
      config: {
        goal: a.goal,
        model: a.model,
        inputs: incoming,
        outputs: a.routes.map((r) => ({
          name: r.name,
          type: dataType(r.record, 1),
        })),
        prompt: [
          a.prompt,
          ...a.routes.map((r) => "Use " + r.name + " when " + r.when),
          "Choose only one output, cite its evidence and use unanswered if no route is justified.",
        ].join("\n"),
        tools: a.tools,
        sites: a.sites,
        ...(a.allowedPages.length && { allowedPages: a.allowedPages }),
        assumptions: a.assumptions,
        stopConditions: a.stopConditions,
        spendingLimitCents: a.spendingLimitCents,
        maxSteps: a.maxSteps,
      },
    };
  });
  const graphOutputs = Object.fromEntries(outputs);
  const problems = agentGraphProblems({
    schemaVersion: 1,
    id: "draft",
    name: plan.name,
    inputs: {},
    outputs: graphOutputs,
    nodes,
    edges,
  });
  if (problems.length) throw Error(problems.join(" "));
  return graphProposal.parse({
    summary: plan.summary,
    assumptions: plan.assumptions,
    subgraphs: [],
    data: plan.data,
    changes: [
      { type: "rename", name: plan.name },
      { type: "setPorts", inputs: {}, outputs: graphOutputs },
      ...nodes.map((node) => ({ type: "addNode", node })),
      ...edges.map((edge) => ({ type: "connect", edge })),
    ],
  });
}

// The explicit agent-graph action promises connected cards, not independent
// model calls that happen to share a graph output.
export function connectedAgents(graph: GraphDefinition) {
  const agents = graph.nodes.filter(
    (n) =>
      n.kind === "operation" && n.operation === "agent" && n.revision === 3,
  );
  if (agents.length < 2 || agents.length !== graph.nodes.length) return false;
  const reached = new Set([agents[0].id]);
  for (const id of reached)
    for (const { from, to } of graph.edges) {
      if (
        from.node === "input" ||
        to.node === "output" ||
        from.port === "unanswered"
      )
        continue;
      if (from.node === id) reached.add(to.node);
      if (to.node === id) reached.add(from.node);
    }
  return agents.every((n) => reached.has(n.id));
}

// Each agent can emit exactly one port. A path records the port choices
// required to reach a card, including choices made by distant ancestors.
type Path = ReadonlyMap<string, string>;
export function agentHandoffProblems(graph: GraphDefinition): string[] {
  const agents = new Map(
    graph.nodes.flatMap((n) =>
      n.kind === "operation" &&
      (n.operation === "agent" || n.operation === "company-specialist")
        ? [[n.id, n] as const]
        : [],
    ),
  );
  if (!agents.size) return [];
  const pending = new Set(agents.keys());
  const paths = new Map<string, Path[]>();
  const issues: string[] = [];
  let remaining = 50000;
  const compatible = (a: Path, b: Path) => {
    if (--remaining < 0)
      throw Error(
        "Too many agent route combinations. Split the handoffs into smaller graphs.",
      );
    for (const [id, route] of a)
      if (b.has(id) && b.get(id) !== route) return false;
    return true;
  };
  // Non-agent operations and graph boundaries have their own dispatch
  // rules. Leave them to checkGraph rather than assuming a single exit.
  function check(id: string) {
    const node = agents.get(id);
    const inputs = node?.config.inputs;
    const optional = new Set(
      Array.isArray(inputs)
        ? inputs.flatMap((p) =>
            p &&
            typeof p === "object" &&
            !Array.isArray(p) &&
            p.required === false
              ? [p.name]
              : [],
          )
        : [],
    );
    const groups = new Map<string, Path[]>();
    const outside = new Set<string>();
    for (const { from, to } of graph.edges) {
      if (to.node !== id) continue;
      const upstream = paths.get(from.node);
      if (!upstream) {
        outside.add(to.port);
        continue;
      }
      const next = upstream.map((path) =>
        new Map(path).set(from.node, from.port),
      );
      const previous = groups.get(to.port) ?? [];
      if (previous.some((a) => next.some((b) => compatible(a, b))))
        issues.push(
          id +
            "." +
            to.port +
            " can receive two values at once. Use separate inputs for parallel agents.",
        );
      groups.set(to.port, [...previous, ...next]);
    }
    if (id === "output")
      for (const [name, port] of Object.entries(graph.outputs))
        if (!port.required) optional.add(name);
    let active: Path[] = [new Map()];
    for (const [input, alternatives] of groups) {
      if (optional.has(input) || outside.has(input)) continue;
      const joined: Path[] = [];
      for (const path of active)
        for (const alternative of alternatives) {
          if (!compatible(path, alternative)) continue;
          joined.push(new Map([...path, ...alternative]));
          if (joined.length > 256)
            throw Error(
              "Too many paths into " +
                id +
                ". Split the handoffs into smaller graphs.",
            );
        }
      if (!joined.length) {
        issues.push(
          id +
            " needs mutually exclusive routes at once. Send alternatives to the same input or make the other input optional.",
        );
        active = [];
        break;
      }
      active = joined;
    }
    paths.set(id, active);
  }
  try {
    while (pending.size) {
      const id = [...pending].find(
        (target) =>
          !graph.edges.some(
            (e) => e.to.node === target && pending.has(e.from.node),
          ),
      );
      if (!id)
        return [
          ...issues,
          "Agent handoffs form a cycle. Use an explicit bounded loop.",
        ];
      pending.delete(id);
      check(id);
    }
    check("output");
  } catch (error) {
    issues.push(
      error instanceof Error
        ? error.message
        : "Could not check agent handoffs.",
    );
  }
  return issues;
}

// Recheck the actual graph offered for review. A separately submitted
// patch cannot borrow the authority of a previously composed team.
export function agentGraphProblems(graph: GraphDefinition): string[] {
  const problems = agentHandoffProblems(graph);
  if (!connectedAgents(graph))
    problems.push(
      "Link the agents with typed handoffs. Unrelated cards cannot form one agent graph.",
    );
  if (Object.keys(graph.inputs).length)
    problems.push(
      "A new agent graph starts from the brief without required records.",
    );
  for (const node of graph.nodes) {
    if (node.kind !== "operation" || node.operation !== "agent") continue;
    const { tools, sites, allowedPages } = node.config;
    const reads = Array.isArray(tools) && tools.includes("read-page");
    const hasInput = graph.edges.some((edge) => edge.to.node === node.id);
    if (!hasInput && node.config.maxSteps === 1)
      problems.push(
        node.id + " needs a step to read and a separate step to answer.",
      );
    if (
      reads &&
      Array.isArray(sites) &&
      sites.length &&
      Array.isArray(allowedPages)
    ) {
      for (const address of allowedPages) {
        const host =
          typeof address === "string" && URL.parse(address)?.hostname;
        if (
          !host ||
          !sites.some(
            (site) =>
              typeof site === "string" &&
              (host === site.toLowerCase() ||
                host.endsWith("." + site.toLowerCase())),
          )
        ) {
          problems.push(
            node.id + " has an assigned page outside its allowed sites.",
          );
          break;
        }
      }
    }
    if (
      reads &&
      !(Array.isArray(sites) && sites.length) &&
      !(Array.isArray(allowedPages) && allowedPages.length)
    )
      problems.push(
        "Scope page reads for " + node.id + " to approved sites or pages",
      );
    if (!reads && Array.isArray(allowedPages) && allowedPages.length)
      problems.push("Only page readers can have page assignments");
    if (
      !reads &&
      !(Array.isArray(tools) && tools.includes("search-companies-house")) &&
      !graph.edges.some(
        (e) =>
          e.to.node === node.id &&
          e.from.node !== "input" &&
          e.from.port !== "unanswered",
      )
    )
      problems.push(node.id + " needs an evidence input or a read tool");
  }
  return problems;
}
