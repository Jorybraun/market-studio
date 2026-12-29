import { z } from "zod";
import { hosted, spendCapMicros } from "./hosted";
import { isRetired } from "./workflow-templates/origin";
import { loadLibrary, pinnedAuthorityProblems } from "./workflow/graph";
import { authorable, historyOnlyGraphs } from "./workflow/model-authority";
import {
  inspectionContext,
  runHistory,
  evaluateRunRoutes,
} from "./workflow/run-inspection";
import { compareRuns } from "./workflow/run-comparison";
import { followUpReview } from "./workflow/follow-up";
import { approvedLists } from "./workflow/reviewed-lists";
import { agentHandoffs } from "../app/components/graph-studio/agent-handoffs";
import { followUps, followUpTasks } from "./workflow/follow-up-queue";
import {
  planningModels,
  researchBindingProblems,
} from "./agents/graph-builder/market-catalogue";
import { applyPatch } from "./agents/graph-builder/patch";
import { buildGraph } from "./agents/graph-builder";
import {
  baseType,
  checkGraph,
  dataRef,
  evidence,
  grantsOf,
  nodePorts,
  operationKey,
  type DataDefinition,
  type GraphDefinition,
  type Library,
  type Run,
  type SavedData,
} from "./workflow";
import {
  createOperationCatalog,
  describeOperations,
  portTypes,
} from "./workflow-operations";
import { workflowServer } from "./workflow-server";
import { verifiedCompanyOutputs } from "./workflow/company-review";
import {
  digest,
  graphKey,
  nodeKey,
  runDataMode,
  type Checked,
  type Command,
  type Issue,
  type Ports,
  type Proposal,
  type RunSnapshot,
  type SavedGraph,
  type Workspace,
} from "../app/components/graph-studio/model";

export type Server = Awaited<ReturnType<typeof workflowServer>>;

export class Refused extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}

async function loadAll({ storage }: Server, history?: Set<string>) {
  const library = [];
  const graphs: SavedGraph[] = [];
  for (const latest of await storage.graphs()) {
    const { graph } = latest;
    for (const { revision } of await storage.revisions(graph)) {
      const ref = { graph, revision };
      const definition = (await storage.graph(ref))!;
      const layout =
        history && revision === latest.revision
          ? await storage.layout(ref)
          : undefined;
      const retired = await isRetired(storage, ref, definition, layout);
      library.push({ revision, definition, retired });
      if (layout)
        graphs.push({
          definition,
          revision,
          retired,
          layout,
          layoutRevision: 1,
        });
    }
  }
  if (!history) return { library, graphs };
  // Old workspaces may still have untouched auto-installed revisions. Only
  // send those needed by a stored run or an operator's own saved graph.
  const visible = new Set(history);
  for (const g of library) if (!g.retired) visible.add(g.definition.id);
  const pending = library.filter((g) => visible.has(g.definition.id));
  const pinned = new Map(
    library.map((g) => [graphKey(g.definition.id, g.revision), g]),
  );
  for (const entry of pending) {
    for (const node of entry.definition.nodes) {
      if (node.kind === "operation") continue;
      const child = pinned.get(graphKey(node.body.graph, node.body.revision));
      if (child?.retired && !visible.has(child.definition.id)) {
        visible.add(child.definition.id);
        pending.push(child);
      }
    }
  }
  return {
    library: library.filter((g) => visible.has(g.definition.id)),
    graphs: graphs.filter((g) => visible.has(g.definition.id)),
  };
}

function check(
  { catalog }: Pick<Server, "catalog">,
  definition: GraphDefinition,
  library: Library,
): Checked {
  const ports: Record<string, Ports> = {};
  for (const node of definition.nodes)
    try {
      const operation =
        node.kind === "operation" &&
        catalog.get(operationKey(node.operation, node.revision));
      ports[nodeKey(node)] = {
        ...nodePorts(node, library, catalog),
        ...(operation && { grants: [...grantsOf(operation, node.config)] }),
      };
    } catch {
      // checkGraph reports the reason.
    }
  const issues = checkGraph(definition, library, catalog).map(
    (message): Issue => {
      const [, kind, id] = /^(Node|Edge) "([^"]+)"/.exec(message) ?? [];
      return { message, ...(kind && { [kind.toLowerCase()]: id }) };
    },
  );
  return { ports, issues };
}

const fields = z.record(
  z.string(),
  z.strictObject({ value: z.json(), evidence: z.array(evidence) }),
);
const records = z.union([
  fields,
  z.array(z.strictObject({ key: z.string(), value: fields })).min(1),
]);
const isRecords = (value: unknown) => records.safeParse(value).success;

async function snapshot(
  { storage }: Server,
  run: Run,
  number: number,
): Promise<RunSnapshot> {
  const seen = new Map<string, number>();
  const holds = (await storage.holds(run.id)).map((hold) => {
    const key = JSON.stringify(hold.path);
    const attempt = (seen.get(key) ?? 0) + 1;
    seen.set(key, attempt);
    return { ...hold, attempt };
  });
  let reviewedChange: RunSnapshot["reviewedChange"];
  if (run.event.type === "reviewed.coverage.changed") {
    for (const hold of holds) {
      const choice = hold.decision?.choice;
      if (hold.kind !== "wait" || (choice !== "plan" && choice !== "dismiss"))
        continue;
      const review = followUpReview.safeParse(hold.payload).data;
      if (
        review &&
        review.mode === runDataMode(run.manifest.dependencies.data) &&
        review.after.run === run.event.causedBy
      ) {
        reviewedChange = { choice, review };
        break;
      }
    }
  }
  const incomplete =
    run.status === "complete" && run.outputs?.incomplete
      ? portTypes.cohort.safeParse(run.outputs.incomplete).data
      : undefined;
  const outcomes = await storage.outcomes(run.id);
  const verified = await verifiedCompanyOutputs(storage, run, outcomes);
  const specialistHandoffs = holds.flatMap(({ kind, decision, payload }) =>
    kind === "wait" &&
    (!decision ||
      (run.status === "complete" &&
        ["approved", "needsResearch", "rejected"].includes(decision.choice)))
      ? agentHandoffs(payload)
      : [],
  );
  return {
    id: run.id,
    ...(specialistHandoffs.length && { specialistHandoffs }),
    ...(reviewedChange && { reviewedChange }),
    dataMode: runDataMode(run.manifest?.dependencies?.data),
    number,
    graph: run.graph,
    revision: run.revision,
    event: { id: run.event.id, name: run.event.type },
    grants: run.grants.map((g) => g.id),
    state: run.status === "queued" ? "running" : run.status,
    trace: await storage.trace(run.id),
    ...(incomplete &&
      !incomplete.members.length && {
        incomplete: {
          excluded: incomplete.excluded.map(
            ({ accountId, name, rule, reason }) => ({
              accountId,
              name,
              rule,
              reason,
            }),
          ),
          held: incomplete.held.map(({ accountId, name, reason }) => ({
            accountId,
            name,
            reason,
          })),
          coverage: incomplete.coverage,
        },
      }),
    ...(run.status === "complete" && {
      experiments: portTypes["enrichment-study"].safeParse(
        run.outputs?.experiments,
      ).data,
      observations: Object.entries(run.outputs ?? {}).flatMap(([key, value]) =>
        value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        "outcome" in value &&
        "scopeQuestion" in value &&
        isRecords(value)
          ? [{ key, value, verified: verified.has(key) }]
          : [],
      ),
      reviewedPackets: holds.flatMap(({ kind, decision, payload }) =>
        kind === "wait" &&
        decision &&
        ["approved", "needsResearch", "rejected"].includes(decision.choice) &&
        portTypes.packet.safeParse(payload).success
          ? [{ choice: decision.choice, payload }]
          : [],
      ),
    }),
    // Only a person's own data. Built-in values have their own views.
    data: outcomes.filter(({ value }) => isRecords(value)),
    holds: holds
      .filter((h) => !h.decision)
      .map(({ id, path, attempt, reason, choices, payload }) => ({
        id,
        path,
        attempt,
        reason,
        choices,
        payload,
      })),
  };
}

async function numberedRuns({ storage }: Server) {
  return (await storage.runs())
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((run, i) => ({ run, number: i + 1 }));
}

// Recent runs, plus older ones that still wait for a person.
async function snapshots(
  server: Server,
  runs: Awaited<ReturnType<typeof numberedRuns>>,
) {
  return Promise.all(
    runs
      .filter(({ run }, i) => i >= runs.length - 20 || run.status === "held")
      .map(({ run, number }) => snapshot(server, run, number)),
  );
}

// The most one run may spend. The operator approves each grant when starting.
export const grantLimits: Record<
  string,
  { title: string; budgetMicros: number }
> = {
  "companies-house.read": {
    title: "Search the Companies House register",
    budgetMicros: 0,
  },
  "source.read": { title: "Read public sources", budgetMicros: 0 },
  "model.call": {
    title: "Ask AI models, up to $1 per run",
    budgetMicros: 1_000_000,
  },
};

/**
 * Built-in values record approvals and checked facts, so nobody can supply them
 * when starting a run: only the market to search and their own data.
 */
export async function checkSupplied(
  { storage }: Server,
  ref: { graph: string; revision: number },
  inputs: Record<string, unknown>,
) {
  const definition = await storage.graph(ref);
  if (await isRetired(storage, ref, definition ?? undefined))
    throw new Refused(
      "This retired graph is available for historical review only.",
      422,
    );
  for (const name of Object.keys(inputs)) {
    let type = definition?.inputs[name]?.type ?? "";
    while (type !== baseType(type)) type = baseType(type);
    if (type !== "market" && !dataRef(type))
      throw new Refused(`A run cannot be given the input "${name}"`, 422);
  }
}

export async function handle(server: Server, c: Command, signal: AbortSignal) {
  const { storage, workflow, catalog, models } = server;
  const one = async (id: string) => {
    const found = (await numberedRuns(server)).find((r) => r.run.id === id);
    if (!found) throw new Refused("That run is no longer here.", 404);
    return snapshot(server, found.run, found.number);
  };
  switch (c.op) {
    case "open": {
      const runs = await numberedRuns(server);
      const { library, graphs } = await loadAll(
        server,
        new Set(runs.map(({ run }) => run.graph)),
      );
      const historyOnly = historyOnlyGraphs(library, catalog);
      const contracts = describeOperations(catalog).map(
        ({ configSchema, ...entry }) => ({
          ...entry,
          config: configSchema as Workspace["catalog"][number]["config"],
        }),
      );
      // Keep old settings available for inspecting actual stored cards only.
      const referenced = new Set(
        library.flatMap(({ definition }) =>
          definition.nodes.flatMap((n) =>
            n.kind === "operation"
              ? [operationKey(n.operation, n.revision)]
              : [],
          ),
        ),
      );
      const connected = planningModels(server.dependencies).specialists;
      const planningUnavailable = !models.graphBuilderModel
        ? "Eve is offline. This workspace needs Vercel AI Gateway and model pricing configured before it can plan."
        : spendCapMicros() === 0
          ? "Eve planning is disabled. This workspace has a zero spending limit."
          : null;
      return {
        planningUnavailable,
        graphs: graphs.map((g) =>
          historyOnly.has(graphKey(g.definition.id, g.revision))
            ? { ...g, historyOnly: true }
            : g,
        ),
        revisions: Object.fromEntries(
          library.map(({ definition, revision }) => [
            graphKey(definition.id, revision),
            definition,
          ]),
        ),
        catalog: contracts.filter(authorable),
        historyCatalog: contracts.filter(
          (step) =>
            !authorable(step) &&
            referenced.has(operationKey(step.id, step.revision)),
        ),
        ports: Object.assign(
          {},
          ...library.map((g) => check(server, g.definition, library).ports),
        ),
        grants: Object.entries(grantLimits).map(([id, { title }]) => ({
          id,
          title,
          ready:
            id === "model.call"
              ? connected.length > 0
              : id !== "companies-house.read" ||
                !!process.env.COMPANIES_HOUSE_KEY,
        })),
        runs: await snapshots(server, runs),
        data: await storage.allData(),
        types: Object.keys(portTypes),
        models: connected,
        localFollowUps: !hosted(),
      } satisfies Workspace;
    }
    case "accounts":
    case "followUps": {
      if (c.op !== "accounts" && hosted())
        throw new Refused(
          "Follow-ups are available in local Studio only.",
          403,
        );
      const runs = (await numberedRuns(server)).reverse();
      const lists = await approvedLists(storage, runs);
      if (c.op === "accounts") return lists.map(({ entry }) => entry);
      return {
        choices: followUps(lists, c.graph, c.mode).map(({ choice }) => choice),
        tasks: followUpTasks(
          runs.map(({ run }) => run),
          c.graph,
          c.mode,
        ),
      };
    }
    case "check": {
      const children = await loadLibrary(c.definition, (ref) =>
        storage.graph(ref),
      );
      const result = check(server, c.definition, children);
      for (const message of pinnedAuthorityProblems(children, catalog))
        result.issues.push({ message });
      return result;
    }
    case "save": {
      const ref = await workflow.save(c.definition, c.baseRevision, c.layout);
      return {
        definition: c.definition,
        retired: await isRetired(storage, ref, c.definition, c.layout),
        revision: ref.revision,
        layout: c.layout,
        layoutRevision: 1,
      } satisfies SavedGraph;
    }
    case "saveData":
      return {
        definition: c.definition,
        revision: await storage.saveData(c.definition, c.baseRevision),
      } satisfies SavedData;
    case "propose": {
      if (c.reviewRun && c.previous)
        throw new Refused(
          "Review a run separately from a prior proposal.",
          422,
        );
      if (
        c.reviewRun &&
        c.selected &&
        !c.definition.nodes.some((node) => node.id === c.selected)
      )
        throw new Refused("Choose a card on the pinned root graph.", 422);
      const review = c.reviewRun
        ? await inspectionContext(
            storage,
            c.reviewRun,
            c.definition,
            c.selected,
          )
        : undefined;
      if (c.reviewRun && !review)
        throw new Refused(
          "Choose a run of the unchanged current saved revision.",
        );
      if (
        review &&
        c.selected &&
        !review.report.routes.some((r) => r.path[0] === c.selected)
      )
        throw new Refused(
          "Wait for the selected card to appear in the trace.",
          422,
        );
      let visible = c.definition;
      if (c.previous) {
        if (c.previous.baseDigest !== digest(c.definition))
          throw new Refused("This graph changed. Request a fresh preview.");
        if (Buffer.byteLength(JSON.stringify(c.previous.proposal)) > 64_000)
          throw new Refused(
            "This preview is too large to revise in one turn. Narrow the draft first.",
            422,
          );
        try {
          visible = applyPatch(c.definition, c.previous.proposal.changes);
        } catch {
          throw new Refused(
            "The previous changes no longer fit this graph.",
            422,
          );
        }
      }
      if (c.selected && !visible.nodes.some((node) => node.id === c.selected))
        throw new Refused("Choose a step in the draft", 422);
      if (!models.graphBuilderModel)
        throw new Refused(
          "Eve is not connected. " + models.missing.join(". "),
          422,
        );
      // A review may inspect only the exact tree pinned when this run began.
      // It cannot propose schemas, so no workspace data catalogue is needed.
      const library = review ? review.library : (await loadAll(server)).library;
      const data = review ? [] : await storage.allData();
      const prior = c.previous?.proposal;
      if (
        prior &&
        (prior.subgraphs.some(({ id }) =>
          library.some((g) => g.definition.id === id),
        ) ||
          prior.data.some(({ id }) => data.some((d) => d.definition.id === id)))
      )
        throw new Refused(
          "A draft graph or record ID is now in use. Request a fresh preview.",
          422,
        );
      // Data Eve proposes is not saved until the operator applies it.
      const withData = (drafts: readonly DataDefinition[]) =>
        createOperationCatalog({
          ...server.dependencies,
          findData: (data, revision) =>
            storage.data(data, revision) ??
            (revision === 1 ? drafts.find((d) => d.id === data) : undefined),
        });
      const result = await buildGraph(
        {
          goal: c.goal,
          sourceAccess: {
            pageReader: !!server.dependencies.readPage,
            companiesHouse:
              !!server.dependencies.searchRegister &&
              !!process.env.COMPANIES_HOUSE_KEY,
            collection:
              !!server.dependencies.ingest &&
              !!server.dependencies.driveSources,
            registryCollection:
              !!server.dependencies.ingest &&
              !!server.dependencies.driveSources &&
              !!process.env.COMPANIES_HOUSE_KEY,
          },
          runInspection: review?.report,
          previous: c.previous?.proposal,
          models: planningModels(server.dependencies),
          selected: c.selected,
          current: {
            revision: review?.report.revision ?? 0,
            definition: c.definition,
          },
          library: library.filter((g) => g.definition.id !== c.definition.id),
          catalog,
          data,
          validate: (graph, all, drafts) => [
            ...checkGraph(graph, all, withData(drafts)),
            ...researchBindingProblems(server.dependencies, graph),
          ],
          signal,
        },
        models.graphBuilderModel,
      );
      if (result.status === "rejected")
        throw new Refused("Eve paused. " + result.problems[0], 422);
      const { proposal, preview } = result;
      const combined = [
        ...library,
        ...proposal.subgraphs.map((definition) => ({
          revision: 1,
          definition,
        })),
      ];
      const drafts = { catalog: withData(proposal.data) };
      return {
        source: "eve",
        ...(result.marketReview && { marketReview: result.marketReview }),
        graph: c.definition.id,
        baseDigest: digest(c.definition),
        proposal,
        preview,
        ports: Object.assign(
          {},
          ...[...proposal.subgraphs, preview].map(
            (g) => check(drafts, g, combined).ports,
          ),
        ),
      } satisfies Proposal;
    }
    case "start": {
      const unknown = c.grants.find((g) => !Object.hasOwn(grantLimits, g));
      if (unknown) throw new Refused("Unknown permission: " + unknown, 422);
      await checkSupplied(server, c, c.inputs);
      const run = await workflow.start({
        graph: c.graph,
        revision: c.revision,
        event: {
          id: "manual-" + c.requestId,
          type: c.event,
          ...(c.payload !== undefined && { payload: c.payload }),
        },
        inputs: c.inputs,
        grants: c.grants.map((id) => ({
          id,
          budgetMicros: grantLimits[id].budgetMicros,
        })),
      });
      const { dispatchRun } = await import("./workflow-server");
      await dispatchRun(run.id);
      return one(run.id);
    }
    case "evaluateRunRoutes":
      return evaluateRunRoutes(storage, { cases: c.cases });
    case "compareRuns":
      return compareRuns(storage, c.before, c.after);
    case "inspectRun": {
      const history = await runHistory(storage, c.run, c.activityPath);
      if (!history)
        throw new Refused("Cannot verify the run's saved graph revisions.");
      return history;
    }
    case "snapshot":
      return one(c.run);
    case "stop":
      await storage.cancel(c.run);
      return one(c.run);
    case "decide": {
      const hold = (await one(c.run)).holds.find(
        (h) =>
          h.attempt === c.attempt &&
          JSON.stringify(h.path) === JSON.stringify(c.path),
      );
      if (!hold) throw new Refused("That decision was already made.");
      await storage.decide(hold.id, {
        choice: c.choice,
        note: c.note,
        by: "operator",
      });
      const { resumeRun } = await import("./workflow-server");
      await resumeRun(c.run);
      return one(c.run);
    }
  }
}
