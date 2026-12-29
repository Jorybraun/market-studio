import {
  operationKey,
  type EffectResult,
  type Json,
  type OperationCatalog,
  type OperationContext,
} from "../../lib/workflow/contract";

export const asOf = "2026-06-01T00:00:00.000Z";
type Call = { key: string; grant: string; maxCostMicros: number; input: Json };

// The same journal rules as the runtime: a completed call is never sent twice.
export function harness(catalog: OperationCatalog) {
  const journal = new Map<string, { input: string; result: Json }>();
  const calls: Call[] = [];
  function context(
    path: string[],
    grants: readonly string[],
    signal: AbortSignal,
  ): OperationContext {
    return {
      runId: "run-1",
      asOf,
      seed: "seed-1",
      event: { type: "test", payload: null },
      path,
      signal,
      async effect<T extends Json>(
        request: Call,
        call: (signal: AbortSignal) => Promise<EffectResult<T>>,
      ) {
        if (!grants.includes(request.grant)) throw Error("Undeclared grant");
        const key = JSON.stringify([path, request.key]);
        const input = JSON.stringify(request.input);
        const prior = journal.get(key);
        if (prior) {
          if (prior.input !== input) throw Error("Changed effect input");
          return structuredClone(prior.result) as T;
        }
        calls.push(request);
        const { value } = await call(signal);
        journal.set(key, { input, result: structuredClone(value) });
        return value;
      },
    };
  }
  async function run(
    id: string,
    inputs: Record<string, Json> = {},
    config: Record<string, unknown> = {},
    options: {
      revision?: number;
      decision?: { choice: string; note: string };
      node?: string;
      signal?: AbortSignal;
    } = {},
  ) {
    const operation = catalog.get(operationKey(id, options.revision ?? 1))!;
    const signal = options.signal ?? new AbortController().signal;
    return operation.run(
      context([options.node ?? id], operation.grants, signal),
      {
        config: { ...operation.defaultConfig, ...config },
        inputs: structuredClone(inputs),
        decision: options.decision,
      },
    );
  }
  async function emit(...args: Parameters<typeof run>) {
    const result = await run(...args);
    if (result.type !== "emit")
      throw Error("Expected a value: " + result.reason);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return result as typeof result & { value: any };
  }
  return { run, emit, calls };
}
