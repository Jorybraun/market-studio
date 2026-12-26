import { z } from "zod";
import type { Store } from "../store";
import {
  label,
  localId,
  nameKey,
  utc,
  type AccountObservation,
} from "./identity";
import { entries, type Entry } from "./history";

export const operatorRequest = {
  requestKey: label,
  operator: label,
  reason: label,
  run: localId,
  observationId: label,
};
export const reviewSchema = z.discriminatedUnion("action", [
  z.strictObject({
    ...operatorRequest,
    expectedRevision: localId,
    action: z.literal("link"),
    accountId: label,
    registerObservationId: label,
  }),
  z.strictObject({
    ...operatorRequest,
    expectedRevision: localId,
    action: z.enum(["reject", "hold"]),
  }),
]);
export type ReviewDecision = z.infer<typeof reviewSchema>;
export type ReviewRecord = {
  request: ReviewDecision;
  supersedes: string | null;
};

export function applyDecision(
  observations: Map<string, AccountObservation>,
  entry: Entry<ReviewRecord>,
) {
  const decision = entry.value.request;
  const row = observations.get(decision.observationId);
  if (
    !row ||
    row.disposition === "exact" ||
    (row.decisionId ?? null) !== entry.value.supersedes ||
    row.revision !== decision.expectedRevision
  )
    throw Error("Unknown or stale review");
  let accountId: string | null = null;
  if (decision.action === "link") {
    const register = observations.get(decision.registerObservationId);
    if (
      !register ||
      register.disposition !== "exact" ||
      register.accountId !== decision.accountId
    )
      throw Error("Cite a matching register observation");
    if (row.company.number && row.company.number !== register.company.number)
      throw Error("Conflicting registration numbers");
    if (
      !row.company.number &&
      nameKey(row.company.name) !== nameKey(register.company.name)
    )
      throw Error("Missing corroboration for this subject");
    accountId = decision.accountId;
  }
  observations.set(row.id, {
    ...row,
    accountId,
    decisionId: entry.id,
    decidedAt: entry.at,
    revision: row.revision + 1,
    disposition: accountId
      ? "linked"
      : decision.action === "reject"
        ? "rejected"
        : "review",
  });
}

export function observationsAt(store: Store, run: number, cutoff: string) {
  localId.parse(run);
  utc.parse(cutoff);
  const rows = new Map<string, AccountObservation>();
  for (const { value } of entries<AccountObservation>(
    store,
    "observation",
    run,
    cutoff,
  )) {
    if (
      value.company.observed <= cutoff &&
      value.citation &&
      value.citation.observed <= cutoff
    )
      rows.set(value.id, value);
  }
  for (const decision of entries<ReviewRecord>(store, "review", run, cutoff))
    applyDecision(rows, decision);
  return rows;
}
