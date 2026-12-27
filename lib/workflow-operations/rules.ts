import { z } from "zod";

const path = z
  .string()
  .max(200)
  .regex(/^[A-Za-z][\w-]*(?:\.[A-Za-z][\w-]*)*$/);
const scalar = z.union([z.string().max(500), z.number(), z.boolean()]);
const comparison = z.discriminatedUnion("op", [
  z.strictObject({ field: path, op: z.literal("present") }),
  z.strictObject({
    field: path,
    op: z.enum(["equals", "notEquals", "contains"]),
    value: scalar,
  }),
  z.strictObject({
    field: path,
    op: z.literal("oneOf"),
    value: z.array(scalar).min(1).max(100),
  }),
  z.strictObject({
    field: path,
    op: z.enum(["lessThan", "atMost", "atLeast", "greaterThan"]),
    value: z.number(),
  }),
  z.strictObject({
    field: path,
    op: z.enum(["before", "after"]),
    value: z.iso.date(),
  }),
  z.strictObject({
    field: path,
    op: z.literal("withinDays"),
    value: z.int().min(1).max(3650),
  }),
]);

export type Condition =
  | z.infer<typeof comparison>
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition }
  | { count: { field: string; where?: Condition; atLeast: number } };

const branch: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    comparison,
    z.strictObject({ all: z.array(branch).min(1).max(20) }),
    z.strictObject({ any: z.array(branch).min(1).max(20) }),
    z.strictObject({ not: branch }),
    z.strictObject({
      count: z.strictObject({
        field: path,
        where: branch.optional(),
        atLeast: z.int().min(1).max(1000),
      }),
    }),
  ]),
);

function depth(rule: Condition): number {
  if ("all" in rule) return 1 + Math.max(...rule.all.map(depth));
  if ("any" in rule) return 1 + Math.max(...rule.any.map(depth));
  if ("not" in rule) return 1 + depth(rule.not);
  if ("count" in rule)
    return 1 + (rule.count.where ? depth(rule.count.where) : 0);
  return 1;
}
export const condition = branch.refine(
  (rule) => depth(rule) <= 8,
  "Nest at most eight levels",
);

function lookup(record: unknown, field: string) {
  let value = record;
  for (const key of field.split(".")) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key))
      return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value === null || value === "" ? undefined : value;
}
const fold = (value: unknown) =>
  typeof value === "string" ? value.trim().toLowerCase() : value;

function compare(
  rule: z.infer<typeof comparison>,
  value: unknown,
  asOf: string,
) {
  if (rule.op === "present") return value === undefined ? null : true;
  if (value === undefined) return null;
  switch (rule.op) {
    case "equals":
    case "notEquals":
      if (typeof value !== typeof rule.value) return null;
      return (fold(value) === fold(rule.value)) === (rule.op === "equals");
    case "contains":
      if (Array.isArray(value))
        return value.some((item) => fold(item) === fold(rule.value));
      if (typeof value !== "string") return null;
      return value.toLowerCase().includes(String(rule.value).toLowerCase());
    case "oneOf": {
      const values = Array.isArray(value) ? value : [value];
      return values.some((item) =>
        rule.value.some((wanted) => fold(wanted) === fold(item)),
      );
    }
    case "before":
    case "after": {
      const date = typeof value === "string" ? Date.parse(value) : NaN;
      if (!Number.isFinite(date)) return null;
      const limit = Date.parse(rule.value);
      return rule.op === "before" ? date < limit : date >= limit + 86400000;
    }
    case "withinDays": {
      const date = typeof value === "string" ? Date.parse(value) : NaN;
      const age = Date.parse(asOf) - date;
      if (!Number.isFinite(age) || age < 0) return null;
      return age <= rule.value * 86400000;
    }
    default:
      if (typeof value !== "number") return null;
      if (rule.op === "lessThan") return value < rule.value;
      if (rule.op === "atMost") return value <= rule.value;
      if (rule.op === "atLeast") return value >= rule.value;
      return value > rule.value;
  }
}

// null means unknown. Missing evidence never becomes a "no". `openLists` names
// the lists whose scheduled collection is incomplete.
export function evaluateRule(
  rule: Condition,
  record: unknown,
  asOf: string,
  openLists: ReadonlySet<string> = new Set(),
): boolean | null {
  const inner = (next: Condition) =>
    evaluateRule(next, record, asOf, openLists);
  if ("not" in rule) {
    const result = inner(rule.not);
    return result === null ? null : !result;
  }
  if ("all" in rule) {
    const results = rule.all.map(inner);
    return results.includes(false)
      ? false
      : results.includes(null)
        ? null
        : true;
  }
  if ("any" in rule) {
    const results = rule.any.map(inner);
    return results.includes(true)
      ? true
      : results.includes(null)
        ? null
        : false;
  }
  if ("count" in rule) {
    const { field, where, atLeast } = rule.count;
    const list = lookup(record, field);
    if (!Array.isArray(list)) return null;
    const results = list.map((item) =>
      where ? evaluateRule(where, item, asOf) : true,
    );
    const matches = results.filter((r) => r === true).length;
    if (matches >= atLeast) return true;
    const unknown = results.filter((r) => r === null).length;
    return openLists.has(field) || matches + unknown >= atLeast ? null : false;
  }
  return compare(rule, lookup(record, rule.field), asOf);
}

export const route = z
  .string()
  .regex(/^[a-z][a-zA-Z0-9]{0,39}$/, "Use a short camelCase route name")
  .refine((v) => v !== "unknown", "The unknown route always exists");
