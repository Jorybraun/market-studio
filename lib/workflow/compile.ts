import type { RunnableConfig } from "@langchain/core/runnables";
import {
  Annotation,
  END,
  interrupt,
  isGraphBubbleUp,
  Send,
  START,
  StateGraph,
} from "@langchain/langgraph";
import type { BaseCheckpointSaver } from "@langchain/langgraph-checkpoint";
import { z } from "zod";
import type {
  GraphDefinition,
  GraphNode,
  Json,
  OperationCatalog,
} from "./contract";
import { findGraph, graphKey, nodePorts, type Library } from "./graph";
import { BudgetExceeded, LeaseLost, type Note } from "./storage";

type Values = Record<string, Json>;
type Path = readonly string[];
type OperationNode = Extract<GraphNode, { kind: "operation" }>;
type BodyNode = Exclude<GraphNode, OperationNode>;
type LoopNode = Extract<GraphNode, { kind: "loop" }>;
type ForeachNode = Extract<GraphNode, { kind: "foreach" }>;

// How a compiled graph reaches the outside. Live runs and replay differ only here.
export interface Host {
  readonly signal: AbortSignal;
  operation(
    node: OperationNode,
    path: Path,
    inputs: Values,
  ): Promise<{ port: string; value: Json }>;
  note(note: Note): Promise<void>;
}

export type Failure = { path: Path; message: string; blocked: boolean };

const parallelism = 32;
const maxErrorLength = 500;

const itemsSchema = z.array(
  z.strictObject({ key: z.string().min(1).max(200), value: z.json() }),
);

/** Leaves the graph at a checkpoint. Storage, not the resume value, says why. */
export function pause(): never {
  for (;;) interrupt("paused");
}

type Settled = { outputs: Values } | { skipped: true };
// The value of a foreach node's "results" port.
export type ItemResult =
  | { key: string; status: "complete"; value: Json }
  | { key: string; status: "failed" | "skipped" | "cancelled"; error: string };

const merge = <T>(a: Record<string, T>, b: Record<string, T>) => ({
  ...a,
  ...b,
});
// Node ids cannot contain "$" or ".", so channels and helper nodes never collide.
const State = Annotation.Root({
  $scope: Annotation<string[]>,
  $inputs: Annotation<Values>,
  $nodes: Annotation<Record<string, Settled>>({
    reducer: merge,
    default: () => ({}),
  }),
  $loops: Annotation<Record<string, { pass: number; state: Json }>>({
    reducer: merge,
    default: () => ({}),
  }),
  $items: Annotation<Record<string, Record<number, ItemResult>>>({
    reducer: (a, b) => {
      const next = { ...a };
      for (const [id, items] of Object.entries(b))
        next[id] = { ...next[id], ...items };
      return next;
    },
    default: () => ({}),
  }),
  $item: Annotation<{ index: number; key: string; inputs: Values } | null>,
  $outputs: Annotation<Values | null>,
});
type State = typeof State.State;
type Update = typeof State.Update;

const within = (path: Path, scope: Path) =>
  scope.every((part, index) => path[index] === part);

class Slots {
  private free: number;
  private readonly waiting: (() => void)[] = [];
  constructor(size: number) {
    this.free = size;
  }
  async use<T>(fn: () => Promise<T>) {
    if (this.free) this.free--;
    else await new Promise<void>((resolve) => this.waiting.push(resolve));
    try {
      return await fn();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.free++;
    }
  }
}

/** Compiles one pinned graph, and lazily each body it calls, to LangGraph. */
export class Program {
  failures: Failure[] = [];
  private readonly bodies = new Map<string, ReturnType<Program["compile"]>>();
  private readonly slots = new Map<string, Slots>();
  private readonly library: Library;
  private readonly catalog: OperationCatalog;
  private readonly host: Host;

  constructor(library: Library, catalog: OperationCatalog, host: Host) {
    this.library = library;
    this.catalog = catalog;
    this.host = host;
  }

  /** Runs from the last checkpoint, or from `inputs` when there is none. */
  async run(
    definition: GraphDefinition,
    inputs: Values,
    runId: string,
    checkpointer: BaseCheckpointSaver,
  ): Promise<Values | undefined> {
    const app = this.compile(definition, checkpointer);
    const config = {
      configurable: { thread_id: runId },
      durability: "sync" as const,
      maxConcurrency: parallelism,
      recursionLimit: steps(definition),
      signal: this.host.signal,
    };
    const started = await checkpointer.getTuple(config);
    let state = started && (await app.getState(config));
    if (!state || state.next.length) {
      await app.invoke(
        started ? null : { $scope: [], $inputs: inputs },
        config,
      );
      state = await app.getState(config);
    }
    if (state.next.length) return;
    return (state.values as State).$outputs ?? undefined;
  }

  private async fail(path: Path, error: unknown): Promise<never> {
    const message = (
      error instanceof Error ? error.message : "Unknown error"
    ).slice(0, maxErrorLength);
    const blocked = error instanceof BudgetExceeded;
    await this.host.note({
      path,
      status: blocked ? "blocked" : "failed",
      summary: message,
    });
    this.failures.push({ path, message, blocked });
    // Interrupting rather than throwing lets parallel branches finish and
    // checkpoint. Retrying resumes at this node.
    pause();
  }

  private async guard<T>(path: Path, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (
        isGraphBubbleUp(error) ||
        error instanceof LeaseLost ||
        this.host.signal.aborted
      )
        throw error;
      return this.fail(path, error);
    }
  }

  private async body(
    node: BodyNode,
    path: Path,
    inputs: Values,
    config: RunnableConfig,
  ): Promise<Values> {
    const definition = findGraph(this.library, node.body)!;
    const key = graphKey(node.body);
    if (!this.bodies.has(key)) this.bodies.set(key, this.compile(definition));
    const state = await this.bodies.get(key)!.invoke(
      { $scope: [...path], $inputs: inputs },
      {
        ...config,
        maxConcurrency: parallelism,
        recursionLimit: steps(definition),
      },
    );
    return (state as State).$outputs!;
  }

  private compile(
    definition: GraphDefinition,
    checkpointer?: BaseCheckpointSaver,
  ) {
    const incoming = (id: string) =>
      definition.edges.filter(({ to }) => to.node === id);
    const ports = new Map(
      definition.nodes.map((node) => [
        node.id,
        nodePorts(node, this.library, this.catalog),
      ]),
    );
    const read = (state: State, id: string) => {
      const values: Values = {};
      for (const { from, to } of incoming(id)) {
        const settled = state.$nodes[from.node];
        const source =
          from.node === "input"
            ? state.$inputs
            : settled && "outputs" in settled
              ? settled.outputs
              : {};
        if (!Object.hasOwn(source, from.port)) continue;
        if (Object.hasOwn(values, to.port))
          throw Error(`Input "${to.port}" received two values`);
        values[to.port] = source[from.port];
      }
      return values;
    };
    // Undefined when a required input was skipped upstream.
    const resolve = (state: State, id: string) => {
      const values = read(state, id);
      const missing = Object.entries(ports.get(id)!.inputs).some(
        ([name, { required }]) => required && !Object.hasOwn(values, name),
      );
      return missing ? undefined : values;
    };
    const skip = async (path: Path, id: string): Promise<Update> => {
      await this.host.note({
        path,
        status: "skipped",
        summary: "A required input was skipped",
        once: true,
      });
      return { $nodes: { [id]: { skipped: true } } };
    };
    const enter = (path: Path, summary: string) =>
      this.host.note({ path, status: "running", summary, once: true });

    const builder = new StateGraph(State);
    // Node names come from the saved graph, so they cannot be static types.
    const graph = builder as unknown as {
      addNode(
        name: string,
        fn: (state: State, config: RunnableConfig) => Promise<Update>,
      ): void;
      addEdge(from: string | string[], to: string): void;
      addConditionalEdges(
        from: string,
        route: (state: State) => string | Send[],
        targets: string[],
      ): void;
    };

    const single = (node: GraphNode) =>
      graph.addNode(node.id, async (state, config) => {
        const path = [...state.$scope, node.id];
        return this.guard(path, async () => {
          const inputs = resolve(state, node.id);
          if (!inputs) return skip(path, node.id);
          let outputs: Values;
          if (node.kind === "operation") {
            const { port, value } = await this.host.operation(
              node,
              path,
              inputs,
            );
            outputs = { [port]: value };
          } else {
            await enter(path, node.title);
            outputs = await this.body(node as BodyNode, path, inputs, config);
            await this.host.note({
              path,
              status: "complete",
              summary: node.title,
              once: true,
            });
          }
          return { $nodes: { [node.id]: { outputs } } };
        });
      });

    const loop = (node: LoopNode) => {
      const step = node.id + ".step";
      graph.addNode(step, async (state, config) => {
        const path = [...state.$scope, node.id];
        return this.guard(path, async () => {
          const inputs = resolve(state, node.id);
          if (!inputs) return skip(path, node.id);
          const prior = state.$loops[node.id];
          const pass = (prior?.pass ?? 0) + 1;
          await enter(path, node.title);
          const outputs = await this.body(
            node,
            [...path, "pass:" + pass],
            prior ? { ...inputs, state: prior.state } : inputs,
            config,
          );
          const fired = Object.keys(outputs);
          if (fired.length !== 1)
            throw Error(
              `Pass ${pass} must produce exactly one of "continue" or "complete"`,
            );
          if (fired[0] === "continue" && pass < node.maxIterations)
            return {
              $loops: { [node.id]: { pass, state: outputs.continue } },
            };
          const port = fired[0] === "complete" ? "complete" : "exhausted";
          await this.host.note({
            path,
            status: "complete",
            port,
            summary: `${pass} of ${node.maxIterations} passes`,
            once: true,
          });
          return {
            $nodes: { [node.id]: { outputs: { [port]: outputs[fired[0]] } } },
          };
        });
      });
      graph.addNode(node.id, async () => ({}));
      graph.addConditionalEdges(
        step,
        (state) => (state.$nodes[node.id] ? node.id : step),
        [step, node.id],
      );
    };

    const foreach = (node: ForeachNode) => {
      const plan = node.id + ".plan";
      const each = node.id + ".item";
      graph.addNode(plan, async (state) => {
        const path = [...state.$scope, node.id];
        return this.guard(path, async () => {
          const inputs = resolve(state, node.id);
          if (!inputs) return skip(path, node.id);
          const items = itemsSchema.parse(inputs.items);
          if (items.length > node.maxItems)
            throw Error(
              `Received ${items.length} items; the limit is ${node.maxItems}`,
            );
          const keys = new Set<string>();
          for (const { key } of items) {
            if (keys.has(key)) throw Error(`Duplicate item key "${key}"`);
            keys.add(key);
          }
          await enter(path, items.length + " items");
          return {};
        });
      });
      graph.addConditionalEdges(
        plan,
        (state) => {
          if (state.$nodes[node.id]) return node.id;
          const { items, ...constants } = resolve(state, node.id)!;
          const list = items as { key: string; value: Json }[];
          if (!list.length) return node.id;
          return list.map(
            ({ key, value }, index) =>
              new Send(each, {
                $scope: state.$scope,
                $item: { index, key, inputs: { ...constants, item: value } },
              }),
          );
        },
        [each, node.id],
      );
      graph.addNode(each, async (state, config) => {
        const scope = [...state.$scope, node.id];
        const { index, key, inputs } = state.$item!;
        const path = [...scope, "item:" + key];
        const done = (item: ItemResult): Update => ({
          $items: { [node.id]: { [index]: item } },
        });
        const name = JSON.stringify(scope);
        if (!this.slots.has(name))
          this.slots.set(name, new Slots(node.concurrency));
        return this.slots.get(name)!.use(async () => {
          const failure = (at: Path) =>
            this.failures.find((failed) => within(failed.path, at));
          if (node.onItemFailure === "stop" && failure(scope)) pause();
          try {
            return await this.guard(path, async () => {
              await enter(path, key);
              const outputs = await this.body(node, path, inputs, config);
              await this.host.note({
                path,
                status: "complete",
                summary: key,
                once: true,
              });
              return done(
                Object.hasOwn(outputs, "result")
                  ? { key, status: "complete", value: outputs.result }
                  : {
                      key,
                      status: "skipped",
                      error: "The body produced no result",
                    },
              );
            });
          } catch (error) {
            const failed = failure(path);
            if (
              !failed ||
              node.onItemFailure === "stop" ||
              !isGraphBubbleUp(error)
            )
              throw error;
            this.failures = this.failures.filter(
              (other) => !within(other.path, path),
            );
            if (failed.path.length > path.length)
              await this.host.note({
                path,
                status: "failed",
                summary: failed.message,
              });
            return done({ key, status: "failed", error: failed.message });
          }
        });
      });
      graph.addEdge(each, node.id);
      graph.addNode(node.id, async (state) => {
        if (state.$nodes[node.id]) return {};
        const path = [...state.$scope, node.id];
        const items = Object.values(state.$items[node.id] ?? {});
        const count = (status: ItemResult["status"]) =>
          items.filter((item) => item.status === status).length;
        await this.host.note({
          path,
          status: "complete",
          port: "results",
          summary: `${count("complete")} complete, ${count("failed")} failed, ${count("skipped")} skipped`,
          once: true,
        });
        return { $nodes: { [node.id]: { outputs: { results: items } } } };
      });
    };

    for (const node of definition.nodes)
      if (node.kind === "loop") loop(node);
      else if (node.kind === "foreach") foreach(node);
      else single(node);

    graph.addNode("$finish", async (state) =>
      this.guard(state.$scope, async () => {
        const $outputs = read(state, "output");
        for (const [name, { required }] of Object.entries(definition.outputs))
          if (required && !Object.hasOwn($outputs, name))
            throw Error(`Required output "${name}" was not produced`);
        return { $outputs };
      }),
    );
    // Every node waits for all of its sources, whichever route they take. A
    // skipped source still arrives, so joins after a branch cannot deadlock.
    const suffix = { loop: ".step", foreach: ".plan" } as const;
    const connect = (sources: string[], target: string) => {
      const names = [...new Set(sources)].filter((name) => name !== "input");
      graph.addEdge(names.length ? names : START, target);
    };
    for (const node of definition.nodes)
      connect(
        incoming(node.id).map(({ from }) => from.node),
        node.kind === "loop" || node.kind === "foreach"
          ? node.id + suffix[node.kind]
          : node.id,
      );
    connect(
      definition.nodes.map(({ id }) => id),
      "$finish",
    );
    graph.addEdge("$finish", END);
    return builder.compile(checkpointer && { checkpointer });
  }
}

const steps = (definition: GraphDefinition) =>
  definition.nodes.reduce(
    (total, node) =>
      total + (node.kind === "loop" ? node.maxIterations + 1 : 3),
    10,
  );
