import { z } from "zod";

export const id = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const portName = z.string().regex(/^[a-z][a-zA-Z0-9]{0,39}$/);
const revision = z.int().positive();
const title = z.string().trim().min(1).max(120);

// Edges are valid only between ports with the same type name.
export const port = z.strictObject({
  type: z.string().min(1).max(80),
  required: z.boolean().default(true),
});
const ports = z.record(portName, port);
const graphRef = z.strictObject({ graph: id, revision });
const base = { id, title, brief: z.string().max(4000).default("") };

export const node = z.discriminatedUnion("kind", [
  z.strictObject({
    ...base,
    kind: z.literal("operation"),
    operation: id,
    revision,
    config: z.record(z.string(), z.json()),
  }),
  z.strictObject({ ...base, kind: z.literal("subgraph"), body: graphRef }),
  // The body has the output ports "continue" and "complete". A "continue" value
  // feeds the next iteration. The loop exits by "complete" or "exhausted".
  z.strictObject({
    ...base,
    kind: z.literal("loop"),
    body: graphRef,
    maxIterations: z.int().min(1).max(100),
  }),
]);

const endpoint = z.strictObject({ node: id, port: portName });
// The reserved node ids "input" and "output" are the graph's own ports.
export const edge = z.strictObject({ id, from: endpoint, to: endpoint });

export const graphDefinition = z.strictObject({
  schemaVersion: z.literal(1),
  id,
  name: title,
  inputs: ports,
  outputs: ports,
  nodes: z.array(node).max(200),
  edges: z.array(edge).max(1000),
});

// Stored beside the definition. Moving a card never creates a program revision.
export const graphLayout = z.record(
  id,
  z.strictObject({ x: z.number(), y: z.number() }),
);

export type Port = z.infer<typeof port>;
export type GraphNode = z.infer<typeof node>;
export type GraphEdge = z.infer<typeof edge>;
export type GraphDefinition = z.infer<typeof graphDefinition>;
export type GraphLayout = z.infer<typeof graphLayout>;
export type Json = z.infer<ReturnType<typeof z.json>>;

export type EffectClass = "pure" | "read" | "model" | "write";

export type OperationContext = {
  runId: string;
  // Node ids and loop iterations from the root graph to this node.
  path: readonly string[];
  signal: AbortSignal;
  // Every provider or model call goes through here. The runtime checks the grant,
  // reserves budget, and journals the result. Replay returns the journaled result.
  // A call with an unknown outcome is held and never sent again automatically.
  effect<T extends Json>(
    request: { key: string; grant: string; maxCostMicros: number; input: Json },
    call: (signal: AbortSignal) => Promise<T>,
  ): Promise<T>;
};

export type OperationResult =
  | { type: "emit"; port: string; value: Json; summary: string }
  | { type: "wait"; reason: string; choices: string[]; payload: Json };

export type Operation = {
  id: string;
  revision: number;
  title: string;
  description: string;
  config: z.ZodType;
  inputs: Record<string, Port>;
  // Each result emits on exactly one output port. That port is the route taken.
  outputs: Record<string, Port>;
  effect: EffectClass;
  grants: readonly string[];
  run(
    context: OperationContext,
    call: {
      config: unknown;
      inputs: Record<string, Json>;
      // Set when a person resolves an earlier "wait" result.
      decision?: { choice: string; note: string };
    },
  ): Promise<OperationResult>;
};

export type OperationCatalog = ReadonlyMap<string, Operation>;
export const operationKey = (operation: string, revision: number) =>
  operation + "@" + revision;

export type NodeStatus =
  | "planned"
  | "running"
  | "held"
  | "blocked"
  | "failed"
  | "complete"
  | "skipped";

export type TraceEvent = {
  sequence: number;
  runId: string;
  path: readonly string[];
  status: NodeStatus;
  attempt: number;
  port: string | null;
  summary: string;
  at: string;
};
