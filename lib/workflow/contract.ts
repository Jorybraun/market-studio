import { dashboard } from "./dashboard";
import { z } from "zod";

export const id = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const portName = z.string().regex(/^[a-z][a-zA-Z0-9]{0,39}$/);
const revision = z.int().positive();
const title = z.string().trim().min(1).max(120);

// Edges are valid only between ports with the same type name.
export const port = z.strictObject({
  type: z.string().min(1).max(200),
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
  // The body has an input port "state" and optional outputs "continue" and
  // "complete". Exactly one fires per pass. "continue" replaces only "state";
  // other inputs stay constant. The loop exits by "complete" or "exhausted".
  // "state", "continue" and "exhausted" share one type.
  z.strictObject({
    ...base,
    kind: z.literal("loop"),
    body: graphRef,
    maxIterations: z.int().min(1).max(100),
  }),
  // Runs the body once per { key, value } in the input port "items". Other inputs
  // are constant. The output port "results" keeps input order and holds each
  // item's key, status, and value or error. Duplicate keys fail before any run.
  z.strictObject({
    ...base,
    kind: z.literal("foreach"),
    body: graphRef,
    maxItems: z.int().min(1).max(10000),
    concurrency: z.int().min(1).max(20),
    onItemFailure: z.enum(["collect", "stop"]),
  }),
]);

const endpoint = z.strictObject({ node: id, port: portName });
// The reserved node ids "input" and "output" are the graph's own ports.
export const edge = z.strictObject({ id, from: endpoint, to: endpoint });

const unique = (items: { id: string }[]) =>
  new Set(items.map((item) => item.id)).size === items.length;

export const graphDefinition = z.strictObject({
  schemaVersion: z.literal(1),
  dashboard: dashboard.optional(),
  id,
  name: title,
  inputs: ports,
  outputs: ports,
  nodes: z
    .array(node)
    .max(200)
    .refine(unique, "Duplicate node ID")
    .refine(
      (nodes) => !nodes.some((n) => n.id === "input" || n.id === "output"),
      "Reserved node ID",
    ),
  edges: z.array(edge).max(1000).refine(unique, "Duplicate edge ID"),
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

export type EffectResult<T extends Json> = {
  value: T;
  // Null when the provider did not report a cost.
  costMicros: number | null;
  receipt: Json;
};

export type OperationContext = {
  runId: string;
  // Read-only run ceiling for review messages, never a grant to this card.
  readonly modelBudgetMicros?: number;
  // Fixed when the run starts. Use these instead of the clock or Math.random, so
  // a restart or replay gives the same result.
  asOf: string;
  seed: string;
  // What started the run. Null data means the event carried none.
  event: { type: string; payload: Json | null };
  // Node ids from the root graph, with "pass:<n>" for a loop and "item:<key>" for
  // a foreach.
  path: readonly string[];
  signal: AbortSignal;
  // A graph input alone cannot prove another operation obtained a result.
  hasModelEvidence?(fingerprint: string): Promise<boolean>;
  // Only for the saved-page reader. The host resolves the actual direct
  // collector in this invocation. No caller-selected journal keys or paths.
  collectionProof?(input: string): Promise<
    | {
        path: readonly string[];
        inputHash: string;
        seal: string;
      }
    | undefined
  >;
  // Every provider or model call goes through here. The runtime checks the grant,
  // reserves budget, and journals the result. Replay returns the journaled result.
  // A call with an unknown outcome is held and never sent again automatically.
  effect<T extends Json>(
    request: { key: string; grant: string; maxCostMicros: number; input: Json },
    call: (signal: AbortSignal) => Promise<EffectResult<T>>,
  ): Promise<T>;
};

export type OperationResult =
  | { type: "emit"; port: string; value: Json; summary: string }
  | {
      type: "wait";
      reason: string;
      choices: string[];
      payload: Json;
      // Takes this choice if nobody has answered in time. Survives restarts.
      timer?: { afterMs: number; choice: string };
    };

export type Operation = {
  id: string;
  revision: number;
  title: string;
  description: string;
  config: z.ZodType;
  // A valid starting config for a new card.
  defaultConfig: Record<string, Json>;
  // Resolved on the server from the card's parsed config, so an operator can
  // define routes and data types. Must be pure.
  // Each result emits on exactly one output port. That port is the route taken.
  ports(config: unknown): {
    inputs: Record<string, Port>;
    outputs: Record<string, Port>;
  };
  effect: EffectClass;
  grants: readonly string[];
  // The grants this config uses, when they depend on it. A subset of `grants`.
  needs?(config: unknown): readonly string[];
  // Set by an operation that starts its graph from an event.
  listens?(config: unknown): { event: string; type: string };
  // The version of what this config uses, such as a model. Each run pins it.
  pin?(config: unknown): string;
  // Bind a narrow claim digest to the journal key that generated it.
  modelEvidence?(value: Json): {
    fingerprint: string;
    key: string;
    model: string;
    fixture: boolean;
  }[];
  // Why this config cannot run on this server, if it cannot.
  unready?(config: unknown): string | undefined;
  run(
    context: OperationContext,
    call: {
      config: unknown;
      inputs: Record<string, Json>;
      // Set when a person resolves an earlier "wait" result.
      decision?: { choice: string; note: string; value?: Json };
    },
  ): Promise<OperationResult>;
};

export function grantsOf(operation: Operation, config: unknown) {
  const parsed = operation.needs && operation.config.safeParse(config);
  return parsed?.success ? operation.needs!(parsed.data) : operation.grants;
}

/** The events a graph starts from. A valid graph has at most one. */
export function listeners(graph: GraphDefinition, catalog: OperationCatalog) {
  return graph.nodes.flatMap((node) => {
    if (node.kind !== "operation") return [];
    const operation = catalog.get(operationKey(node.operation, node.revision));
    const config =
      operation?.listens && operation.config.safeParse(node.config);
    return config?.success
      ? [{ node: node.id, ...operation!.listens!(config.data) }]
      : [];
  });
}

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
  | "skipped"
  | "cancelled";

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
