import { z } from "zod";
import catalog from "./sic.json";
import template from "../public/discover.json";
export const industries: Record<string, string> = catalog;
const code = z
  .string()
  .regex(/^\d{5}$/)
  .refine((v) => Object.hasOwn(industries, v), "Unknown SIC");
const name = z.string().trim().min(1).max(80);
const rev = z.int().positive();
const id = z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/);
export const market = z.strictObject({
  source: z.enum(["csv", "registry"]),
  jurisdiction: z.literal("GB"),
  sic: z
    .array(code)
    .min(1)
    .max(12)
    .refine((v) => new Set(v).size === v.length),
  statuses: z.array(z.enum(["active", "dissolved", "liquidation"])).length(1),
  region: name.nullable(),
  destination: name,
  mapping: z.strictObject({
    id: z.enum(["standard", "company_number", "registration_number"]),
    revision: rev,
  }),
});
export const titles = {
  "market.bind": "Market",
  "source.read": "Read source",
  "account.match": "Match identities",
  "evidence.check": "Check evidence",
  "segment.filter": "Check segment",
  "list.commitReviewed": "Save companies",
  "review.identity": "Review",
  "exit.stop": "Stop",
  "exit.done": "Done",
};
const clause = z.strictObject({
  field: z.enum([
    "company_name",
    "registration_number",
    "region",
    "status",
    "industry_code",
  ]),
  op: z.enum(["equals", "contains", "in", "present", "<", ">"]),
  value: z.string().max(100),
});
const step = z.strictObject({
  id,
  operation: z.enum(Object.keys(titles) as (keyof typeof titles)[]),
  revision: z.literal(1),
  exits: z.partialRecord(
    z.enum(["pass", "unknown", "fail", "done", "stop"]),
    id,
  ),
  note: z.string().max(500).optional(),
  condition: z
    .strictObject({
      mode: z.enum(["all", "any"]),
      rules: z.array(clause).min(1).max(10),
    })
    .optional(),
});
const shape = z.strictObject({
  schemaVersion: z.literal(1),
  id,
  revision: rev,
  kind: z.literal("workflow"),
  name,
  input: z.literal("MarketSpec/v1"),
  output: z.literal("DiscoveryReceipt/v1"),
  child: z.strictObject({ id, revision: rev }),
  entry: id,
  nodes: z.array(step).min(1).max(20),
  tools: z
    .array(z.enum(template.tools as [string, ...string[]]))
    .min(1)
    .max(4),
  limits: z.strictObject({
    attempts: z.int().min(1).max(3),
    paidCalls: z.literal(0),
    pageRows: z.int().min(1).max(100),
  }),
  evals: z.array(id).max(20),
});
export type Card = z.infer<typeof shape>;
export type Step = Card["nodes"][number];
export type Market = z.infer<typeof market>;
export type Row = Record<string, string>;
export type Decision =
  | "new"
  | "updated"
  | "unchanged"
  | "duplicate"
  | "out of scope"
  | "unresolved";
export type Result = {
  row: Row;
  key: string;
  reason: string;
  decision: Decision;
  path: string[];
  business: string;
};
export const card = shape.refine((c) => {
  const steps = new Map(c.nodes.map((n) => [n.id, n]));
  if (
    steps.has("parent") ||
    steps.size !== c.nodes.length ||
    new Set(c.tools).size !== c.tools.length
  )
    return false;
  const visited = new Set<string>();
  for (const n of c.nodes) {
    const filter = n.operation === "segment.filter";
    const expected = filter
      ? ["pass", "unknown", "fail"]
      : Object.keys(
          template.nodes.find((t) => t.operation === n.operation)?.exits ?? {},
        );
    if (
      filter !== !!n.condition ||
      expected.length !== Object.keys(n.exits).length
    )
      return false;
    if (n.condition?.rules.some((r) => r.op !== "present" && !r.value.trim()))
      return false;
    for (const k of expected) {
      const dest = steps.get(n.exits[k as keyof Step["exits"]] ?? "");
      if (!dest) return false;
      if (
        k !== "pass" &&
        dest.operation !==
          (
            {
              unknown: "review.identity",
              fail: "exit.stop",
              done: "exit.done",
              stop: "exit.stop",
            } as Record<string, string>
          )[k]
      )
        return false;
    }
  }
  // Converging routes are legal. Traverse the single executable pass chain separately.
  const chain: string[] = [];
  let n = steps.get(c.entry);
  while (n) {
    if (visited.has(n.id)) return false;
    visited.add(n.id);
    if (n.operation === "segment.filter") {
      if (chain.at(-1) !== "account.match" && chain.at(-1) !== "evidence.check")
        return false;
    } else chain.push(n.operation);
    n = steps.get(n.exits.pass ?? "");
  }
  if (
    chain.join() !==
    "market.bind,source.read,account.match,evidence.check,list.commitReviewed,exit.done"
  )
    return false;
  const reachable = new Set<string>();
  function walk(key: string) {
    if (!reachable.has(key)) {
      reachable.add(key);
      Object.values(steps.get(key)!.exits).forEach((d) => walk(d!));
    }
  }
  walk(c.entry);
  return reachable.size === steps.size;
}, "Invalid routing, filter or operation order");
export const definition = z
  .strictObject({ name, market, card })
  .refine(
    ({ market: m, card: c }) =>
      [
        m.source === "csv" ? "csv.read" : "registry.search",
        "companies.preview",
        "companies.commitReviewed",
      ].every((tool) => c.tools.includes(tool)),
    "Missing tool permission",
  );
export type Definition = z.infer<typeof definition>;
export function initial(): Definition {
  return {
    name: "UK discovery",
    market: {
      source: "csv",
      jurisdiction: "GB",
      sic: ["64191", "05101"],
      statuses: ["active"],
      region: null,
      destination: "All leads",
      mapping: { id: "standard", revision: 1 },
    },
    card: card.parse(template),
  };
}
export function ordered(c: Card) {
  const list: Step[] = [];
  let n = c.nodes.find((n) => n.id === c.entry);
  while (n) {
    list.push(n);
    const next: string | undefined = n.exits.pass;
    n = c.nodes.find((t) => t.id === next);
  }
  return list;
}
function evaluate(condition: NonNullable<Step["condition"]>, row: Row) {
  const results = condition.rules.map((r) => {
    const field = row[r.field]?.trim().toLowerCase(),
      value = r.value.trim().toLowerCase();
    if (!field) return null;
    switch (r.op) {
      case "present":
        return true;
      case "contains":
        return field.includes(value);
      case "in":
        return value
          .split(",")
          .map((v) => v.trim())
          .includes(field);
      case "<":
        return field < value;
      case ">":
        return field > value;
      default:
        return field === value;
    }
  });
  const any = condition.mode === "any";
  return results.includes(any) ? any : results.includes(null) ? null : !any;
}
export function classify(
  raw: Row,
  d: Definition,
  lookup: (key: string) => { prior?: string; seen?: string },
  cutoff = Date.now(),
): Result {
  const row = Object.fromEntries(
    Object.entries(raw).map(([k, v]) => [k, v.trim()]),
  );
  const m = d.market,
    number = row.registration_number?.toUpperCase();
  const key = "GB:" + number,
    path: string[] = [];
  const codes = [
    ...new Set((row.industry_code ?? "").split(/[;,\s]+/).filter(Boolean)),
  ].sort();
  const business = JSON.stringify([
    row.company_name,
    row.status,
    row.region || "",
    codes,
  ]);
  const result = (decision: Decision, reason: string, exit?: string) => {
    if (exit) path.push(exit);
    return { row, key, path, business, decision, reason };
  };
  for (const step of ordered(d.card)) {
    path.push(step.id);
    const hold = (why: string) => result("unresolved", why, step.exits.unknown);
    const exclude = (why: string) =>
      result("out of scope", why, step.exits.fail);
    switch (step.operation) {
      case "account.match":
        if (
          !/^(?:\d{8}|[A-Z]{2}\d{6}|[A-Z]\d{7})$/.test(number ?? "") ||
          row.jurisdiction?.toUpperCase() !== "GB" ||
          !row.company_name
        )
          return hold(
            !number
              ? "Cannot match company: missing registration number"
              : "Check GB jurisdiction, name and registration number",
          );
        break;
      case "evidence.check": {
        if (
          !row.source_ref ||
          !z.iso.datetime({ offset: true }).safeParse(row.observed_at)
            .success ||
          Date.parse(row.observed_at) > cutoff
        )
          return hold("Missing source or invalid observation time");
        if (
          !row.status ||
          !codes.length ||
          codes.some((v) => !Object.hasOwn(industries, v))
        )
          return hold("Missing status or invalid SIC");
        if (m.region && !row.region) return hold("Missing registered region");
        if (!codes.some((v) => m.sic.includes(v)))
          return exclude("Industry not selected");
        if (row.status !== m.statuses[0])
          return exclude("Status does not match");
        if (
          m.region &&
          !row.region.toLowerCase().includes(m.region.toLowerCase())
        )
          return exclude("Registered address does not match");
        break;
      }
      case "segment.filter": {
        const ok = evaluate(step.condition!, row);
        if (ok === null) return hold("Missing segment evidence: " + step.id);
        if (!ok) return exclude("Outside segment: " + step.id);
        break;
      }
      case "list.commitReviewed": {
        const { prior, seen } = lookup(key);
        if (seen && seen !== business)
          return result(
            "unresolved",
            "Conflicting observations for " + key,
            d.card.nodes.find((n) => n.operation === "review.identity")!.id,
          );
        const decision = seen
          ? "duplicate"
          : !prior
            ? "new"
            : prior === business
              ? "unchanged"
              : "updated";
        return result(
          decision,
          "GB · " +
            codes.filter((v) => m.sic.includes(v)).join(", ") +
            " · " +
            row.status +
            (m.region ? " · " + m.region : ""),
          step.exits.pass,
        );
      }
    }
  }
  throw Error("No terminal operation");
}

export type Filter = { q: string; sic: string };
export function matches(r: Result, f: Filter) {
  return (
    (!f.q ||
      (r.row.company_name + " " + r.key)
        .toLowerCase()
        .includes(f.q.toLowerCase())) &&
    (!f.sic || r.row.industry_code.split(/[;,\s]+/).includes(f.sic))
  );
}
