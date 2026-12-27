import { z } from "zod";
import type { Json } from "../workflow/contract";
import {
  baseType,
  evidence,
  listOf,
  type DataDefinition,
  type Evidence,
} from "../workflow/data";
import { view } from "./custom";
import { defineOperation, toJson } from "./define";
import { sandbox } from "./sandbox";
import { findData, typeSchema, type FindData } from "./types";
import type { Claim, Cohort, Company, PortType } from "./values";

const name = z
  .string()
  .regex(/^[a-z][a-zA-Z0-9]{0,39}$/, "Use one word, starting lowercase");
const unique = (ports: { name: string }[]) =>
  new Set(ports.map((p) => p.name)).size === ports.length;
// The canvas offers the known types for a field marked this way.
export const inputPorts = z
  .array(
    z.strictObject({
      name,
      type: z.string().max(200).meta({ types: "inputs" }),
      required: z.boolean().default(true),
    }),
  )
  .max(12)
  .refine(unique, "Duplicate input name");
export const outputPorts = z
  .array(
    z.strictObject({
      name,
      type: z.string().max(200).meta({ types: "outputs" }),
    }),
  )
  .max(12)
  .refine(unique, "Duplicate output name");

// The saved fact keeps its source after enrichment refreshes the observations.
const cited = z.object({
  proposal: z.object({ passage: z.object({ excerpt: z.string() }) }),
  context: z.object({
    source: z.object({
      source: z.string(),
      url: z.string().nullable(),
      observedAt: z.string(),
    }),
  }),
});
function citation({ fact }: Claim): Evidence[] {
  const parsed = cited.safeParse(fact);
  if (!parsed.success) return [];
  const { source, url, observedAt } = parsed.data.context.source;
  const quote = parsed.data.proposal.passage.excerpt;
  return [{ source, url, observedAt, quote }];
}
function readable(company: Company) {
  const facts = (status: Claim["status"]) =>
    company.claims
      .filter((c) => c.status === status)
      .map((c) => ({
        kind: c.kind,
        value: c.value,
        evidence: citation(c),
      }));
  return {
    accountId: company.accountId,
    ...view(company),
    facts: facts("supported"),
    contradicted: facts("contradicted"),
  };
}

// Code and agents see companies through their checked facts, never raw pages.
export function shown(type: string, value: unknown): Json {
  const base = baseType(type);
  const one = (item: unknown) =>
    base === "company"
      ? readable(item as Company)
      : base === "cohort"
        ? { companies: (item as Cohort).members.map(readable) }
        : item;
  if (base === type) return toJson(one(value));
  return toJson(
    (value as { value?: unknown }[]).map((row) =>
      row.value === undefined ? row : { ...row, value: one(row.value) },
    ),
  );
}

const citationKey = ({ source, url, observedAt, quote }: Evidence) =>
  JSON.stringify([source, url, observedAt, quote]);
export function citations(value: Json, found = new Set<string>()) {
  const parsed = evidence.safeParse(value);
  if (parsed.success) found.add(citationKey(parsed.data));
  else if (value && typeof value === "object")
    for (const child of Object.values(value)) citations(child, found);
  return found;
}

// A field may be a plain value. A field left out is unknown.
function record(definition: DataDefinition, value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("return an object for " + definition.name);
  const given = value as Record<string, unknown>;
  const stray = Object.keys(given).find(
    (key) => !definition.fields.some((f) => f.name === key),
  );
  if (stray) throw Error(`${definition.name} has no field "${stray}"`);
  return Object.fromEntries(
    definition.fields.map((field) => {
      const item = given[field.name] ?? null;
      const wrapped =
        item !== null && typeof item === "object" && !Array.isArray(item);
      return [
        field.name,
        wrapped ? { evidence: [], ...item } : { value: item, evidence: [] },
      ];
    }),
  );
}

/** Checks a proposed value and refuses evidence that was not in the inputs. */
export function conform(
  type: string,
  value: unknown,
  known: ReadonlySet<string>,
  find: FindData | undefined,
) {
  const definition = findData(type, find)!;
  let result: unknown;
  if (type === listOf(baseType(type))) {
    const rows = z
      .array(z.strictObject({ key: z.string(), value: z.unknown() }))
      .safeParse(value);
    if (!rows.success) throw Error("return a list of { key, value }");
    if (new Set(rows.data.map((r) => r.key)).size !== rows.data.length)
      throw Error("two items have the same key");
    result = rows.data.map((r) => ({
      key: r.key,
      value: record(definition, r.value),
    }));
  } else result = record(definition, value);
  const parsed = typeSchema(type, find).safeParse(result);
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    throw Error(issue.path.join(".") + ": " + issue.message);
  }
  for (const cited of citations(toJson(parsed.data)))
    if (!known.has(cited)) throw Error("it cites evidence it was not given");
  return toJson(parsed.data);
}

export const dataOutput = (type: string, find: FindData | undefined) => {
  const base = baseType(type);
  if (!findData(type, find) || (type !== base && type !== listOf(base)))
    throw Error("An output must be your own data, or a list of it");
  return type as PortType;
};

export const functionOperations = (find: FindData | undefined) => [
  defineOperation(
    {
      id: "function",
      title: "Function",
      description:
        'Run your own JavaScript on typed inputs and return your own data. Select this card and tell Eve what it should do, or write the code. `input` holds each input by name. Return { output: "name", value }, where name is one of the outputs. A field is { value, evidence }, or just the value. Leave a field out, or use null, when it is unknown. evidence is a list of { source, url, observedAt, quote } copied from the inputs: the code cannot write its own. A list is [{ key, value }] with unique keys. A company has accountId, name, number, status, region, industries, decisions, and facts and contradicted (each with kind, value and evidence). A cohort is { companies }. The code has no network, files, clock or randomness.',
      config: z.strictObject({
        inputs: inputPorts,
        outputs: outputPorts,
        code: z.string().trim().min(1).max(20_000),
      }),
      defaultConfig: {
        inputs: [{ name: "company", type: "company", required: true }],
        outputs: [],
        code: 'return { output: "result", value: {} };',
      },
      inputs: (config): Record<string, { type: PortType; required: boolean }> =>
        Object.fromEntries(
          config.inputs.map(({ name, type, required }) => {
            typeSchema(type, find);
            return [name, { type: type as PortType, required }];
          }),
        ),
      outputs: (config): Record<string, PortType> =>
        Object.fromEntries(
          config.outputs.map(({ name, type }) => [
            name,
            dataOutput(type, find),
          ]),
        ),
      effect: "pure",
      policy: {
        authority: "code",
        budget: "No calls. A quarter of a second.",
        retry: {
          automatic: true,
          reason: "The result depends only on its inputs.",
        },
        sideEffect: "None.",
        trace: "The output used and how many items it returned.",
      },
      async run({ context, config, inputs }) {
        const input = Object.fromEntries(
          config.inputs.flatMap(({ name, type }) =>
            inputs[name] === undefined
              ? []
              : [[name, shown(type, inputs[name])]],
          ),
        );
        const call = await sandbox(config.code, context.asOf, "input");
        const answer = z
          .strictObject({ output: z.string(), value: z.unknown() })
          .safeParse(call(input));
        const port = config.outputs.find((o) => o.name === answer.data?.output);
        if (!answer.success || !port)
          throw Error(
            "The code must return { output, value } with a listed output",
          );
        let value: Json;
        try {
          value = conform(port.type, answer.data.value, citations(input), find);
        } catch (error) {
          throw Error(
            `Output "${port.name}": ${error instanceof Error ? error.message : "not valid"}`,
          );
        }
        return {
          port: port.name,
          value: value as never,
          summary: Array.isArray(value)
            ? `${port.name}: ${value.length} items`
            : port.name,
        };
      },
    },
    find,
  ),
];
