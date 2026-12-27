import { buildGraph } from "../../../lib/agents/graph-builder";
import {
  checkGraph,
  nodePorts,
  type GraphDefinition,
  type Library,
  type Run,
} from "../../../lib/workflow";
import { describeOperations } from "../../../lib/workflow-operations";
import { testData, workflowServer } from "../../../lib/workflow-server";
import {
  command,
  digest,
  graphKey,
  nodeKey,
  type Checked,
  type Command,
  type Issue,
  type Ports,
  type Proposal,
  type RunSnapshot,
  type SavedGraph,
  type Workspace,
} from "../../components/graph-studio/model";
import { guarded } from "../guard";

export const dynamic = "force-dynamic";
type Server = Awaited<ReturnType<typeof workflowServer>>;

class Refused extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}

async function loadAll({ storage }: Server): Promise<Library> {
  const library = [];
  for (const { graph } of await storage.graphs())
    for (const { revision } of await storage.revisions(graph))
      library.push({
        revision,
        definition: (await storage.graph({ graph, revision }))!,
      });
  return library;
}

function check(
  { catalog }: Server,
  definition: GraphDefinition,
  library: Library,
): Checked {
  const ports: Record<string, Ports> = {};
  for (const node of definition.nodes)
    try {
      ports[nodeKey(node)] = nodePorts(node, library, catalog);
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
  return {
    id: run.id,
    number,
    graph: run.graph,
    revision: run.revision,
    event: { id: run.event.id, name: run.event.type },
    grants: run.grants.map((g) => g.id),
    state: run.status === "queued" ? "running" : run.status,
    trace: await storage.trace(run.id),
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

async function snapshots(server: Server) {
  const runs = (await server.storage.runs()).sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  );
  return Promise.all(
    runs
      .map((run, i) => [run, i + 1] as const)
      .slice(-20)
      .map(([run, number]) => snapshot(server, run, number)),
  );
}

// The most one run may spend. The operator approves each grant when starting.
const grantLimits: Record<string, { title: string; budgetMicros: number }> = {
  "companies-house.read": {
    title: "Search the Companies House register",
    budgetMicros: 0,
  },
  "message.send": { title: "Send messages you approve", budgetMicros: 0 },
  "source.read": { title: "Read public sources", budgetMicros: 0 },
  "model.call": {
    title: "Ask AI models, up to $1 per run",
    budgetMicros: 1_000_000,
  },
};

async function handle(server: Server, c: Command, signal: AbortSignal) {
  const { storage, workflow, catalog, models } = server;
  const one = async (id: string) => {
    const found = (await snapshots(server)).find((r) => r.id === id);
    if (!found) throw new Refused("That run is no longer here.", 404);
    return found;
  };
  switch (c.op) {
    case "open": {
      const library = await loadAll(server);
      const graphs: SavedGraph[] = [];
      for (const ref of await storage.graphs())
        graphs.push({
          definition: (await storage.graph(ref))!,
          revision: ref.revision,
          layout: await storage.layout(ref),
          layoutRevision: 1,
        });
      return {
        graphs,
        revisions: Object.fromEntries(
          library.map(({ definition, revision }) => [
            graphKey(definition.id, revision),
            definition,
          ]),
        ),
        catalog: describeOperations(catalog).map(
          ({ configSchema, ...entry }) => ({
            ...entry,
            config: configSchema as Workspace["catalog"][number]["config"],
          }),
        ),
        ports: Object.assign(
          {},
          ...library.map((g) => check(server, g.definition, library).ports),
        ),
        grants: Object.entries(grantLimits).map(([id, { title }]) => ({
          id,
          title,
          ready:
            testData() ||
            (id === "model.call"
              ? !!models.decisionModels
              : id === "companies-house.read"
                ? !!process.env.COMPANIES_HOUSE_KEY
                : id !== "message.send"),
        })),
        runs: await snapshots(server),
        testData: testData(),
      } satisfies Workspace;
    }
    case "check":
      return check(server, c.definition, await loadAll(server));
    case "save": {
      const ref = await workflow.save(c.definition, c.baseRevision, c.layout);
      return {
        definition: c.definition,
        revision: ref.revision,
        layout: c.layout,
        layoutRevision: 1,
      } satisfies SavedGraph;
    }
    case "propose": {
      if (!models.graphBuilderModel)
        throw new Refused(
          "Eve is not connected. " + models.missing.join(". "),
          422,
        );
      const library = await loadAll(server);
      const result = await buildGraph(
        {
          goal: c.goal,
          current: { revision: 0, definition: c.definition },
          library: library.filter((g) => g.definition.id !== c.definition.id),
          catalog,
          validate: (graph, all) => checkGraph(graph, all, catalog),
          signal,
        },
        models.graphBuilderModel,
      );
      if (result.status === "rejected")
        throw new Refused(
          "Eve could not build a valid graph: " + result.problems[0],
          422,
        );
      const { proposal, preview } = result;
      return {
        graph: c.definition.id,
        baseDigest: digest(c.definition),
        proposal,
        preview,
        ports: check(server, preview, [
          ...library,
          ...proposal.subgraphs.map((definition) => ({
            revision: 1,
            definition,
          })),
        ]).ports,
      } satisfies Proposal;
    }
    case "start": {
      const unknown = c.grants.find((g) => !Object.hasOwn(grantLimits, g));
      if (unknown) throw new Refused("Unknown permission: " + unknown, 422);
      const run = await workflow.start({
        graph: c.graph,
        revision: c.revision,
        event: { id: "manual-" + c.requestId, type: c.event },
        inputs: {},
        grants: c.grants.map((id) => ({
          id,
          budgetMicros: grantLimits[id].budgetMicros,
        })),
      });
      return one(run.id);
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
      return one(c.run);
    }
  }
}

export async function POST(req: Request) {
  if (!guarded(req, 1_500_000))
    return Response.json({ error: "Request refused." }, { status: 403 });
  const parsed = command.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    const { path, message } = parsed.error.issues[0];
    return Response.json(
      { error: `Not valid: ${path.join(" ")} ${message}` },
      { status: 400 },
    );
  }
  try {
    return Response.json(
      await handle(await workflowServer(), parsed.data, req.signal),
    );
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Request failed." },
      {
        status:
          error instanceof Refused
            ? error.status
            : // The worker's bundle has its own copy of this class.
              error instanceof Error && error.name === "InvalidGraph"
              ? 422
              : 409,
      },
    );
  }
}
