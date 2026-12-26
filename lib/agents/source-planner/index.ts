import { z } from "zod";
import {
  digest,
  freeze,
  instructions,
  modelResponse,
  outputSchema,
  plannerDraft,
  plannerSnapshot,
  text,
  timestamp,
  type PlannerModel,
  type PlannerSnapshot,
} from "./contracts";
import {
  coverageAtCutoff,
  gaps,
  inspect,
  validateItem,
  type ProposalItem,
  type Refusal,
} from "./policy";

export { plannerDraft, plannerPolicy, plannerSnapshot } from "./contracts";
export type { CatalogEntry, PlannerModel, PlannerSnapshot } from "./contracts";
export type { ProposalItem, Refusal } from "./policy";

async function requestDraft(
  agentVersion: PlannerSnapshot["agentVersion"],
  context: string,
  model: PlannerModel,
) {
  const size =
    Buffer.byteLength(context) +
    Buffer.byteLength(instructions) +
    Buffer.byteLength(JSON.stringify(outputSchema));
  if (size > agentVersion.maxContextBytes)
    throw Error("Planner context limit exceeded");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), agentVersion.deadlineMs);
  try {
    const deadline = new Promise<never>((_, reject) => {
      controller.signal.addEventListener(
        "abort",
        () => reject(Error("Planner deadline exceeded")),
        { once: true },
      );
    });
    const response = modelResponse.parse(
      await Promise.race([
        deadline,
        model({
          agentVersion,
          instructions,
          outputSchema,
          context,
          signal: controller.signal,
        }),
      ]),
    );
    if (
      response.model !== agentVersion.model ||
      response.costUsdCents > agentVersion.maxCostUsdCents
    )
      throw Error("Planner model or cost mismatch");
    const { json, ...receipt } = response;
    const draft = plannerDraft.parse(JSON.parse(json));
    return { draft, receipt };
  } finally {
    clearTimeout(timeout);
  }
}

type PlannerBody = {
  snapshotHash: string;
  agentVersion: PlannerSnapshot["agentVersion"];
  receipt: Omit<z.infer<typeof modelResponse>, "json"> | null;
  coverageGaps: ReturnType<typeof gaps>;
  items: ProposalItem[];
  refusals: Refusal[];
};

export type PlannerResult = PlannerBody & { proposalHash: string };

export async function proposeSources(
  input: PlannerSnapshot,
  model: PlannerModel,
): Promise<PlannerResult> {
  const snapshot = freeze(plannerSnapshot.parse(input));
  const { agentVersion, budget, brief, cutoffAt } = snapshot;
  const coverage = coverageAtCutoff(snapshot);
  const refusals: Refusal[] = [];
  const items: ProposalItem[] = [];
  const eligible = new Map<string, ReturnType<typeof inspect>["option"]>();
  for (const row of snapshot.catalog) {
    const { option, codes } = inspect(snapshot, row);
    if (codes.length) refusals.push({ sourceId: option.sourceId, codes });
    else eligible.set(option.sourceId, option);
  }

  let receipt: PlannerBody["receipt"] = null;
  if (eligible.size) {
    const context = JSON.stringify({
      brief,
      budget,
      cutoffAt,
      catalog: [...eligible.values()],
      coverage: coverage
        .filter(
          (c) => eligible.get(c.source)?.sourceRevision === c.sourceRevision,
        )
        .map(({ source, query, state, status, documents }) => ({
          source,
          query,
          state,
          status,
          documents,
        })),
    });
    const response = await requestDraft(agentVersion, context, model);
    receipt = response.receipt;
    let requests = 0;
    let cost = 0;
    const seen = new Set<string>();
    for (const item of response.draft.items) {
      const { sourceId } = item;
      const row = snapshot.catalog.find((c) => c.source.id === sourceId);
      if (!row) {
        refusals.push({ sourceId, codes: ["ABSENT_SOURCE"] });
        continue;
      }
      const option = eligible.get(sourceId);
      if (!option) continue; // Refusal already recorded during preflight.
      if (seen.has(sourceId)) {
        refusals.push({ sourceId, codes: ["DUPLICATE_SOURCE"] });
        continue;
      }
      seen.add(sourceId);
      const proposal = validateItem(item, option, row);
      if ("codes" in proposal) {
        refusals.push(proposal);
      } else if (requests + proposal.stopAfterRequests > budget.maxRequests) {
        refusals.push({ sourceId, codes: ["REQUEST_LIMIT"] });
      } else if (cost + proposal.costUsdCents[1] > budget.maxUsdCents) {
        refusals.push({ sourceId, codes: ["COST_LIMIT"] });
      } else {
        items.push(proposal);
        requests += proposal.stopAfterRequests;
        cost += proposal.costUsdCents[1];
      }
    }
  }
  const body: PlannerBody = {
    snapshotHash: digest(snapshot),
    agentVersion,
    receipt,
    coverageGaps: gaps(snapshot, coverage, items),
    items,
    refusals,
  };
  return freeze({ ...body, proposalHash: digest(body) });
}

// The trusted journal (or a human review of that journal) supplies the digest.
// A digest from the untrusted record itself is not proof of approval.
export function replayProposal(
  input: PlannerSnapshot,
  record: PlannerResult,
  trustedHash: string,
): PlannerResult {
  const { proposalHash, ...body } = structuredClone(record);
  if (proposalHash !== trustedHash || digest(body) !== trustedHash)
    throw Error("Changed proposal");
  if (body.snapshotHash !== digest(plannerSnapshot.parse(input)))
    throw Error("Changed planner snapshot");
  return freeze({ ...body, proposalHash });
}

const approval = z.strictObject({
  reviewerId: text(120),
  reviewedAt: timestamp,
  decision: z.literal("approve"),
  expectedRevision: z.int().positive(),
  proposalHash: z.string().regex(/^[a-f0-9]{64}$/),
});

// Call only with an authenticated operator decision and freshly loaded snapshot.
// The writer still owns the atomic revision check. This binding carries request
// caps that a standalone Plan v1 cannot represent.
export function bindReviewedPlan(
  current: PlannerSnapshot,
  record: PlannerResult,
  decision: z.infer<typeof approval>,
) {
  const review = approval.parse(decision);
  if (review.expectedRevision !== current.expectedRevision)
    throw Error("Stale review");
  const proposal = replayProposal(current, record, review.proposalHash);
  if (!proposal.items.length) throw Error("Empty proposal");
  return freeze({
    review,
    proposal,
    marketId: current.marketId,
    marketRevision: current.marketRevision,
    ingestVersion: current.ingestVersion,
    expectedRevision: current.expectedRevision,
    budget: { ...current.budget },
  });
}
