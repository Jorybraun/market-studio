import { z } from "zod";
import {
  id,
  type GraphEdge,
  type GraphNode,
  type Port,
} from "../../workflow/contract";
import { dataDefinition, dataType, listOf } from "../../workflow/data";
import {
  lookupBinding,
  validateBindings,
} from "../../workflow-operations/input-lookup";
import { toolIds } from "../../workflow-operations/tools";
import { agentGraphProblems } from "./agent-routes";
import { graphPatch } from "./patch";
import { graphProposal, type GraphProposal } from "./proposal";

export {
  agentGraphProblems,
  agentHandoffProblems,
  connectedAgents,
} from "./agent-routes";

const port = z.string().regex(/^[a-z][a-zA-Z0-9]{0,39}$/);
const line = z.string().trim().min(3).max(500);
const route = z.strictObject({
  name: port,
  record: id.describe("Record type ID. Use recordRevision for a saved type."),
  recordRevision: z
    .int()
    .positive()
    .optional()
    .describe(
      "Exact revision from list_capabilities or list_data. Omit only for a new record defined in this proposal.",
    ),
  list: z
    .boolean()
    .optional()
    .describe("Send a keyed list instead of a single record"),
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
        required: z
          .boolean()
          .optional()
          .describe(
            "Agent handoffs only. Defaults to true. Use false for corroboration that may be absent. All alternatives for this input must agree.",
          ),
      }),
    )
    .min(1)
    .max(8),
});
const assignment = z
  .object({
    inputs: z.array(z.object({ name: port, type: z.string() })),
    maxSteps: z.int().min(1).max(20),
    lookups: z.array(lookupBinding).max(8),
  })
  .superRefine(validateBindings);
export const agentGraph = z.strictObject({
  name: z.string().trim().min(1).max(100),
  summary: graphProposal.shape.summary,
  assumptions: graphProposal.shape.assumptions,
  data: z
    .array(dataDefinition)
    .max(12)
    .describe(
      "Only new record definitions. Use [] to reuse saved types exclusively.",
    ),
  inputs: z
    .array(route.omit({ when: true }))
    .max(12)
    .optional()
    .describe(
      "Typed records supplied at run time. Use the receiving port as the lookup input. Do not include actual records.",
    ),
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
        tools: z.array(z.enum(toolIds)).max(toolIds.length),
        lookups: z.array(lookupBinding).max(8).optional(),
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

// MCP drafts reference previously saved types. Only Eve's preview can
// propose new schemas, which require a separate review and save.
const pinnedRoute = route.extend({ recordRevision: z.int().positive() });
export const savedAgentTeam = agentGraph.pick({ name: true }).extend({
  inputs: z
    .array(pinnedRoute.omit({ when: true }))
    .max(12)
    .optional(),
  agents: z
    .array(
      agentGraph.shape.agents.element.extend({
        routes: z.array(pinnedRoute).min(1).max(8),
      }),
    )
    .min(2)
    .max(12),
});
type HasRecord = (id: string, revision: number) => boolean;

// The model supplies the nodes, output contracts, fan-out, joins and exits.
// Materialize its choices as ordinary editable Studio cards and typed wires.
export function agentProposal(
  plan: AgentGraph,
  revision: 3 | 4 = 4,
  saved?: HasRecord,
): GraphProposal {
  return graphProposal.parse({
    summary: plan.summary,
    assumptions: plan.assumptions,
    subgraphs: [],
    data: plan.data,
    changes: teamChanges(plan, revision, saved),
  });
}

export function teamChanges(
  plan: Omit<AgentGraph, "summary" | "assumptions">,
  revision: 3 | 4,
  saved?: HasRecord,
) {
  const inputs = new Map<string, Map<string, Port>>();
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
  const typeOf = (
    r: Pick<z.infer<typeof route>, "record" | "recordRevision" | "list">,
  ) => {
    const { record, recordRevision } = r;
    if (recordRevision !== undefined) {
      if (records.has(record))
        throw Error(
          "Choose either a new or a saved definition for " + record + ".",
        );
      if (!saved?.(record, recordRevision))
        throw Error(
          "Unknown saved record revision " + dataType(record, recordRevision),
        );
    } else if (!records.has(record)) {
      throw Error(
        "Define the record " + record + " or specify its saved recordRevision.",
      );
    }
    const item = dataType(record, recordRevision ?? 1);
    return r.list ? listOf(item) : item;
  };
  const supplied = new Map<string, Port>();
  const link = (source: string, r: Omit<z.infer<typeof route>, "when">) => {
    const type = typeOf(r);
    if (source === "input") {
      if (supplied.has(r.name))
        throw Error("Choose a unique graph input name instead of " + r.name);
      supplied.set(r.name, { type, required: true });
    }
    for (const { agent, input, required } of r.targets) {
      if (agent === "output") {
        if (required !== undefined)
          throw Error(
            "Set required only on a receiving agent input. Graph results are optional.",
          );
        if (source === "input")
          throw Error("Connect the supplied record to an agent.");
        if (outputs.has(input))
          throw Error("Choose a unique result name instead of " + input);
        outputs.set(input, { type, required: false });
      } else {
        const receiving = inputs.get(agent);
        if (!receiving) throw Error("Unknown receiving agent " + agent);
        if (source === "input" && required === false)
          throw Error(
            "Supplied graph inputs are required. Only an agent handoff can be optional.",
          );
        const prior = receiving.get(input);
        const target = { type, required: required ?? true };
        if (prior && prior.type !== type)
          throw Error("Different record types reach " + agent + "." + input);
        if (prior && prior.required !== target.required)
          throw Error(
            "All routes to " + agent + "." + input + " must agree on required.",
          );
        receiving.set(input, target);
      }
      wire(source, r.name, agent, input);
    }
  };
  for (const r of plan.inputs ?? []) link("input", r);
  const graphInputs = Object.fromEntries(supplied);
  for (const [i, a] of plan.agents.entries()) {
    for (const r of a.routes) link(a.id, r);
    const gap = "unanswered" + (i + 1);
    if (outputs.has(gap)) throw Error("Reserve " + gap + " for abstention");
    outputs.set(gap, { type: "unanswered", required: false });
    wire(a.id, "unanswered", "output", gap);
  }
  const nodes: GraphNode[] = plan.agents.map((a) => {
    const incoming = [...inputs.get(a.id)!].map(([name, port]) => ({
      name,
      ...port,
    }));
    if (a.lookups?.length && revision < 4)
      throw Error("Input lookups require agent revision 4.");
    for (const lookup of a.lookups ?? []) {
      if (!inputs.get(a.id)?.has(lookup.input))
        throw Error(
          "Connect a record or list to " +
            a.id +
            "." +
            lookup.input +
            " before exposing a lookup.",
        );
    }
    if (a.lookups?.length)
      assignment.parse({
        inputs: incoming,
        maxSteps: a.maxSteps,
        lookups: a.lookups,
      });
    return {
      kind: "operation",
      id: a.id,
      title: a.title,
      operation: "agent",
      revision,
      brief: a.goal,
      config: {
        goal: a.goal,
        model: a.model,
        inputs: incoming,
        outputs: a.routes.map((r) => ({
          name: r.name,
          type: typeOf(r),
        })),
        prompt: [
          a.prompt,
          ...a.routes.map((r) => "Use " + r.name + " when " + r.when),
          ...(incoming.some((p) => !p.required)
            ? [
                "A missing handoff is unknown. Never treat its absence as evidence for or against a claim. Cite only evidence you received.",
              ]
            : []),
          "Choose only one output, cite its evidence and use unanswered if no route is justified.",
        ].join("\n"),
        tools: a.tools,
        ...(revision === 4 && { lookups: a.lookups ?? [] }),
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
    inputs: graphInputs,
    outputs: graphOutputs,
    nodes,
    edges,
  });
  if (problems.length) throw Error(problems.join(" "));
  return graphPatch.parse([
    { type: "rename", name: plan.name },
    { type: "setPorts", inputs: graphInputs, outputs: graphOutputs },
    ...nodes.map((node) => ({ type: "addNode", node })),
    ...edges.map((edge) => ({ type: "connect", edge })),
  ]);
}
