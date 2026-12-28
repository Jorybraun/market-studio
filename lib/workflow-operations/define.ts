import { z } from "zod";
import type {
  EffectClass,
  Json,
  Operation,
  OperationContext,
} from "../workflow/contract";
import { typeSchema, type FindData } from "./types";
import type { PortType, PortValue } from "./values";

export type OperationPolicy = {
  // Who decides the result. An agent's output is always a proposal.
  authority: "code" | "agent" | "person" | "event";
  budget: string;
  retry: { automatic: boolean; reason: string };
  sideEffect: string;
  // Names what the trace summary reports, never source text or credentials.
  trace: string;
  // Dependencies the server must connect before this operation can run.
  requires: string[];
};

type Inputs = Record<string, { type: PortType; required?: boolean }>;
type Outputs = Record<string, PortType>;
type Values<I extends Inputs> = {
  [K in keyof I]: I[K] extends { required: false }
    ? PortValue<I[K]["type"]> | undefined
    : PortValue<I[K]["type"]>;
};
type Emit<O extends Outputs> = {
  [K in keyof O]: {
    port: K;
    value: PortValue<O[K]>;
    summary: string;
  };
}[keyof O];
type Wait = {
  reason: string;
  choices: string[];
  payload: unknown;
  timer?: { afterMs: number; choice: string };
};

export type OperationSpec<
  C extends z.ZodType,
  I extends Inputs,
  O extends Outputs,
> = {
  id: string;
  revision?: number;
  title: string;
  description: string;
  config: C;
  defaultConfig: z.input<C>;
  inputs: I | ((config: z.output<C>) => I);
  outputs: O | ((config: z.output<C>) => O);
  effect: EffectClass;
  grants?: string[];
  needs?: (config: z.output<C>) => string[];
  listens?: (config: z.output<C>) => { event: string; type: string };
  pin?: (config: z.output<C>) => string;
  unready?: (config: z.output<C>) => string | undefined;
  // Answers a person may give when this operation waits.
  choices?: (config: z.output<C>) => string[];
  policy: Omit<OperationPolicy, "requires"> & { requires?: string[] };
  run(call: {
    context: OperationContext;
    config: z.output<C>;
    inputs: Values<I>;
    decision?: { choice: string; note: string; value?: Json };
  }): Emit<O> | Wait | Promise<Emit<O> | Wait>;
};

export type CatalogOperation = Operation & { policy: OperationPolicy };

export const toJson = (value: unknown) =>
  JSON.parse(JSON.stringify(value)) as Json;

function check<T>(schema: z.ZodType<T>, value: unknown, label: string): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw Error(
    "Invalid " +
      label +
      " at " +
      (issue.path.join(".") || "root") +
      ": " +
      issue.message,
  );
}

export function defineOperation<
  C extends z.ZodType,
  const I extends Inputs,
  const O extends Outputs,
>(spec: OperationSpec<C, I, O>, find?: FindData): CatalogOperation {
  const { id, title, description, config, effect } = spec;
  const parse = (value: unknown) =>
    check(config, value, "configuration") as z.output<C>;
  const resolve = (settings: z.output<C>) => ({
    inputs: (typeof spec.inputs === "function"
      ? spec.inputs(settings)
      : spec.inputs) as Inputs,
    outputs: (typeof spec.outputs === "function"
      ? spec.outputs(settings)
      : spec.outputs) as Outputs,
  });
  return {
    id,
    revision: spec.revision ?? 1,
    title,
    description,
    config,
    defaultConfig: toJson(spec.defaultConfig) as Record<string, Json>,
    effect,
    grants: spec.grants ?? [],
    ...(spec.needs && {
      needs: (value: unknown) => spec.needs!(parse(value)),
    }),
    ...(spec.listens && {
      listens: (value: unknown) => spec.listens!(parse(value)),
    }),
    ...(spec.pin && { pin: (value: unknown) => spec.pin!(parse(value)) }),
    ...(spec.unready && {
      unready: (value: unknown) => spec.unready!(parse(value)),
    }),
    policy: { requires: [], ...spec.policy },
    ports(value) {
      const { inputs, outputs } = resolve(parse(value));
      return {
        inputs: Object.fromEntries(
          Object.entries(inputs).map(([name, { type, required = true }]) => [
            name,
            { type, required },
          ]),
        ),
        outputs: Object.fromEntries(
          Object.entries(outputs).map(([name, type]) => [
            name,
            { type, required: true },
          ]),
        ),
      };
    },
    async run(context, call) {
      context.signal.throwIfAborted();
      const settings = parse(call.config);
      const ports = resolve(settings);
      const stray = Object.keys(call.inputs).find(
        (name) => !Object.hasOwn(ports.inputs, name),
      );
      if (stray) throw Error("Unknown input: " + stray);
      const inputs: Record<string, unknown> = {};
      for (const [name, port] of Object.entries(ports.inputs)) {
        const { type, required = true } = port;
        const value = call.inputs[name];
        if (value !== undefined)
          inputs[name] = check<unknown>(
            typeSchema(type, find),
            value,
            "input " + name,
          );
        else if (required) throw Error("Missing input: " + name);
      }
      const { decision } = call;
      if (decision && !spec.choices?.(settings).includes(decision.choice))
        throw Error("Unknown decision: " + decision.choice);
      const result = await spec.run({
        context,
        config: settings,
        inputs: inputs as Values<I>,
        decision,
      });
      context.signal.throwIfAborted();
      if ("choices" in result)
        return { type: "wait", ...result, payload: toJson(result.payload) };
      const port = String(result.port);
      if (!Object.hasOwn(ports.outputs, port))
        throw Error("Undeclared output: " + port);
      const value = toJson(result.value);
      check<unknown>(
        typeSchema(ports.outputs[port], find),
        value,
        "output " + port,
      );
      return { type: "emit", port, value, summary: result.summary };
    },
  };
}
