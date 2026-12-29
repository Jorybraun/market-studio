import { z } from "zod";
import { leadGap } from "../../../lib/research/lead-source";
import type { GraphDefinition, Json } from "../../../lib/workflow/contract";
import {
  baseType,
  dataRef,
  listOf,
  recordSchema,
  needsIndependentSource,
  citationProblem,
  type SavedData,
} from "../../../lib/workflow/data";

export { needsIndependentSource };
export const citationGuidance =
  leadGap +
  " Attach that source and its exact passage, or remove this citation.";

const maxBytes = 1_000_000;
const item = z.strictObject({
  key: z.string().max(200).regex(/\S/),
  value: z.unknown(),
});

// Parser messages and unknown keys can contain private input. Only name
// ports and fields from the saved graph, and identify list rows by position.
export function readRunInputs(
  text: string,
  inputs: GraphDefinition["inputs"],
  data: SavedData[],
): Record<string, Json> {
  if (
    text.length > maxBytes ||
    new TextEncoder().encode(text).length > maxBytes
  )
    throw Error("Use a JSON file of at most 1,000,000 bytes.");
  if (!text.trim()) throw Error("The input file is empty.");
  let values: Json;
  try {
    values = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw Error("Check the JSON syntax in the input file.");
  }
  if (!values || typeof values !== "object" || Array.isArray(values))
    throw Error("Supply one JSON object with the graph’s input names.");
  if (Object.keys(values).some((name) => !Object.hasOwn(inputs, name)))
    throw Error("Use only the declared inputs. Remove any outer wrapper.");

  for (const [name, { type, required }] of Object.entries(inputs)) {
    if (!Object.hasOwn(values, name)) {
      if (required) throw Error(`Missing required input “${name}”.`);
      continue;
    }
    const base = baseType(type);
    const ref = dataRef(base);
    if (!ref || (type !== base && type !== listOf(base)))
      throw Error(
        `“${name}” cannot be loaded from a file. Use a saved data type or a list of records.`,
      );
    const saved = data.find(
      (d) => d.definition.id === ref.data && d.revision === ref.revision,
    );
    if (!saved)
      throw Error(
        `Missing data type “${ref.data}” revision ${ref.revision} for “${name}”.`,
      );

    const { definition } = saved;
    const schema = recordSchema(definition);
    function check(record: unknown, where: string) {
      const result = schema.safeParse(record);
      if (result.success) {
        for (const [name, field] of Object.entries(result.data)) {
          for (const entry of field.evidence) {
            const problem = citationProblem(entry);
            if (problem) throw Error(`${where}, field “${name}”. ${problem}`);
          }
        }
        return;
      }
      const issue = result.error.issues[0];
      const field = definition.fields.find((f) => f.name === issue.path[0]);
      const label = field ? `${where}, field “${field.name}”` : where;
      if (issue.code === "unrecognized_keys")
        throw Error(`${label} has unexpected fields.`);
      if (issue.path[1] === "evidence")
        throw Error(
          `${label} needs an evidence list with source, url, observedAt and quote.`,
        );
      if (issue.path[1] === "value" && field)
        throw Error(`Check the ${field.kind} value in ${label}.`);
      throw Error(
        `Check ${label}. Each field needs value and evidence. Use empty evidence for null.`,
      );
    }

    const value = values[name];
    if (type === base) {
      check(value, `Input “${name}”`);
      continue;
    }
    if (!Array.isArray(value))
      throw Error(`Input “${name}” must be a list of keyed records.`);
    const keys = new Set<string>();
    for (const [index, row] of value.entries()) {
      const where = `Input “${name}”, row ${index + 1}`;
      const parsed = item.safeParse(row);
      if (!parsed.success)
        throw Error(
          `${where} needs only a nonblank key of up to 200 characters and a value.`,
        );
      const { key, value: record } = parsed.data;
      if (keys.has(key)) throw Error(`${where} repeats an earlier key.`);
      keys.add(key);
      check(record, where);
    }
  }
  return values;
}
