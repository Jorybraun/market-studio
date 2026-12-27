import { z } from "zod";
import type { Store } from "../store";
import { binding, captureDocuments } from "./capture";
import { captureCoverage, coverageAt } from "./coverage";
import { observationsAt } from "./review";
import { append, read, retry, retryRequest } from "./history";
import { label, localId, project, utc, type Account } from "./identity";

const clause = z.strictObject({
  field: z.enum(["number", "name", "status", "sic", "region"]),
  anyOf: z.array(label).min(1),
});
// A rule revision binds to one immutable ingest plan version. Every include
// clause must match. A single matching exclusion vetoes membership.
const marketSchema = z.strictObject({
  id: label,
  revision: localId,
  version: localId,
  include: z.array(clause).min(1),
  exclude: z.array(clause),
});
export type RegistryMarket = z.infer<typeof marketSchema>;

const requestSchema = z.strictObject({
  requestKey: label,
  operator: label,
  marketId: label,
  revision: localId,
  cutoffAt: utc,
  runIds: z
    .array(localId)
    .min(1)
    .refine((runs) => new Set(runs).size === runs.length),
});
export type FreezeRequest = z.infer<typeof requestSchema>;
const marketKey = (id: string, revision: number) =>
  "market:" + JSON.stringify([id, revision]);

export function defineMarket(store: Store, input: RegistryMarket) {
  const value = marketSchema.parse(input);
  const id = marketKey(value.id, value.revision);
  return store.tx(() => {
    const prior = retry(store, id, value);
    if (prior) return prior;
    if (!store.one("select id from ingest_versions where id=?", value.version))
      throw Error("Unknown plan version");
    return append(
      store,
      "market",
      { id, at: new Date().toISOString(), value },
      null,
      null,
    );
  });
}

function evaluate(account: Account, market: RegistryMarket) {
  // project orders observations by observation time, then document id.
  // Reviewed pages can supply evidence but cannot overwrite register fields.
  const row = account.observations
    .filter((r) => r.disposition === "exact")
    .at(-1)!;
  function match({ field, anyOf }: z.infer<typeof clause>) {
    const raw = row.company[field].trim();
    if (!raw) return { field, match: null };
    const values = field === "sic" ? raw.split(/[;,\s]+/) : [raw];
    return { field, match: values.some((v) => anyOf.includes(v)) };
  }
  const include = market.include.map(match),
    exclude = market.exclude.map(match);
  function disposition() {
    if (exclude.some((c) => c.match) || include.some((c) => c.match === false))
      return "excluded" as const;
    if ([...include, ...exclude].some((c) => c.match === null))
      return "unknown" as const;
    return "eligible" as const;
  }
  return {
    accountId: account.id,
    disposition: disposition(),
    include,
    exclude,
    registerObservationId: row.id,
    observationIds: account.observations.map((o) => o.id),
  };
}

function manifest(
  store: Store,
  request: FreezeRequest,
  id: string,
  frozenAt: string,
  market: RegistryMarket,
) {
  const { cutoffAt, runIds } = request;
  if (cutoffAt > frozenAt) throw Error("Future cutoff");
  const coverage = runIds.flatMap((run) => {
    const { version, config, created } = binding(store, run);
    if (version !== market.version || created > cutoffAt)
      throw Error("Run outside market revision or cutoff");
    return coverageAt(store, run, version, config, cutoffAt);
  });
  const observations = runIds.flatMap((run) => [
    ...observationsAt(store, run, cutoffAt).values(),
  ]);
  if (new Set(observations.map((o) => o.citation?.origin)).size > 1)
    throw Error("Cannot combine fixture and live observations");
  const result = project(observations);
  const assessed = result.accounts.map((account) => evaluate(account, market));
  const members = assessed.filter((a) => a.disposition === "eligible");
  return {
    id,
    request,
    frozenAt,
    market,
    coverage,
    members,
    memberCount: members.length,
    held: assessed.filter((a) => a.disposition !== "eligible"),
    observations: result.observations,
    reviewIds: result.reviews.map((r) => r.id),
  };
}
export type Cohort = ReturnType<typeof manifest>;

// The saved workflow defines the scope. There is no second eligibility
// filter: every exact account was observed, not necessarily an ICP match.
// Capture and append the resulting list in the caller's single transaction.
export function observedManifest(
  store: Store,
  run: number,
  requestKey: string,
  at: string,
) {
  const { version, config } = binding(store, run);
  captureDocuments(store, run, version, config, at);
  captureCoverage(store, run, at);
  const market = {
    id: "observed-workflow:" + version,
    version,
    revision: config.revision,
    include: [],
    exclude: [],
  };
  const request = requestSchema.parse({
    requestKey,
    operator: "Local operator",
    marketId: market.id,
    revision: market.revision,
    cutoffAt: at,
    runIds: [run],
  });
  return manifest(store, request, "cohort:" + requestKey, at, market);
}

export function readCohort(store: Store, id: string) {
  const snapshot = id.startsWith("cohort:") && read<Cohort>(store, id);
  if (!snapshot) throw Error("Unknown cohort");
  return snapshot.value;
}

// The complete membership and coverage receipt are one immutable SQLite row.
export function freezeCohort(store: Store, input: FreezeRequest) {
  const request = requestSchema.parse(input);
  request.runIds.sort((a, b) => a - b);
  const id = "cohort:" + request.requestKey;
  return store.tx(() => {
    const prior = retryRequest<Cohort>(store, id, request);
    if (prior) return prior.value;
    const at = new Date().toISOString();
    const market = read<RegistryMarket>(
      store,
      marketKey(request.marketId, request.revision),
    );
    if (!market || market.at > request.cutoffAt)
      throw Error("Market revision unavailable at cutoff");
    const value = manifest(store, request, id, at, market.value);
    append(store, "cohort", { id, at, value }, null, null);
    return value;
  });
}
