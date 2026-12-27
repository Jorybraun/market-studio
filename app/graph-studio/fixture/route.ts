import { guarded } from "../../api/guard";
import {
  command,
  digest,
  graphKey,
  type Command,
  type SavedGraph,
  type Workspace,
} from "../../components/graph-studio/model";
import { check, type Revisions } from "./compile";
import { propose } from "./eve";
import { catalog, grants } from "./operations";
import { FixtureRun } from "./runner";
import { seeds } from "./seeds";

export const dynamic = "force-dynamic";

type Store = {
  graphs: Map<string, SavedGraph>;
  revisions: Revisions;
  runs: Map<string, { run: FixtureRun; request: string }>;
  started: number;
};
// Memory only. Restarting the server clears every fixture workspace.
const shared = globalThis as { graphStudio?: Map<string, Store> };
const stores: Map<string, Store> = (shared.graphStudio ??= new Map());

function open(workspace: string) {
  const known = stores.get(workspace);
  if (known) return known;
  const store: Store = {
    graphs: new Map(),
    revisions: {},
    runs: new Map(),
    started: 0,
  };
  for (const g of seeds()) {
    store.graphs.set(g.definition.id, g);
    store.revisions[graphKey(g.definition.id, g.revision)] = g.definition;
  }
  stores.set(workspace, store);
  if (stores.size > 40) {
    const [oldest] = stores.keys();
    for (const { run } of stores.get(oldest)?.runs.values() ?? []) run.stop();
    stores.delete(oldest);
  }
  return store;
}

class Refused extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}

function handle(c: Command): unknown {
  const store = open(c.workspace);
  switch (c.op) {
    case "open":
      return {
        graphs: [...store.graphs.values()],
        revisions: store.revisions,
        catalog,
        ports: Object.assign(
          {},
          ...Object.values(store.revisions).map(
            (d) => check(d, store.revisions).ports,
          ),
        ),
        grants,
        runs: [...store.runs.values()].map((r) => r.run.snapshot),
      } satisfies Workspace;
    case "check":
      return check(c.definition, store.revisions);
    case "save": {
      const id = c.definition.id;
      const saved = store.graphs.get(id);
      if (
        (saved?.revision ?? 0) !== c.baseRevision ||
        (saved?.layoutRevision ?? 0) !== c.baseLayoutRevision
      )
        throw new Refused("This graph was saved somewhere else. Reload first.");
      if (store.graphs.size >= 60 && !saved)
        throw new Refused("This workspace is full.");
      const program =
        !saved || digest(saved.definition) !== digest(c.definition);
      const next: SavedGraph = {
        definition: program ? c.definition : saved.definition,
        revision: c.baseRevision + (program ? 1 : 0),
        layout: c.layout,
        layoutRevision: c.baseLayoutRevision + 1,
      };
      store.graphs.set(id, next);
      if (program) store.revisions[graphKey(id, next.revision)] = c.definition;
      return next;
    }
    case "propose": {
      const result = propose(c.definition, c.goal, c.selected, store.revisions);
      if (typeof result === "string") throw new Refused(result, 422);
      return result;
    }
    case "start": {
      const repeat = [...store.runs.values()].find(
        (r) => r.request === c.requestId,
      );
      if (repeat) return repeat.run.snapshot;
      const definition = store.revisions[graphKey(c.graph, c.revision)];
      if (!definition) throw new Refused("Save this graph first.", 404);
      const [issue] = check(definition, store.revisions).issues;
      if (issue) throw new Refused(issue.message, 422);
      const unready = c.grants.find(
        (g) => !grants.some((x) => x.id === g && x.ready),
      );
      if (unready) throw new Refused(`${unready} is not connected.`, 422);
      const id = crypto.randomUUID();
      const run = new FixtureRun(definition, store.revisions, {
        id,
        number: ++store.started,
        graph: c.graph,
        revision: c.revision,
        event: { id: "event-" + c.requestId.slice(0, 8), name: c.event },
        grants: c.grants,
      });
      store.runs.set(id, { run, request: c.requestId });
      if (store.runs.size > 20) {
        const [oldest] = store.runs.keys();
        store.runs.get(oldest)?.run.stop();
        store.runs.delete(oldest);
      }
      return run.snapshot;
    }
    default: {
      const found = store.runs.get(c.run)?.run;
      if (!found) throw new Refused("That run is no longer here.", 404);
      if (c.op === "stop") found.stop();
      if (
        c.op === "decide" &&
        !found.decide(c.path, c.attempt, { choice: c.choice, note: c.note })
      )
        throw new Refused("That decision was already made.");
      return found.snapshot;
    }
  }
}

export async function POST(req: Request) {
  if (!guarded(req, 400_000))
    return Response.json({ error: "Request refused." }, { status: 403 });
  const parsed = command.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return Response.json(
      {
        error: `Not valid: ${parsed.error.issues[0].path.join(" ")} ${parsed.error.issues[0].message}`,
      },
      { status: 400 },
    );
  try {
    return Response.json(handle(parsed.data));
  } catch (error) {
    if (error instanceof Refused)
      return Response.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
