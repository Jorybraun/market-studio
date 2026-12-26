import { createHash } from "node:crypto";
import { z } from "zod";
import type { DocumentRow, State } from "../ingest/plan";

export const id = z.string().trim().min(1);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const time = z.iso.datetime({ precision: 3 });
const amount = z.int().nonnegative();
const rate = z.number().min(0).max(1);
const role = z.enum(["source-planner", "reader", "verifier"]);
export const version = z.strictObject({
  id,
  role,
  instructionsHash: hash,
  model: id,
  toolGrants: z.array(id),
  contextTokens: z.int().positive(),
  maxCostMicros: amount,
  outputSchemaHash: hash,
  refusalPolicy: id,
});
export type AgentVersion = z.infer<typeof version>;

// One judgement per atomic claim or source recommendation. A positive
// includes the digest of the canonical typed value, not just its class.
export const result = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("supported"), valueHash: hash }),
  z.strictObject({
    state: z.enum([
      "contradicted",
      "not_observed",
      "unknown",
      "not_applicable",
      "source_unavailable",
    ]),
    valueHash: z.null(),
  }),
]);
export type Result = z.infer<typeof result>;
export function equal(a: Result, b: Result) {
  return a.state === b.state && a.valueHash === b.valueHash;
}

const label = z.strictObject({ labeler: id, expected: result });
const gold = z
  .strictObject({
    first: label,
    second: label.optional(),
    resolution: z
      .strictObject({ by: id, reason: id, expected: result })
      .optional(),
  })
  .refine(({ first, second, resolution }) => {
    if (!second) return !resolution;
    if (first.labeler === second.labeler) return false;
    if (equal(first.expected, second.expected)) return !resolution;
    return (
      !!resolution &&
      [first, second].some((l) => l.labeler === resolution.by) &&
      [first, second].some((l) => equal(l.expected, resolution.expected))
    );
  }, "Disagreement needs two distinct labelers and a recorded resolution");

const split = z.enum(["train", "development", "test"]);
const example = z.strictObject({
  id,
  split,
  companyId: id,
  publisherId: id,
  inputHash: hash,
  sourceId: id,
  sourceRevision: id,
  connectorRevision: id,
  receiptId: id,
  runId: id,
  documentId: id,
  documentHash: hash,
  documentType: z.enum([
    "page",
    "record",
    "result",
  ] satisfies DocumentRow["kind"][]),
  origin: z.enum(["fixture", "live"] satisfies DocumentRow["origin"][]),
  observedAt: time,
  eventTime: time.nullable(),
  coverage: z.enum([
    "complete",
    "limited",
    "open",
    "failed",
    "not allowed",
    "disconnected",
  ] satisfies State["status"][]),
  gold,
});
export type EvalExample = z.infer<typeof example>;
export function expected(row: EvalExample) {
  return row.gold.resolution?.expected ?? row.gold.first.expected;
}

export const suite = z.strictObject({
  id,
  revision: z.int().positive(),
  role,
  cutoff: time,
  examples: z.array(example).min(3),
  gate: z.strictObject({
    primary: z.enum([
      "precision",
      "recall",
      "f1",
      "rejection",
      "usefulSources",
    ]),
    minGain: z.number().nonnegative(),
    minCoverage: rate,
    maxCostMicros: amount,
    maxLatencyMs: amount,
    minCitationSupport: rate,
    minCitationCompleteness: rate,
    maxFalseAcceptance: rate,
    minContradictionRecall: rate,
  }),
});
export type EvalSuite = z.infer<typeof suite>;

type Group = Pick<
  EvalExample,
  "companyId" | "publisherId" | "inputHash" | "documentHash"
>;
export function keys(row: Group) {
  return [
    "company:" + row.companyId,
    "publisher:" + row.publisherId,
    "input:" + row.inputHash,
    "document:" + row.documentHash,
  ];
}

export function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const part of Object.values(value)) freeze(part);
    Object.freeze(value);
  }
  return value;
}

// Include indirect A-X, B-X, B-Y links, independent of row order.
export function connectedGroups(rows: string[][]) {
  const parent = new Map<string, string>();
  function root(key: string) {
    while (parent.has(key)) key = parent.get(key)!;
    return key;
  }
  for (const row of rows) {
    const roots = row.map(root).sort();
    for (const r of roots) if (r !== roots[0]) parent.set(r, roots[0]);
  }
  return rows.map((row) => root(row[0]));
}

// Keep mirrored documents together. Aim for 60/20/20 by independent group.
export function splitExamples(
  rows: Omit<EvalExample, "split">[],
  seed: string,
): EvalExample[] {
  const groups = connectedGroups(rows.map(keys));
  const ordered = Array.from(new Set(groups)).sort((a, b) =>
    digest([seed, a]).localeCompare(digest([seed, b])),
  );
  if (ordered.length < 3) throw Error("Need three independent groups");
  const size = Math.max(1, Math.round(ordered.length / 5));
  const test = new Set(ordered.slice(0, size));
  const development = new Set(ordered.slice(size, 2 * size));
  return rows.map((row, i) => ({
    ...row,
    split: test.has(groups[i])
      ? "test"
      : development.has(groups[i])
        ? "development"
        : "train",
  }));
}

export function freezeSuite(input: EvalSuite) {
  const parsed = suite.parse(input);
  const { role, gate, examples, cutoff } = parsed;
  if (
    (role === "source-planner") !== (gate.primary === "usefulSources") ||
    (role === "verifier") !== (gate.primary === "rejection")
  )
    throw Error("Primary metric incompatible with role");
  const seen = new Set<string>();
  const assigned = new Map<string, string>();
  for (const row of examples) {
    if (seen.has(row.id)) throw Error("Duplicate example");
    seen.add(row.id);
    if (row.observedAt > cutoff || (row.eventTime && row.eventTime > cutoff))
      throw Error("Evidence after cutoff");
    if (expected(row).state === "not_observed" && row.coverage !== "complete")
      throw Error("Absence requires complete coverage");
    for (const key of keys(row)) {
      if (assigned.has(key) && assigned.get(key) !== row.split)
        throw Error("Split overlap");
      assigned.set(key, row.split);
    }
  }
  if (new Set(assigned.values()).size !== 3) throw Error("Empty split");
  return freeze(parsed);
}
