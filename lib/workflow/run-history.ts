import type { GraphDefinition } from "./contract";
import {
  findGraph,
  graphKey,
  loadLibrary,
  type GraphRef,
  type Library,
} from "./graph";
import { digest } from "./json";
import type { Manifest } from "./manifest";
import type { Hold, Run, WorkflowStorage } from "./storage";

export async function pinnedGraphs(
  storage: Pick<WorkflowStorage, "graph">,
  { graph, revision, manifest }: GraphRef & { manifest: Manifest },
) {
  const load = async (ref: GraphRef) => {
    const saved = await storage.graph(ref);
    if (
      saved?.id === ref.graph &&
      digest(saved) === manifest.graphs[graphKey(ref)]
    )
      return saved;
  };
  const root = await load({ graph, revision });
  if (!root) return;
  let invalid = false;
  const library = await loadLibrary(root, async (ref) => {
    const child = await load(ref);
    if (!child) invalid = true;
    return child;
  });
  if (!invalid) return { root, library };
}
type Pins = { root: GraphDefinition; library: Library };

type Origin = GraphRef & {
  output: string;
  path: string[];
  port: string;
  operation: string;
  operationRevision: number;
};

// A value match by itself proves nothing. Only follow an unambiguous terminal
// edge through plain subgraphs. Collections and loop exits transform results.
export async function recordedOutputs(
  storage: Pick<WorkflowStorage, "graph" | "outcome">,
  run: Run,
  checked?: Pins,
) {
  const outputOrigins: Origin[] = [];
  const unresolvedOutputs: string[] = [];
  if (
    run.status !== "complete" ||
    !run.outputs ||
    !Object.keys(run.outputs).length
  )
    return { outputOrigins, unresolvedOutputs };
  const pins = checked ?? (await pinnedGraphs(storage, run));
  for (const [output, value] of Object.entries(run.outputs)) {
    const path: string[] = [];
    let definition = pins?.root;
    let revision = run.revision;
    let port = output;
    const visited = new Set<string>();
    let origin: Origin | undefined;
    while (pins && definition && Object.hasOwn(definition.outputs, port)) {
      const graph = definition.id;
      const key = graphKey({ graph, revision });
      if (visited.has(key)) break;
      visited.add(key);
      const routes = definition.edges.filter(
        ({ to }) => to.node === "output" && to.port === port,
      );
      if (routes.length !== 1) break;
      const from = routes[0].from;
      const node = definition.nodes.find((n) => n.id === from.node);
      if (!node) break;
      path.push(node.id);
      port = from.port;
      if (node.kind === "subgraph") {
        definition = findGraph(pins.library, node.body);
        revision = node.body.revision;
        continue;
      }
      if (node.kind !== "operation") break;
      const event = await storage.outcome(run.id, path);
      if (
        event?.port === port &&
        event.path.length === path.length &&
        event.path.every((part, index) => part === path[index]) &&
        digest(event.value) === digest(value)
      ) {
        origin = {
          output,
          path,
          graph,
          revision,
          port,
          operation: node.operation,
          operationRevision: node.revision,
        };
      }
      break;
    }
    if (origin) outputOrigins.push(origin);
    else unresolvedOutputs.push(output);
  }
  return { outputOrigins, unresolvedOutputs };
}

export type DecisionRow = {
  path: string;
  kind: Hold["kind"];
  actor: "operator" | "agent" | "timer" | "other";
  choice: string | null;
  decided_at: string | null;
};

function waitKind(pins: Pins, path: string[]): "handoff" | "reply" | "wait" {
  let graph: GraphDefinition | undefined = pins.root;
  for (let i = 0; i < path.length; i++) {
    const node = graph?.nodes.find((n) => n.id === path[i]);
    if (!node) return "wait";
    if (node.kind === "operation") {
      if (i !== path.length - 1 || node.revision !== 1) return "wait";
      if (node.operation === "hand-off-draft") return "handoff";
      if (node.operation === "wait-for-reply") return "reply";
      return "wait";
    }
    if (node.kind === "foreach" && !path[++i]?.startsWith("item:"))
      return "wait";
    if (node.kind === "loop" && !path[++i]?.startsWith("pass:")) return "wait";
    graph = findGraph(pins.library, node.body);
  }
  return "wait";
}

const choices = new Set([
  "approved",
  "rejected",
  "needsResearch",
  "retry",
  "stop",
  "plan",
  "dismiss",
  "claimed",
  "sent",
  "failed",
  "replied",
  "noReply",
]);

// A sender claim and its eventual report belong to one concrete draft path.
// Never infer delivery from a hold, a workflow completion or a tool receipt.
export function decisionHistory(pins: Pins, rows: DecisionRow[]) {
  const decisions = {
    operator: 0,
    agent: 0,
    timer: 0,
    other: 0,
    pending: 0,
    retries: 0,
  };
  const handoffs = {
    offered: 0,
    claimed: 0,
    reportedSent: 0,
    reportedFailed: 0,
    unresolved: 0,
  };
  const drafts = new Map<string, (string | null)[]>();
  const recent: {
    actor: DecisionRow["actor"];
    choice: string;
    at: string;
    kind: Hold["kind"] | "handoff" | "reply";
  }[] = [];
  for (const { path, kind, actor, choice, decided_at } of rows) {
    const action = kind === "wait" ? waitKind(pins, JSON.parse(path)) : kind;
    if (action === "handoff") {
      const events = drafts.get(path) ?? [];
      events.push(choice);
      drafts.set(path, events);
    }
    if (choice === null) {
      decisions.pending++;
      continue;
    }
    decisions[actor]++;
    if (kind === "effect" && choice === "retry") decisions.retries++;
    if (recent.length < 20 && decided_at)
      recent.push({
        actor,
        kind: action,
        choice: choices.has(choice) ? choice : "other",
        at: decided_at,
      });
  }
  for (const events of drafts.values()) {
    if (events.length === 1 && events[0] === null) handoffs.offered++;
    else if (events.length > 2 || !events.includes("claimed"))
      handoffs.unresolved++;
    else if (events.includes("sent")) handoffs.reportedSent++;
    else if (events.includes("failed")) handoffs.reportedFailed++;
    else if (events.length === 1 || events.includes(null)) handoffs.claimed++;
    else handoffs.unresolved++;
  }
  return { decisions, handoffs, recent };
}
