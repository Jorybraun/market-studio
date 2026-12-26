import { summarizeCoverage } from "../ingest/market";
import type { Branch, IngestRun, Plan, SourceStatus } from "../ingest/plan";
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
  const checkpoint = store.one<Omit<IngestRun, "branches">>(
    `select r.id,r.version,r.status,r.epoch,r.created,v.name,v.revision,
      (select count(*) from ingest_documents where run=r.id) documents
    from ingest_runs r join ingest_versions v on v.id=r.version where r.id=?`,
    run,
  );
  if (!checkpoint) throw Error("Unknown run");
  const branches = store
    .many<{
      source: string;
      state: string;
      requests: number;
    }>(
      "select source,state,requests from ingest_sources where run=? order by source",
      run,
    )
    .map<Branch>(({ source, state, requests }) => ({
      run,
      source,
      requests,
      state: { queue: [], missed: [], skipped: {}, ...JSON.parse(state) },
    }));
  const { sources } = summarizeCoverage({ ...checkpoint, branches });
  for (const summary of sources) {
    const { source, reportedStatus, reason } = summary;
    const value: Receipt = {
      source,
      status: summary.coverage === "partial" ? "limited" : reportedStatus,
      requests: summary.requests,
      issue: reason === reportedStatus ? null : reason,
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
