import { z } from "zod";
import type {
  GraphDefinition,
  GraphNode,
  Json,
  OperationCatalog,
} from "./contract";
import { findGraph, type Library } from "./graph";
import { compileWorkflow } from "./langgraph";
import { BudgetExceeded, LeaseLost, type Note } from "./storage";

type Values = Record<string, Json>;
type Path = readonly string[];
type OperationNode = Extract<GraphNode, { kind: "operation" }>;
type Incoming = (
  input: string,
) => { node: OperationNode; port: string } | undefined;
type ForeachNode = Extract<GraphNode, { kind: "foreach" }>;

// The live host owns the journal. Replay uses a read-only host.
export interface Host {
  readonly signal: AbortSignal;
  operation(
    node: OperationNode,
    path: Path,
    inputs: Values,
    incoming: Incoming,
  ): Promise<{ port: string; value: Json }>;
  note(note: Note): Promise<void>;
  collected?(path: Path): string | undefined;
  replayedFailure?(path: Path): string | undefined;
}

export type ItemResult =
  | { key: string; status: "complete"; value: Json }
  | { key: string; status: "failed" | "skipped" | "cancelled"; error: string };

const itemsSchema = z.array(
  z.strictObject({ key: z.string().min(1).max(200), value: z.json() }),
);

// Holds and replay gaps are control flow, never failed foreach items.
export class Held extends Error {}
export function pause(): never {
  throw new Held();
}

export class Failure extends Error {
  constructor(
    readonly path: Path,
    message: string,
    readonly blocked: boolean,
  ) {
    super(message);
  }
}

const parallelism = 32;

// Always drain work in flight, including on cancellation. Report failures in
// definition order. An outstanding review must remain answerable first.
async function parallel<T, R>(
  list: T[],
  limit: number,
  visit: (item: T, index: number) => Promise<R>,
  stopOnFailure = false,
): Promise<R[]> {
  let next = 0;
  let stopped = false;
  const results: R[] = [];
  const errors: { index: number; error: unknown }[] = [];
  async function worker() {
    while (!stopped && next < list.length) {
      const index = next++;
      try {
        results[index] = await visit(list[index], index);
      } catch (error) {
        errors.push({ index, error });
        if (
          !(error instanceof Held) &&
          (stopOnFailure || !(error instanceof Failure))
        )
          stopped = true;
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, list.length) }, worker),
  );
  settle(errors);
  return results;
}

function settle(errors: { index: number; error: unknown }[]) {
  if (errors.length) {
    errors.sort((a, b) => a.index - b.index);
    const first =
      errors.find(
        ({ error }) => !(error instanceof Failure || error instanceof Held),
      ) ??
      errors.find(({ error }) => error instanceof Held) ??
      errors.find(({ error }) => error instanceof Failure && !error.blocked) ??
      errors[0];
    throw first.error;
  }
}

/** LangGraph schedules the pinned cards. Studio journals each operation.
 * Body calls have their own input/port maps and share only the host and limit.
 */
export class Program {
  private readonly graphs = new Map<
    GraphDefinition,
    ReturnType<typeof compileWorkflow>
  >();
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(
    private readonly library: Library,
    private readonly catalog: OperationCatalog,
    private readonly host: Host,
  ) {}

  private async guard<T>(path: Path, fn: () => Promise<T>): Promise<T> {
    this.host.signal.throwIfAborted();
    try {
      return await fn();
    } catch (error) {
      if (
        error instanceof Held ||
        error instanceof Failure ||
        error instanceof LeaseLost ||
        this.host.signal.aborted
      )
        throw error;
      const message = (
        error instanceof Error ? error.message : "Unknown error"
      ).slice(0, 500);
      const blocked = error instanceof BudgetExceeded;
      await this.host.note({
        path,
        status: blocked ? "blocked" : "failed",
        summary: message,
      });
      throw new Failure(path, message, blocked);
    }
  }

  async run(
    definition: GraphDefinition,
    inputs: Values,
    scope: Path = [],
  ): Promise<Values> {
    const settled = new Map<string, Values>([["input", inputs]]);
    const incoming = (id: string) =>
      definition.edges.filter(({ to }) => to.node === id);
    const read = (id: string) => {
      const values: Values = {};
      for (const { from, to } of incoming(id)) {
        const source = settled.get(from.node)!;
        if (!Object.hasOwn(source, from.port)) continue;
        if (Object.hasOwn(values, to.port))
          throw Error(`Input "${to.port}" received two values`);
        values[to.port] = source[from.port];
      }
      return values;
    };

    let compiled = this.graphs.get(definition);
    if (!compiled) {
      compiled = compileWorkflow(definition, this.library, this.catalog);
      this.graphs.set(definition, compiled);
    }
    const stops = await compiled.invoke(
      Object.keys(inputs),
      async (node, skipped) => {
        const path = [...scope, node.id];
        const outputs = await this.guard(path, async () => {
          // Read even on a skip so a duplicate arrival still fails closed.
          const values = read(node.id);
          if (skipped) {
            await this.host.note({
              path,
              status: "skipped",
              summary: "A required input was skipped",
              once: true,
            });
            return {};
          }
          // Resolve the edge that actually delivered this input. Never look
          // through graph inputs, subgraphs, siblings or previous iterations.
          return this.execute(node, path, values, (input) => {
            const edge = incoming(node.id).find(
              ({ from, to }) =>
                to.port === input &&
                Object.hasOwn(settled.get(from.node)!, from.port),
            );
            if (!edge || edge.from.node === "input") return;
            const producer = definition.nodes.find(
              (n) => n.id === edge.from.node,
            );
            if (producer?.kind === "operation")
              return { node: producer, port: edge.from.port };
          });
        });
        settled.set(node.id, outputs);
        return Object.keys(outputs);
      },
      parallelism,
    );
    settle(stops);
    return this.guard(scope, async () => {
      const outputs = read("output");
      for (const [name, { required }] of Object.entries(definition.outputs))
        if (required && !Object.hasOwn(outputs, name))
          throw Error(`Required output "${name}" was not produced`);
      return outputs;
    });
  }

  private async execute(
    node: GraphNode,
    path: Path,
    inputs: Values,
    incoming: Incoming,
  ): Promise<Values> {
    if (node.kind === "operation") {
      // Never hold a slot while waiting for a nested graph to acquire one.
      if (this.active < parallelism) this.active++;
      else await new Promise<void>((resolve) => this.waiting.push(resolve));
      try {
        this.host.signal.throwIfAborted();
        const { port, value } = await this.host.operation(
          node,
          path,
          inputs,
          incoming,
        );
        return { [port]: value };
      } finally {
        const next = this.waiting.shift();
        if (next) next();
        else this.active--;
      }
    }
    const body = findGraph(this.library, node.body)!;
    if (node.kind === "foreach") return this.each(node, body, path, inputs);

    await this.host.note({
      path,
      status: "running",
      summary: node.title,
      once: true,
    });
    if (node.kind === "subgraph") {
      const outputs = await this.run(body, inputs, path);
      await this.host.note({
        path,
        status: "complete",
        summary: node.title,
        once: true,
      });
      return outputs;
    }
    for (let pass = 1; ; pass++) {
      const outputs = await this.run(body, inputs, [...path, "pass:" + pass]);
      const fired = Object.keys(outputs);
      if (fired.length !== 1)
        throw Error(
          `Pass ${pass} must produce exactly one of "continue" or "complete"`,
        );
      if (fired[0] === "continue" && pass < node.maxIterations) {
        inputs = { ...inputs, state: outputs.continue };
        continue;
      }
      const port = fired[0] === "complete" ? "complete" : "exhausted";
      await this.host.note({
        path,
        status: "complete",
        port,
        summary: `${pass} of ${node.maxIterations} passes`,
        once: true,
      });
      return { [port]: outputs[fired[0]] };
    }
  }

  private async each(
    node: ForeachNode,
    body: GraphDefinition,
    scope: Path,
    inputs: Values,
  ): Promise<Values> {
    const { items, ...constants } = inputs;
    const list = itemsSchema.parse(items);
    if (list.length > node.maxItems)
      throw Error(
        `Received ${list.length} items; the limit is ${node.maxItems}`,
      );
    const keys = new Set<string>();
    for (const { key } of list) {
      if (keys.has(key)) throw Error(`Duplicate item key "${key}"`);
      keys.add(key);
    }
    await this.host.note({
      path: scope,
      status: "running",
      summary: list.length + " items",
      once: true,
    });
    const stop = node.onItemFailure === "stop";
    const results = await parallel(
      list,
      node.concurrency,
      async ({ key, value }): Promise<ItemResult> => {
        const path = [...scope, "item:" + key];
        // Only collect mode commits a terminal item failure. A stop-mode leaf
        // is eligible again on explicit retry, with its prior effects intact.
        const failed = !stop ? this.host.collected?.(path) : undefined;
        if (failed !== undefined)
          return { key, status: "failed", error: failed };
        await this.host.note({
          path,
          status: "running",
          summary: key,
          once: true,
        });
        try {
          const outputs = await this.run(
            body,
            { ...constants, item: value },
            path,
          );
          await this.host.note({
            path,
            status: "complete",
            summary: key,
            once: true,
          });
          return Object.hasOwn(outputs, "result")
            ? { key, status: "complete", value: outputs.result }
            : { key, status: "skipped", error: "The body produced no result" };
        } catch (error) {
          if (stop || !(error instanceof Failure)) throw error;
          if (error.path.length > path.length)
            await this.host.note({
              path,
              status: "failed",
              summary: error.message,
            });
          // Old workers recorded whichever failure arrived first. Replaying
          // the children still checks their outcomes, including successful siblings.
          return {
            key,
            status: "failed",
            error: this.host.replayedFailure?.(path) ?? error.message,
          };
        }
      },
      stop,
    );
    const count = (status: ItemResult["status"]) =>
      results.filter((item) => item.status === status).length;
    await this.host.note({
      path: scope,
      status: "complete",
      port: "results",
      summary: `${count("complete")} complete, ${count("failed")} failed, ${count("skipped")} skipped`,
      once: true,
    });
    return { results };
  }
}
