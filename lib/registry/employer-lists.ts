import { z } from "zod";
import { employerResults } from "../ingest/employers";
import { active, type Ingest } from "../ingest/store";
import { observedManifest, type Cohort } from "./cohort";
import { append, read, registrySchema } from "./history";
import { localId } from "./identity";
import { marketCoverage } from "./market-coverage";

const selection = { run: localId, epoch: localId };
export const listCommand = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("index"), run: localId }),
  z.strictObject({
    op: z.literal("save"),
    ...selection,
    expected: z.array(z.enum(["investigate", "hold", "exclude"])),
  }),
  z.strictObject({ op: z.literal("open"), ...selection }),
]);

type Snapshot = Cohort & {
  epoch: number;
  leads: number;
  unresolved: ReturnType<typeof marketCoverage>["unresolved"];
};

function present(snapshot: Snapshot) {
  const {
    epoch,
    frozenAt,
    market,
    coverage,
    members,
    observations,
    leads,
    unresolved,
  } = snapshot;
  const rows = new Map(observations.map((row) => [row.id, row]));
  return {
    epoch,
    frozenAt,
    revision: market.revision,
    sources: coverage.map(({ source, status }) => ({ source, status })),
    verified: members.map(
      ({ accountId, registerObservationId, observationIds }) => ({
        accountId,
        name: rows.get(registerObservationId)!.company.name,
        documents: observationIds.map((id) => rows.get(id)!.company.document),
      }),
    ),
    unresolved,
    leads,
  };
}
export type EmployerList = ReturnType<typeof present>;
export type ListIndex = Pick<EmployerList, "epoch" | "frozenAt">[];

export function employerLists(
  ingest: Ingest,
  command: z.infer<typeof listCommand>,
) {
  const store = ingest.s;
  store.db.exec(registrySchema);
  const { run } = command;
  if (command.op === "index")
    return store.many<ListIndex[number]>(
      "select at frozenAt,json_extract(payload,'$.epoch') epoch from registry_entries where kind='cohort' and run=? order by seq desc",
      run,
    );

  const { epoch } = command;
  const key = "employers:" + run + ":" + epoch;
  const id = "cohort:" + key;
  const prior = read<Snapshot>(store, id);
  if (command.op === "open") {
    if (!prior) throw Error("Unknown employer list");
    return present(prior.value);
  }

  // Expiry can change a decision without changing the run epoch.
  const check = (rows: Snapshot["unresolved"]) => {
    if (
      rows.length !== command.expected.length ||
      rows.some((row, i) => row.decision !== command.expected[i])
    )
      throw Error("Posting decisions changed. Reload the saved run.");
  };
  if (prior) {
    check(prior.value.unresolved);
    return present(prior.value);
  }

  return store.tx(() => {
    const checkpoint = ingest.run(run);
    if (checkpoint.epoch !== epoch || active.includes(checkpoint.status))
      throw Error("The run changed. Reopen its saved results.");
    const at = new Date().toISOString();
    const config = ingest.version(checkpoint.version);
    const documents = ingest.documents(run);
    if (documents.some((d) => d.origin !== "live" || d.observed > at))
      throw Error("Only public receipts observed by the cutoff can be saved.");
    const market = marketCoverage(
      {
        ...checkpoint,
        revision: config.revision,
        branches: ingest.branches(run),
      },
      config,
      {
        documents,
        companies: ingest.companies(run),
        ...employerResults(ingest, run, undefined, Date.parse(at)),
      },
    );
    if (!market.accounts.size && !market.names)
      throw Error("No registered companies or employer postings in this run.");
    check(market.unresolved);
    const cohort = observedManifest(store, run, key, at);
    if (
      cohort.memberCount !== market.accounts.size ||
      cohort.members.some((m) => !market.accounts.has(m.accountId))
    )
      throw Error("Register evidence does not match this run.");

    const value: Snapshot = {
      ...cohort,
      epoch,
      leads: market.leads,
      unresolved: market.unresolved,
    };
    append(store, "cohort", { id, at, value }, run, null);
    return present(value);
  });
}
