import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { gbAccountId } from "../registry/identity";
import { factValues, type FactKind } from "../research/facts";
import type { Hold, Run } from "../workflow";
import {
  digest,
  portTypes,
  type PortValue,
} from "../workflow-operations/values";

const accountId = z
  .string()
  .refine((id) => gbAccountId(id.slice(3)) === id, "Expected a GB account ID")
  .describe("The company's register account ID, for example GB:00000001");
const label = z.strictObject({
  accountId,
  expected: z.enum(["supported", "contradicted", "unknown"]),
});
export const evaluateResearchInput = z.strictObject({
  run: z.string().trim().min(1).max(100),
  kind: z.enum(Object.keys(factValues) as [FactKind, ...FactKind[]]),
  labels: z
    .array(label)
    .min(1)
    .max(10000)
    .refine(
      (rows) => new Set(rows.map((row) => row.accountId)).size === rows.length,
      "Duplicate account ID in labels",
    ),
});

type Result = Pick<Run, "id" | "graph" | "revision" | "status" | "outputs">;

function reviewedPacket(run: Result, holds: readonly Hold[]) {
  if (run.status !== "complete") throw Error("Research run must be complete");
  // A graph can rename its output ports. Match the actual review payload.
  const packets = Object.values(run.outputs ?? {}).flatMap((value) => {
    const parsed = portTypes.packet.safeParse(value);
    return parsed.success ? [parsed.data] : [];
  });
  if (packets.length !== 1)
    throw Error("Expected exactly one research packet output");
  const [packet] = packets;
  const { id, ...body } = packet;
  if (digest(body) !== id) throw Error("Invalid research packet digest");
  const before = { ...body, note: "" };
  const payload = { id: digest(before), ...before };
  const reviews = holds.filter(
    ({ run: owner, kind, decision, choices, payload: candidate }) =>
      owner === run.id &&
      kind === "wait" &&
      decision?.by.trim() &&
      decision.by !== "timer" &&
      decision.note === body.note &&
      choices.includes(decision.choice) &&
      ["approved", "needsResearch", "rejected"].includes(decision.choice) &&
      isDeepStrictEqual(candidate, payload),
  );
  if (reviews.length !== 1)
    throw Error("Expected one matching recorded packet review");
  return { packet, review: reviews[0].decision!.choice };
}

function verdict(
  company: PortValue<"packet">["companies"][number],
  kind: FactKind,
) {
  const ids = new Set<string>();
  const statuses = new Set<string>();
  for (const [claims, status] of [
    [company.facts, "supported"],
    [company.counterevidence, "contradicted"],
  ] as const) {
    for (const claim of claims) {
      if (claim.kind !== kind) continue;
      if (
        ids.has(claim.id) ||
        claim.status !== status ||
        !factValues[kind].safeParse(claim.value).success ||
        !z.object({ verdict: z.literal(status) }).safeParse(claim.check).success
      )
        throw Error(
          "Duplicate or inconsistent checked claim in research packet",
        );
      ids.add(claim.id);
      statuses.add(status);
    }
  }
  if (statuses.size === 2) return "conflicting";
  if (statuses.has("supported")) return "supported";
  return statuses.has("contradicted") ? "contradicted" : "unknown";
}

/** Compare recorded verifier outcomes only. A negated proposition can itself be supported. */
export function evaluateResearch(
  run: Result,
  holds: readonly Hold[],
  input: unknown,
) {
  const args = evaluateResearchInput.parse(input);
  if (args.run !== run.id) throw Error("Mismatched research run");
  const { packet, review } = reviewedPacket(run, holds);
  const held = new Set<string>();
  for (const row of packet.held) {
    if (row.accountId === null) continue;
    const id = accountId.parse(row.accountId);
    if (held.has(id)) throw Error("Ambiguous account ID in research packet");
    held.add(id);
  }
  const visible = new Map<string, ReturnType<typeof verdict>>();
  for (const company of packet.companies) {
    const id = accountId.parse(company.accountId);
    if (visible.has(id) || held.has(id))
      throw Error("Ambiguous account ID in research packet");
    visible.set(id, verdict(company, args.kind));
  }

  const counts = {
    supported: 0,
    contradicted: 0,
    unknown: 0,
    conflicting: 0,
    missing: 0,
  };
  const differences: Array<
    z.infer<typeof label> & { observed: keyof typeof counts; reason: string }
  > = [];
  const wrongIds: string[] = [];
  const missingIds: string[] = [];
  let hits = 0,
    predicted = 0,
    positives = 0,
    expectedUnknown = 0;
  for (const { accountId, expected } of args.labels) {
    const observed = visible.get(accountId) ?? "missing";
    visible.delete(accountId);
    counts[observed]++;
    if (expected === "unknown") expectedUnknown++;
    if (expected === "supported") positives++;
    if (observed === "supported" && expected !== "unknown") predicted++;
    if (observed === expected) {
      if (observed === "supported") hits++;
      continue;
    }
    let reason: string;
    if (observed === "missing") {
      missingIds.push(accountId);
      reason = held.has(accountId)
        ? "Held outside the cohort"
        : "Absent from the packet";
    } else if (observed === "conflicting")
      reason = "Both verifier verdicts recorded for this kind";
    else if (observed === "unknown")
      reason = "No decisive verifier verdict for this kind";
    else if (expected === "unknown") reason = "Human label is inconclusive";
    else {
      wrongIds.push(accountId);
      reason = "Opposite verifier verdict";
    }
    differences.push({ accountId, expected, observed, reason });
  }
  const ratio = (denominator: number) => ({
    numerator: hits,
    denominator,
    value: denominator ? hits / denominator : null,
  });
  return {
    run: run.id,
    graph: run.graph,
    revision: run.revision,
    packet: packet.id,
    review,
    kind: args.kind,
    coverage: {
      labelled: args.labels.length,
      ...counts,
      expectedUnknown,
      visible: packet.companies.length,
      held: packet.held.length,
      unlabelled: visible.size,
    },
    precision: ratio(predicted),
    recall: ratio(positives),
    wrongIds,
    missingIds,
    unlabelledIds: [...visible.keys()],
    differences,
  };
}
