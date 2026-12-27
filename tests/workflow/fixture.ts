import { z } from "zod";
import {
  operationKey,
  type GraphDefinition,
  type GraphNode,
  type Json,
  type Operation,
  type OperationCatalog,
  type Port,
} from "../../lib/workflow/contract";

export const port = (type: string, required = true): Port => ({
  type,
  required,
});
export const number = port("number");
export const maybe = port("number", false);

export function operation(
  id: string,
  ports: ReturnType<Operation["ports"]>,
  run: Operation["run"],
  rest: Partial<Operation> = {},
): Operation {
  return {
    id,
    revision: 1,
    title: id,
    description: id,
    config: z.strictObject({}),
    defaultConfig: {},
    ports: () => ports,
    effect: "pure",
    grants: [],
    run,
    ...rest,
  };
}
export const emit = (value: Json, name = "out") => ({
  type: "emit" as const,
  port: name,
  value,
  summary: name,
});
export const catalogOf = (...operations: Operation[]): OperationCatalog =>
  new Map(operations.map((o) => [operationKey(o.id, o.revision), o]));

export const op = (
  id: string,
  name = id,
  config: Record<string, Json> = {},
): GraphNode => ({
  id,
  title: id,
  brief: "",
  kind: "operation",
  operation: name,
  revision: 1,
  config,
});
export const body = (
  id: string,
  kind: "subgraph" | "loop" | "foreach",
  graph: string,
  rest: object = {},
) =>
  ({
    id,
    title: id,
    brief: "",
    kind,
    body: { graph, revision: 1 },
    ...rest,
  }) as GraphNode;

/** Edges are written "a.out > b.in". */
export function graph(
  id: string,
  inputs: Record<string, Port>,
  outputs: Record<string, Port>,
  nodes: GraphNode[],
  edges: string[],
): GraphDefinition {
  return {
    schemaVersion: 1,
    id,
    name: id,
    inputs,
    outputs,
    nodes,
    edges: edges.map((text, index) => {
      const [from, to] = text.split(" > ").map((end) => {
        const [node, name] = end.split(".");
        return { node, port: name };
      });
      return { id: "e" + index, from, to };
    }),
  };
}

const single = { inputs: { in: number }, outputs: { out: number } };
export const threshold = operation(
  "threshold",
  { inputs: { in: number }, outputs: { high: number, low: number } },
  async (_, { config, inputs }) => {
    const { min } = config as { min: number };
    return emit(inputs.in, (inputs.in as number) >= min ? "high" : "low");
  },
  { config: z.strictObject({ min: z.number() }), defaultConfig: { min: 10 } },
);
export const add = operation(
  "add",
  single,
  async (_, { config, inputs }) =>
    emit((inputs.in as number) + (config as { by: number }).by),
  { config: z.strictObject({ by: z.number() }), defaultConfig: { by: 1 } },
);
export const both = operation(
  "both",
  { inputs: { a: number, b: number }, outputs: { out: number } },
  async (_, { inputs }) => emit((inputs.a as number) + (inputs.b as number)),
);
export const review = operation(
  "review",
  { inputs: { in: number }, outputs: { approved: number, rejected: number } },
  async (_, { inputs, decision }) =>
    decision
      ? emit(decision.value ?? inputs.in, decision.choice)
      : {
          type: "wait",
          reason: "Check this number",
          choices: ["approved", "rejected"],
          payload: inputs.in,
        },
);

/** Adds 4 to "state" until it reaches 10. */
export const climb = graph(
  "climb",
  { state: number },
  { continue: maybe, complete: maybe },
  [op("add", "add", { by: 4 }), op("check", "threshold", { min: 10 })],
  [
    "input.state > add.in",
    "add.out > check.in",
    "check.high > output.complete",
    "check.low > output.continue",
  ],
);
