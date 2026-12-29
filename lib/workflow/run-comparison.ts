import type { GraphDefinition } from "./contract";
import { digest } from "./json";
import { inspectionContext, type RunInspection } from "./run-inspection";
import type { WorkflowStorage } from "./storage";

type Route = RunInspection["routes"][number];
type RouteState = Omit<Route, "path">;

// Group by redacted path rather than array position. Two invocations of one
// card may exit on different ports, and concurrent branches may finish in
// different orders even on a byte-identical replay.
function grouped(routes: Route[]) {
  const groups = new Map<string, { path: string[]; states: RouteState[] }>();
  for (const { path, ...state } of routes) {
    const key = JSON.stringify(path);
    const entry = groups.get(key) ?? { path, states: [] };
    entry.states.push(state);
    groups.set(key, entry);
  }
  for (const { states } of groups.values()) {
    states.sort(
      (a, b) =>
        a.status.localeCompare(b.status) ||
        (a.port ?? "").localeCompare(b.port ?? ""),
    );
  }
  return groups;
}

export function changedRoutes(
  before: Pick<RunInspection, "routes" | "omittedGroups">,
  after: Pick<RunInspection, "routes" | "omittedGroups">,
) {
  const routes: {
    path: string[];
    before: RouteState[];
    after: RouteState[];
  }[] = [];
  // Never infer that a path disappeared when the inspection ran out of space.
  if (before.omittedGroups || after.omittedGroups)
    return { partial: true, routes };
  const a = grouped(before.routes);
  const b = grouped(after.routes);
  for (const key of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    const left = a.get(key);
    const right = b.get(key);
    const prev = left?.states ?? [];
    const next = right?.states ?? [];
    if (digest(prev) !== digest(next))
      routes.push({ path: (left ?? right)!.path, before: prev, after: next });
  }
  return { partial: false, routes };
}

function graphChanges(before: GraphDefinition, after: GraphDefinition) {
  const nodes = (g: GraphDefinition) =>
    new Map(g.nodes.map((n) => [n.id, digest(n)]));
  const wiring = (g: GraphDefinition) =>
    digest({
      inputs: g.inputs,
      outputs: g.outputs,
      edges: g.edges.map(({ from, to }) => digest({ from, to })).sort(),
    });
  const a = nodes(before);
  const b = nodes(after);
  return {
    cards: {
      added: [...b.keys()].filter((k) => !a.has(k)).sort(),
      removed: [...a.keys()].filter((k) => !b.has(k)).sort(),
      changed: [...a.keys()]
        .filter((k) => b.has(k) && a.get(k) !== b.get(k))
        .sort(),
    },
    wiringChanged: wiring(before) !== wiring(after),
  };
}

// Compare saved authority separately from observed calls. Even an unused
// grant matters. Neither its identifier nor the amount leaves the server.
function grantChanges(
  before: ReadonlyMap<string, number> | undefined,
  after: ReadonlyMap<string, number> | undefined,
) {
  if (!before || !after) return null;
  const diff = { added: 0, removed: 0, limitsRaised: 0, limitsLowered: 0 };
  for (const [id, limit] of before) {
    const next = after.get(id);
    if (next === undefined) diff.removed++;
    else if (next > limit) diff.limitsRaised++;
    else if (next < limit) diff.limitsLowered++;
  }
  for (const id of after.keys()) if (!before.has(id)) diff.added++;
  return diff;
}

const counts = ({
  revision,
  invocations,
  effects,
  decisions,
  handoffs,
  omittedGroups,
}: RunInspection) => ({
  revision,
  invocations,
  effects,
  decisions,
  handoffs,
  omittedGroups,
});

// This is a comparison of observations, not an inference about their cause.
// Never fall back to the latest revision or to the current server's data mode.
export async function compareRuns(
  storage: WorkflowStorage,
  before: string,
  after: string,
) {
  if (before === after) throw Error("Choose two different runs.");
  const a = await inspectionContext(storage, before);
  const b = await inspectionContext(storage, after);
  if (
    !a ||
    !b ||
    a.report.status !== "complete" ||
    b.report.status !== "complete" ||
    a.report.graph !== b.report.graph ||
    (a.report.mode !== "live" && a.report.mode !== "test") ||
    a.report.mode !== b.report.mode
  )
    throw Error(
      "Choose two completed runs of one graph with the same recorded data mode.",
    );
  const mode: "test" | "live" = a.report.mode;
  return {
    graph: a.report.graph,
    mode,
    before: counts(a.report),
    after: counts(b.report),
    runtimePinsChanged: a.runtimeFingerprint !== b.runtimeFingerprint,
    grantChanges: grantChanges(a.grants, b.grants),
    ...graphChanges(a.root, b.root),
    ...changedRoutes(a.report, b.report),
  };
}

export type RunComparison = Awaited<ReturnType<typeof compareRuns>>;
