import type { Plan, SourceStatus, State } from "../ingest/plan";
import type { Store } from "../store";
import { append, entries } from "./history";
import { connectorRevisions } from "./capture";

type Status = SourceStatus | "not applicable" | "unknown";
type Receipt = {
  source: string;
  status: Status;
  issue: string | null;
  requests: number;
};

function latest(store: Store, run: number, cutoff: string) {
  const receipts = entries<Receipt>(store, "coverage", run, cutoff);
  return new Map(receipts.map((entry) => [entry.value.source, entry]));
}

// Current branch state has no historical timestamp. It becomes knowable only
// at capture time. Never backdate a successful retry to the document date.
export function captureCoverage(store: Store, run: number, at: string) {
  const prior = latest(store, run, at);
  const branches = store.many<{
    source: string;
    state: string;
    requests: number;
  }>(
    "select source,state,requests from ingest_sources where run=? order by source",
    run,
  );
  for (const { source, state, requests } of branches) {
    const branch: State = JSON.parse(state);
    let status = branch.status;
    if (
      status === "complete" &&
      (branch.queue?.length ||
        branch.missed?.length ||
        branch.issue ||
        branch.results)
    )
      status = "limited";
    const value: Receipt = {
      source,
      status,
      requests,
      issue: branch.issue ?? null,
    };
    const last = prior.get(source);
    if (last && JSON.stringify(last.value) === JSON.stringify(value)) continue;
    const id = "coverage:" + crypto.randomUUID();
    append(store, "coverage", { id, at, value }, run, null);
  }
}

export function coverageAt(
  store: Store,
  run: number,
  version: number,
  plan: Plan,
  cutoff: string,
) {
  const prior = latest(store, run, cutoff);
  const revisions = connectorRevisions(store, run);
  return plan.sources.map((source) => {
    const receipt = prior.get(source.id);
    return {
      run,
      version,
      source: source.id,
      kind: source.kind,
      connectorRevision: Object.hasOwn(revisions, source.id)
        ? revisions[source.id]
        : null,
      receiptId: receipt?.id ?? null,
      recordedAt: receipt?.at ?? null,
      status: receipt?.value.status ?? ("unknown" as Status),
      issue: receipt ? receipt.value.issue : "No receipt by cutoff",
      requests: receipt?.value.requests ?? null,
    };
  });
}

// Use only for a missing finding, within the specified query scope.
export function missingness(status: Status) {
  switch (status) {
    case "complete":
      return "not observed";
    case "not applicable":
      return "not applicable";
    case "failed":
    case "disconnected":
    case "not allowed":
      return "source unavailable";
    default:
      return "unknown";
  }
}
