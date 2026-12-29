import { z } from "zod";
import type { GraphDefinition, GraphNode } from "./contract";
import { findGraph, type Library } from "./graph";
import type { RunInspection } from "./run-inspection";

// Shared with the Studio command. Only the server supplies observations.
const port = z.string().regex(/^[a-z][a-zA-Z0-9]{0,39}$/);
const state = z.strictObject({
  status: z.enum(["complete", "skipped", "abstained"]),
  port: port.nullable(),
  invocations: z.int().positive(),
});
const check = z.strictObject({
  path: z
    .array(z.string().regex(/^(?:[a-z][a-z0-9-]{0,63}|item:\*|pass:\*)$/))
    .min(1)
    .max(32),
  expected: z.array(state).min(1).max(32),
});
export const routeEvaluationInput = z.strictObject({
  cases: z
    .array(
      z.strictObject({
        run: z.string().regex(/^run-[a-f0-9-]{36}$/),
        checks: z.array(check).min(1).max(32),
      }),
    )
    .min(1)
    .max(20),
});
export type RouteCheck = z.infer<typeof check>;
type Pins = { root: GraphDefinition; library: Library };

// Every operation and loop exit must be wired for a graph to start. Use the
// frozen edges rather than asking today's catalogue to reinterpret a card.
function choice(graph: GraphDefinition, node: GraphNode, path: string[]) {
  const ports: (string | null)[] =
    node.kind === "subgraph"
      ? [null]
      : node.kind === "foreach"
        ? ["results"]
        : [
            ...new Set(
              graph.edges
                .filter((e) => e.from.node === node.id)
                .map((e) => e.from.port),
            ),
          ].sort();
  const stop =
    node.kind !== "operation"
      ? null
      : node.operation === "agent"
        ? "unanswered"
        : node.operation === "company-specialist"
          ? "unknown"
          : null;
  return { path, ports, stop };
}
const marker = (node: GraphNode) =>
  node.kind === "foreach" ? "item:*" : node.kind === "loop" ? "pass:*" : null;

function resolve(pins: Pins, path: string[]) {
  let graph: GraphDefinition | undefined = pins.root;
  for (let i = 0; graph && i < path.length; i++) {
    const node: GraphNode | undefined = graph.nodes.find(
      (n) => n.id === path[i],
    );
    if (!node) return;
    if (i === path.length - 1) return choice(graph, node, path);
    if (node.kind === "operation") return;
    const step = marker(node);
    if (step && path[++i] !== step) return;
    graph = findGraph(pins.library, node.body);
  }
}

// A reusable body can occur at exponentially many paths. Bound the picker
// independently of the trace. MCP can address a path directly.
export function routeChoices(pins: Pins) {
  const cards: ReturnType<typeof choice>[] = [];
  const queue = [{ graph: pins.root, prefix: [] as string[] }];
  let remaining = 4096;
  let limited = false;
  for (const { graph, prefix } of queue) {
    for (const node of graph.nodes) {
      if (cards.length === 256) return { cards, limited: true };
      const path = [...prefix, node.id];
      const card = choice(graph, node, path);
      remaining -= card.ports.length;
      if (remaining < 0) return { cards, limited: true };
      cards.push(card);
      if (node.kind === "operation") continue;
      const child = findGraph(pins.library, node.body);
      const step = marker(node);
      const next = step ? [...path, step] : path;
      if (child && next.length < 32) queue.push({ graph: child, prefix: next });
      else limited = true;
    }
  }
  return { cards, limited };
}

// One measurement is the complete distribution at one structural path.
// Never compare a single favourable exit while ignoring its siblings.
export function checkRoutes(
  context: Pins & { report: RunInspection },
  checks: RouteCheck[],
) {
  const { routes, omittedGroups } = context.report;
  const seen = new Set<string>();
  return checks.map(({ path, expected }) => {
    const key = JSON.stringify(path);
    if (seen.has(key))
      throw Error("Duplicate card path. Group all expected exits together.");
    seen.add(key);
    const card = resolve(context, path);
    if (!card) throw Error("Choose a card path on the saved graph revision.");
    const names = new Set<string>();
    for (const row of expected) {
      if (
        row.status === "skipped"
          ? row.port !== null
          : !card.ports.includes(row.port) ||
            (row.status === "abstained" &&
              (!card.stop || row.port !== card.stop))
      )
        throw Error("Choose an exit recorded by this card's contract.");
      const name = row.status === "skipped" ? "skip" : "port:" + row.port;
      if (names.has(name))
        throw Error("Duplicate exit. Give its total count once.");
      names.add(name);
    }
    const observed = omittedGroups
      ? []
      : routes
          .filter((r) => JSON.stringify(r.path) === key)
          .map(({ status, port, invocations }) => ({
            status,
            port,
            invocations,
          }))
          .sort((a, b) =>
            (a.status + ":" + a.port).localeCompare(b.status + ":" + b.port),
          );
    const result = (
      outcome: "matched" | "mismatched" | "unscorable",
      reason?: string,
    ) => ({ path, expected, observed, outcome, ...(reason && { reason }) });
    if (omittedGroups)
      return result(
        "unscorable",
        "Trace truncated. The full route distribution is unavailable.",
      );
    if (!observed.length)
      return result(
        "unscorable",
        "No recorded invocation. A missing path cannot establish a skip.",
      );
    if (
      observed.some((r) =>
        r.status === "complete"
          ? !card.ports.includes(r.port)
          : r.port !== null ||
            !["skipped", "failed", "blocked", "cancelled"].includes(r.status),
      )
    )
      return result("unscorable", "Incomplete or inconsistent recorded exit.");
    const same =
      expected.length === observed.length &&
      expected.every((e) =>
        observed.some(
          (o) =>
            o.port === e.port &&
            o.invocations === e.invocations &&
            o.status === (e.status === "abstained" ? "complete" : e.status),
        ),
      );
    if (!same) return result("mismatched");
    // A budget stop or invalid reply can take the same exit as an intentional
    // abstention. A structural trace has no trusted record of intent.
    if (expected.some((e) => e.status === "abstained"))
      return result(
        "unscorable",
        "The exit matches. Deliberate abstention cannot be verified from this trace.",
      );
    return result("matched");
  });
}
