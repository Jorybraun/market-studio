import {
  operationKey,
  type GraphDefinition,
  type GraphNode,
  type Json,
  type NodeStatus,
} from "../../../lib/workflow/contract";
import {
  graphKey,
  startsWith,
  type RunSnapshot,
} from "../../components/graph-studio/model";
import type { Revisions } from "./compile";
import { operations, samples } from "./operations";

// In-memory stand-in for the durable runtime. It interprets the saved definition
// and has no knowledge of any particular plan.

type Decision = { choice: string; note: string };
type Outputs = Record<string, Json>;
class ItemFailed extends Error {}
const stepMs = 180;
const final = new Set<NodeStatus>(["complete", "skipped", "cancelled"]);

export class FixtureRun {
  readonly snapshot: RunSnapshot;
  private stopper = new AbortController();
  private waiting = new Map<string, (decision: Decision) => void>();
  private latest = new Map<string, NodeStatus>();
  private leaves = new Set<string>();

  constructor(
    private definition: GraphDefinition,
    private revisions: Revisions,
    about: Pick<
      RunSnapshot,
      "id" | "number" | "graph" | "revision" | "event" | "grants"
    >,
  ) {
    this.snapshot = { ...about, state: "running", trace: [], holds: [] };
    const inputs = Object.fromEntries(
      Object.entries(definition.inputs).flatMap(([name, port]) =>
        samples[port.type] === undefined ? [] : [[name, samples[port.type]]],
      ),
    );
    void this.graph(definition, inputs, [], false).then(
      () => {
        if (!this.stopper.signal.aborted) this.snapshot.state = "complete";
      },
      () => {},
    );
  }

  private emit(
    path: readonly string[],
    status: NodeStatus,
    attempt: number,
    summary = "",
    port: string | null = null,
  ) {
    this.latest.set(JSON.stringify(path), status);
    this.snapshot.trace.push({
      sequence: this.snapshot.trace.length + 1,
      runId: this.snapshot.id,
      path,
      status,
      attempt,
      port,
      summary,
      at: new Date().toISOString(),
    });
  }

  private leaf(...args: Parameters<FixtureRun["emit"]>) {
    this.leaves.add(JSON.stringify(args[0]));
    this.emit(...args);
    // Containers report the most urgent state inside them.
    const [path] = args;
    for (let i = path.length - 1; i >= 0; i--) {
      const parent = path.slice(0, i);
      const key = JSON.stringify(parent);
      const inside = [...this.leaves]
        .filter((k) => startsWith(JSON.parse(k), parent))
        .map((k) => this.latest.get(k));
      const state =
        (["running", "held", "failed", "blocked"] as const).find((s) =>
          inside.includes(s),
        ) ?? "running";
      if (!i) this.snapshot.state = state;
      else if (this.latest.has(key) && this.latest.get(key) !== state)
        this.emit(parent, state, 1);
    }
  }

  private hold(
    path: readonly string[],
    attempt: number,
    reason: string,
    choices: string[],
  ) {
    const key = JSON.stringify(path);
    this.snapshot.holds.push({ path, attempt, reason, choices });
    return new Promise<Decision>((resolve) => this.waiting.set(key, resolve));
  }

  decide(path: readonly string[], attempt: number, decision: Decision) {
    const key = JSON.stringify(path);
    const hold = this.snapshot.holds.find(
      (h) => JSON.stringify(h.path) === key && h.attempt === attempt,
    );
    if (!hold || !hold.choices.includes(decision.choice)) return false;
    this.snapshot.holds = this.snapshot.holds.filter((h) => h !== hold);
    this.waiting.get(key)?.(decision);
    this.waiting.delete(key);
    return true;
  }

  stop() {
    if (["complete", "cancelled"].includes(this.snapshot.state)) return;
    this.stopper.abort();
    this.snapshot.state = "cancelled";
    this.snapshot.holds = [];
    this.waiting.clear();
    for (const [key, status] of this.latest)
      if (!final.has(status))
        this.emit(JSON.parse(key), "cancelled", 1, "Run stopped");
  }

  private async graph(
    definition: GraphDefinition,
    inputs: Outputs,
    path: readonly string[],
    collect: boolean,
  ): Promise<Outputs> {
    const settled = new Map<string, Promise<Outputs>>([
      ["input", Promise.resolve(inputs)],
    ]);
    // A port with several connections takes the first one, in saved order, that
    // produced a value. Every source must settle first.
    const gather = async (nodeId: string) => {
      const found: Outputs = {};
      await Promise.all(
        definition.edges
          .filter((e) => e.to.node === nodeId)
          .map((e) => settle(e.from.node)),
      );
      for (const e of definition.edges) {
        if (e.to.node !== nodeId || e.to.port in found) continue;
        const from = await settle(e.from.node);
        if (e.from.port in from) found[e.to.port] = from[e.from.port];
      }
      return found;
    };
    const settle = (nodeId: string): Promise<Outputs> => {
      const known = settled.get(nodeId);
      if (known) return known;
      const node = definition.nodes.find((n) => n.id === nodeId);
      if (!node) return Promise.resolve({});
      const result = gather(nodeId).then((values) =>
        this.node(node, values, [...path, nodeId], collect),
      );
      settled.set(nodeId, result);
      return result;
    };
    await Promise.all(definition.nodes.map((n) => settle(n.id)));
    return gather("output");
  }

  private async node(
    node: GraphNode,
    inputs: Outputs,
    path: readonly string[],
    collect: boolean,
  ): Promise<Outputs> {
    this.stopper.signal.throwIfAborted();
    if (node.kind === "operation")
      return this.operation(node, inputs, path, collect);
    const body = this.revisions[graphKey(node.body.graph, node.body.revision)];
    const needs =
      node.kind === "foreach"
        ? ["items"]
        : Object.entries(body.inputs).flatMap(([k, p]) =>
            p.required ? [k] : [],
          );
    if (needs.some((k) => !(k in inputs))) {
      this.emit(path, "skipped", 1, "This path was not taken");
      return {};
    }
    this.emit(path, "running", 1);
    const done = (outputs: Outputs, summary: string) => {
      const ports = Object.keys(outputs);
      this.emit(
        path,
        "complete",
        1,
        summary,
        ports.length === 1 ? ports[0] : null,
      );
      return outputs;
    };
    try {
      if (node.kind === "subgraph")
        return done(await this.graph(body, inputs, path, collect), "Finished");
      if (node.kind === "loop") {
        let state = inputs.state;
        for (let pass = 1; pass <= node.maxIterations; pass++) {
          const out = await this.graph(
            body,
            { ...inputs, state },
            [...path, "pass:" + pass],
            collect,
          );
          if ("complete" in out)
            return done(
              { complete: out.complete },
              `Finished on pass ${pass} of ${node.maxIterations}`,
            );
          if (!("continue" in out))
            throw new Error("The pass chose neither complete nor continue.");
          state = out.continue;
        }
        return done(
          { exhausted: state },
          `Reached the limit of ${node.maxIterations} passes`,
        );
      }
      return done(...(await this.each(node, body, inputs, path)));
    } catch (error) {
      if (this.stopper.signal.aborted) throw error;
      this.emit(path, "failed", 1, message(error));
      this.leaves.add(JSON.stringify(path));
      throw error;
    }
  }

  private async each(
    node: Extract<GraphNode, { kind: "foreach" }>,
    body: GraphDefinition,
    { items, ...constant }: Outputs,
    path: readonly string[],
  ): Promise<[Outputs, string]> {
    const list = items as { key: string; value: Json }[];
    if (list.length > node.maxItems)
      throw new Error(
        `${list.length} items exceed the limit of ${node.maxItems}.`,
      );
    if (new Set(list.map((i) => i.key)).size !== list.length)
      throw new Error("Two items share a key.");
    const results: Json[] = [];
    let next = 0;
    let failed = 0;
    const worker = async () => {
      while (next < list.length) {
        const index = next++;
        const { key, value } = list[index];
        const at = [...path, "item:" + key];
        this.emit(at, "running", 1);
        try {
          const out = await this.graph(
            body,
            { ...constant, item: value },
            at,
            true,
          );
          const taken = "result" in out;
          this.emit(
            at,
            taken ? "complete" : "skipped",
            1,
            taken ? "Finished" : "No route reached the result",
          );
          results[index] = taken
            ? { key, status: "complete", value: out.result }
            : { key, status: "skipped", error: "No route reached the result" };
        } catch (error) {
          if (this.stopper.signal.aborted || node.onItemFailure === "stop")
            throw error;
          failed++;
          this.emit(at, "failed", 1, message(error));
          results[index] = { key, status: "failed", error: message(error) };
        }
        // A collected failure is settled and must not colour its container.
        for (const k of this.leaves)
          if (startsWith(JSON.parse(k), at)) this.leaves.delete(k);
      }
    };
    await Promise.all(Array.from({ length: node.concurrency }, worker));
    return [
      { results },
      `${list.length - failed} of ${list.length} finished${failed ? `, ${failed} failed` : ""}`,
    ];
  }

  private async operation(
    node: Extract<GraphNode, { kind: "operation" }>,
    inputs: Outputs,
    path: readonly string[],
    collect: boolean,
  ): Promise<Outputs> {
    const operation = operations.get(
      operationKey(node.operation, node.revision),
    );
    if (!operation) throw new Error("Operation missing");
    const config = operation.config.parse(node.config);
    const missing = Object.entries(operation.ports(config).inputs).some(
      ([k, p]) => p.required && !(k in inputs),
    );
    if (missing) {
      this.emit(path, "skipped", 1, "This path was not taken");
      return {};
    }
    const denied = operation.grants.find(
      (g) => !this.snapshot.grants.includes(g),
    );
    if (denied) {
      this.leaf(path, "blocked", 1, `Needs access to ${denied}`);
      return new Promise(() => {});
    }
    let decision: Decision | undefined;
    for (let attempt = 1; ; ) {
      this.leaf(path, "running", attempt);
      await new Promise((resolve) => setTimeout(resolve, stepMs));
      this.stopper.signal.throwIfAborted();
      try {
        const result = await operation.run(
          {
            runId: this.snapshot.id,
            asOf: "2026-12-01T09:00:00.000Z",
            seed: this.snapshot.id,
            path,
            signal: this.stopper.signal,
            effect: async (_, call) => (await call(this.stopper.signal)).value,
          },
          { config, inputs, decision },
        );
        if (result.type === "emit") {
          this.leaf(path, "complete", attempt, result.summary, result.port);
          return { [result.port]: result.value };
        }
        this.leaf(path, "held", attempt, result.reason);
        decision = await this.hold(
          path,
          attempt,
          result.reason,
          result.choices,
        );
      } catch (error) {
        if (this.stopper.signal.aborted) throw error;
        this.leaf(path, "failed", attempt, message(error));
        if (collect) throw new ItemFailed(message(error));
        await this.hold(path, attempt, message(error), ["retry"]);
        attempt++;
      }
    }
  }
}
const message = (error: unknown) =>
  error instanceof Error ? error.message : "Unknown failure";
