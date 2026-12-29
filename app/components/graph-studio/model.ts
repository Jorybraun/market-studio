import { z } from "zod";
import {
  previousPreview,
  type GraphProposal,
} from "../../../lib/agents/graph-builder/proposal";
import { activityPath } from "../../../lib/workflow/run-activity";
import { routeEvaluationInput } from "../../../lib/workflow/run-evaluation";
import { followUpRequest } from "../../../lib/workflow/follow-up";
import {
  graphDefinition,
  graphLayout,
  id,
  type EffectClass,
  type GraphDefinition,
  type GraphEdge,
  type GraphLayout,
  type GraphNode,
  type Json,
  type NodeStatus,
  type Port,
  type TraceEvent,
} from "../../../lib/workflow/contract";
import {
  baseType,
  dataDefinition,
  dataRef,
  dataType,
  listOf,
  resultsOf,
  type SavedData,
} from "../../../lib/workflow/data";

export type SavedGraph = {
  definition: GraphDefinition;
  revision: number;
  layout: GraphLayout;
  layoutRevision: number;
};
export type Draft = { definition: GraphDefinition; layout: GraphLayout };

// The serializable part of an Operation. `config` is its Zod type as JSON Schema.
export type CatalogEntry = {
  id: string;
  revision: number;
  title: string;
  description: string;
  config: z.core.JSONSchema.JSONSchema;
  defaultConfig: Record<string, Json>;
  effect: EffectClass;
  grants: readonly string[];
};
export type Hold = {
  id: string;
  payload: Json;
  path: readonly string[];
  attempt: number;
  reason: string;
  choices: string[];
};
export type RunState = Exclude<NodeStatus, "planned" | "skipped">;
export type RunDataMode = "test" | "live" | "unknown";
// Historical runs may predate the data pin. Never infer it from today's server.
export function runDataMode(pin?: string): RunDataMode {
  return pin === "test" || pin === "live" ? pin : "unknown";
}
// A document may come from a simulated provider even in a live-mode run.
export function isFixtureSource(origin?: string, hostname?: string) {
  return origin === "fixture" || !!hostname?.endsWith(".example");
}
export type RunSnapshot = {
  id: string;
  dataMode?: RunDataMode;
  number: number;
  graph: string;
  revision: number;
  event: { id: string; name: string };
  grants: string[];
  state: RunState;
  trace: TraceEvent[];
  holds: Hold[];
  reviewedChange?: {
    choice: "plan" | "dismiss";
    review: import("../../../lib/workflow/follow-up").FollowUpReview;
  };
  reviewedPackets?: { choice: string; payload: Json }[];
  specialistHandoffs?: ReturnType<
    typeof import("./agent-handoffs").agentHandoffs
  >;
  experiments?: import("../../../lib/workflow/enrichment-study").StudyState;
  observations?: { key: string; value: Json; verified?: boolean }[];
  incomplete?: {
    held: { name: string; reason: string; accountId: string | null }[];
    excluded?: {
      name: string;
      accountId: string | null;
      rule: string | null;
      reason: string;
    }[];
    coverage: {
      source: string;
      query: string;
      status: string;
      total: number | null;
      returned: number;
      issue: string | null;
    }[];
  };
  data: { path: readonly string[]; port: string; value: Json }[];
};
export type Workspace = {
  data: SavedData[];
  // Built-in type names.
  types: string[];
  // Connected models an agent can use.
  models: string[];
  graphs: SavedGraph[];
  revisions: Record<string, GraphDefinition>;
  catalog: CatalogEntry[];
  // Resolved by the server, keyed by nodeKey().
  ports: Record<string, Ports>;
  grants: { id: string; title: string; ready: boolean }[];
  runs: RunSnapshot[];
  testData: boolean;
  localFollowUps?: boolean;
  simulatedPlanner?: boolean;
};

export type GraphChange = GraphProposal["changes"][number];
export type Proposal = {
  marketReview?: import("../../../lib/agents/graph-builder/market-review").MarketReview;
  source: "sample" | "eve" | "simulation";
  graph: string;
  baseDigest: string;
  proposal: GraphProposal;
  preview: GraphDefinition;
  ports: Record<string, Ports>;
};

const workspace = z.uuid();
const draft = { definition: graphDefinition, layout: graphLayout };
export const command = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("accounts"), workspace }),
  z.strictObject({
    op: z.literal("followUps"),
    workspace,
    graph: id,
    mode: z.enum(["test", "live"]),
  }),
  z.strictObject({
    op: z.literal("queueFollowUp"),
    mode: z.enum(["test", "live"]),
    workspace,
    graph: id,
    request: followUpRequest,
  }),
  z.strictObject({ op: z.literal("open"), workspace }),
  z.strictObject({
    op: z.literal("check"),
    workspace,
    definition: graphDefinition,
  }),
  z.strictObject({
    op: z.literal("save"),
    workspace,
    baseRevision: z.int().min(0),
    baseLayoutRevision: z.int().min(0),
    ...draft,
  }),
  z.strictObject({
    op: z.literal("saveData"),
    workspace,
    baseRevision: z.int().min(0),
    definition: dataDefinition,
  }),
  z.strictObject({
    op: z.literal("propose"),
    workspace,
    reviewRun: z.string().min(1).max(80).optional(),
    goal: z.string().trim().min(3).max(500),
    research: z.record(z.string(), z.json()).optional(),
    previous: previousPreview.optional(),
    selected: id.optional(),
    ...draft,
  }),
  z.strictObject({
    op: z.literal("start"),
    workspace,
    requestId: z.uuid(),
    graph: id,
    revision: z.int().positive(),
    event: z.string().trim().min(1).max(120),
    payload: z.json().optional(),
    inputs: z.record(z.string(), z.json()).default({}),
    grants: z.array(z.string().min(1).max(80)).max(20),
  }),
  routeEvaluationInput.extend({
    op: z.literal("evaluateRunRoutes"),
    workspace,
  }),
  z.strictObject({
    op: z.literal("compareRuns"),
    workspace,
    before: z.string().min(1).max(80),
    after: z.string().min(1).max(80),
  }),
  z.strictObject({
    op: z.literal("inspectRun"),
    activityPath: activityPath.optional(),
    workspace,
    run: z.string().min(1).max(80),
  }),
  z.strictObject({
    op: z.literal("snapshot"),
    workspace,
    run: z.string().min(1).max(80),
  }),
  z.strictObject({
    op: z.literal("decide"),
    workspace,
    run: z.string().min(1).max(80),
    path: z.array(z.string().max(200)).min(1).max(40),
    attempt: z.int().positive(),
    choice: z.string().max(80),
    note: z.string().max(500),
  }),
  z.strictObject({
    op: z.literal("stop"),
    workspace,
    run: z.string().min(1).max(80),
  }),
]);
export type Command = z.infer<typeof command>;
export type StartValues = { inputs: Record<string, Json>; payload?: Json };

export type Ports = {
  inputs: Record<string, Port>;
  outputs: Record<string, Port>;
  // The access an operation needs with these settings.
  grants?: string[];
};
export type Context = Pick<
  Workspace,
  "catalog" | "revisions" | "ports" | "data" | "types" | "models"
>;

export function typeLabel(type: string, { data }: Pick<Workspace, "data">) {
  const base = baseType(type);
  const ref = dataRef(base);
  const saved =
    ref &&
    data.find(
      (d) => d.definition.id === ref.data && d.revision === ref.revision,
    );
  const name = saved ? `${saved.definition.name} r${saved.revision}` : base;
  return type === base
    ? name
    : type === listOf(base)
      ? "list of " + name
      : "results of " + name;
}

export const latestData = (data: SavedData[]) => [
  ...new Map(data.map((d) => [d.definition.id, d])).values(),
];

// The types a port can have. Code may only return a person's own data.
export function typeOptions(
  side: "inputs" | "outputs" | "event",
  { data, types }: Pick<Workspace, "data" | "types">,
) {
  // Older revisions stay available, so a new step can join one that uses them.
  const own = data
    .toSorted((a, b) => b.revision - a.revision)
    .map((d) => dataType(d.definition.id, d.revision));
  if (side === "event") return own;
  return side === "outputs"
    ? own.flatMap((t) => [t, listOf(t)])
    : [...own.flatMap((t) => [t, listOf(t), resultsOf(t)]), ...types];
}

export type Issue = { node?: string; edge?: string; message: string };
export type Checked = { ports: Record<string, Ports>; issues: Issue[] };

export const graphKey = (graph: string, revision: number) =>
  graph + "@" + revision;

export const nodeKey = (node: GraphNode) =>
  node.kind === "operation"
    ? text([node.kind, node.operation, node.revision, node.config])
    : text([node.kind, node.body]);

export const terminal = (r: RunSnapshot) =>
  r.state === "complete" || r.state === "cancelled";

export type Revisions = Record<string, GraphDefinition>;

export function contains(
  definition: GraphDefinition,
  graph: string,
  revisions: Revisions,
  seen = new Set<string>(),
): boolean {
  return definition.nodes.some((n) => {
    if (n.kind === "operation") return false;
    if (n.body.graph === graph) return true;
    const at = graphKey(n.body.graph, n.body.revision);
    if (seen.has(at) || !revisions[at]) return false;
    seen.add(at);
    return contains(revisions[at], graph, revisions, seen);
  });
}

export const operationOf = (node: GraphNode | undefined, context: Context) =>
  node?.kind === "operation"
    ? context.catalog.find(
        (o) => o.id === node.operation && o.revision === node.revision,
      )
    : undefined;

export const grantsFor = (node: GraphNode | undefined, context: Context) =>
  (node && context.ports[nodeKey(node)]?.grants) ??
  operationOf(node, context)?.grants ??
  [];

// A step whose definition a person writes, so it is worth saving for reuse.
export const reusable = (node: GraphNode) =>
  node.kind !== "operation"
    ? undefined
    : ["function", "custom-function"].includes(node.operation)
      ? "function"
      : ["agent", "company-specialist"].includes(node.operation)
        ? "agent"
        : undefined;

export const bodyOf = (node: GraphNode | undefined, context: Context) =>
  node && node.kind !== "operation"
    ? context.revisions[graphKey(node.body.graph, node.body.revision)]
    : undefined;

// Every operation a step runs, including those inside nested graphs, with the
// access it needs.
export function operationsIn(
  node: GraphNode,
  context: Context,
): CatalogEntry[] {
  const own = operationOf(node, context);
  if (own) return [{ ...own, grants: grantsFor(node, context) }];
  return (bodyOf(node, context)?.nodes ?? []).flatMap((n) =>
    operationsIn(n, context),
  );
}

export function portsOf(
  nodeId: string,
  definition: GraphDefinition,
  ports: Record<string, Ports>,
): Ports {
  if (nodeId === "input") return { inputs: {}, outputs: definition.inputs };
  if (nodeId === "output") return { inputs: definition.outputs, outputs: {} };
  const node = definition.nodes.find((n) => n.id === nodeId);
  return (node && ports[nodeKey(node)]) ?? { inputs: {}, outputs: {} };
}

export function reaches(edges: GraphEdge[], from: string, to: string) {
  const seen = new Set([from]);
  for (const at of seen) {
    if (at === to) return true;
    for (const e of edges) if (e.from.node === at) seen.add(e.to.node);
  }
  return false;
}

export function titleOf(nodeId: string, definition: GraphDefinition) {
  if (nodeId === "input") return "Graph inputs";
  if (nodeId === "output") return "Graph outputs";
  return definition.nodes.find((n) => n.id === nodeId)?.title ?? nodeId;
}

export const newEdgeId = () => "e-" + crypto.randomUUID().slice(0, 13);

export function connect(
  definition: GraphDefinition,
  from: GraphEdge["from"],
  to: GraphEdge["to"],
  ports: Record<string, Ports>,
): { edge: GraphEdge } | { error: string } {
  const out = portsOf(from.node, definition, ports).outputs[from.port];
  const into = portsOf(to.node, definition, ports).inputs[to.port];
  if (!out || !into) return { error: "That port is no longer here." };
  if (out.type !== into.type)
    return {
      error: `${titleOf(to.node, definition)} takes ${into.type}, but ${from.port} gives ${out.type}.`,
    };
  if (
    definition.edges.some(
      (e) =>
        e.from.node === from.node &&
        e.from.port === from.port &&
        e.to.node === to.node &&
        e.to.port === to.port,
    )
  )
    return { error: "Those ports are already connected." };
  if (reaches(definition.edges, to.node, from.node))
    return {
      error: "Steps cannot point backwards. Add a loop to repeat them.",
    };
  return { edge: { id: newEdgeId(), from, to } };
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, v]) => [k, stable(v)]),
    );
  return value;
}
const text = (value: unknown) => JSON.stringify(stable(value));
const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);

export const digest = (d: GraphDefinition) =>
  text({
    ...d,
    nodes: [...d.nodes].sort(byId),
    edges: [...d.edges].sort(byId),
  });

export function changes(before: Draft, after: Draft) {
  const program: string[] = [];
  for (const [name, old, now] of [
    ["step", before.definition.nodes, after.definition.nodes],
    ["connection", before.definition.edges, after.definition.edges],
  ] as [string, { id: string }[], { id: string }[]][]) {
    const prior = new Map(old.map((x) => [x.id, x]));
    const kept = new Set(now.map((x) => x.id));
    for (const [count, verb] of [
      [now.filter((x) => !prior.has(x.id)).length, "added"],
      [old.filter((x) => !kept.has(x.id)).length, "removed"],
      [
        now.filter((x) => prior.has(x.id) && text(prior.get(x.id)) !== text(x))
          .length,
        "edited",
      ],
    ] as [number, string][])
      if (count)
        program.push(`${count} ${name}${count > 1 ? "s" : ""} ${verb}`);
  }
  const details = ({ definition: d }: Draft) =>
    text([d.name, d.inputs, d.outputs]);
  if (text(before.definition.dashboard) !== text(after.definition.dashboard))
    program.push("dashboard edited");
  if (details(before) !== details(after)) program.push("graph details edited");
  const moved = Object.keys(after.layout).filter(
    (k) => before.layout[k] && text(before.layout[k]) !== text(after.layout[k]),
  ).length;
  return { program, moved };
}

// Gives a position to every card that has none, to the right of what feeds it.
export function nativeCard(node: GraphNode) {
  return (
    node.kind === "operation" &&
    (node.operation === "company-specialist" ||
      (node.operation === "agent" && node.revision >= 3))
  );
}
export const teamCanvas = (graph: GraphDefinition) =>
  graph.nodes.length > 1 && graph.nodes.every(nativeCard);

export const eventTrigger = (node: GraphNode) =>
  node.kind === "operation" && node.operation === "event";

export const showGraphInputs = (graph: GraphDefinition) =>
  Object.keys(graph.inputs).length > 0 ||
  graph.edges.some((edge) => edge.from.node === "input") ||
  (!graph.nodes.some(eventTrigger) &&
    (!graph.nodes.length || !graph.nodes.every(nativeCard)));

export function place(
  definition: GraphDefinition,
  layout: GraphLayout,
): GraphLayout {
  const next: GraphLayout = {};
  const team = teamCanvas(definition);
  const waiting = new Set([
    ...(showGraphInputs(definition) ? ["input"] : []),
    ...definition.nodes.map((n) => n.id),
  ]);
  if (Object.keys(definition.outputs).length) waiting.add("output");
  for (const key of waiting)
    if (layout[key]) {
      next[key] = layout[key];
      waiting.delete(key);
    }
  while (waiting.size) {
    const sources = (key: string) =>
      definition.edges.filter((e) => e.to.node === key).map((e) => e.from.node);
    const key =
      [...waiting].find((k) => sources(k).every((x) => !waiting.has(x))) ??
      [...waiting][0];
    waiting.delete(key);
    const before = sources(key).flatMap((x) => next[x] ?? []);
    let { x, y } = before.length
      ? {
          x: Math.max(...before.map((p) => p.x)) + (team ? 345 : 285),
          y: team
            ? (Math.min(...before.map((p) => p.y)) +
                Math.max(...before.map((p) => p.y))) /
              2
            : before[0].y,
        }
      : { x: 40, y: 80 };
    // An input supplied after placing the agent belongs before its consumer.
    if (key === "input" && !layout.input) {
      const consumers = definition.edges.flatMap(({ from, to }) =>
        from.node === "input" && next[to.node] ? [next[to.node]] : [],
      );
      if (consumers.length) {
        x = Math.min(...consumers.map((p) => p.x)) - 345;
        y = consumers[0].y;
      }
    }
    if (key === "output" && team)
      x = Math.max(x, ...Object.values(next).map((p) => p.x + 345));
    x = Math.round(x);
    y = Math.round(y);
    while (
      Object.values(next).some(
        (p) =>
          Math.abs(p.x - x) < (team ? 290 : 240) &&
          Math.abs(p.y - y) < (team ? 270 : 150),
      )
    )
      y += team ? 295 : 190;
    next[key] = { x, y };
  }
  return next;
}

export const samePath = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

export const startsWith = (
  path: readonly string[],
  prefix: readonly string[],
) => prefix.every((x, i) => path[i] === x);

export const statusAt = (trace: TraceEvent[], path: readonly string[]) =>
  trace.findLast((t) => samePath(t.path, path));

// The distinct passes or items seen directly under a loop or foreach card.
export const runsUnder = (trace: TraceEvent[], path: readonly string[]) => [
  ...new Set(
    trace.flatMap((t) =>
      t.path.length > path.length &&
      startsWith(t.path, path) &&
      /^(pass|item):/.test(t.path[path.length])
        ? [t.path[path.length]]
        : [],
    ),
  ),
];

export const words = (name: string) =>
  name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
