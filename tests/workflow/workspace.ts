import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { Store } from "../../lib/store";
import type {
  GraphDefinition,
  Json,
  OperationCatalog,
} from "../../lib/workflow/contract";
import { Workflow, type WorkflowOptions } from "../../lib/workflow/runner";
import { SqliteWorkflowStorage } from "../../lib/workflow/sqlite";
import type { Grant } from "../../lib/workflow/storage";

export function workspace() {
  const directory = mkdtempSync(join(tmpdir(), "workflow-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, "workspace.sqlite3");
}

/** Opens the database as a new process would. */
export function connect(
  file: string,
  catalog: OperationCatalog,
  options: Partial<WorkflowOptions> & { now?: () => number } = {},
) {
  const store = new Store(file);
  onTestFinished(() => {
    if (store.db.isOpen) store.db.close();
  });
  const storage = new SqliteWorkflowStorage(store, options.now);
  const workflow = new Workflow({ storage, catalog, ...options });
  const drain = async () => {
    while (await workflow.work());
  };
  return { store, storage, workflow, drain };
}
type Session = ReturnType<typeof connect>;

/** Saves definitions in order; the last one is the graph under test. */
export async function save(
  { workflow }: Session,
  ...definitions: GraphDefinition[]
) {
  let ref = { graph: "", revision: 0 };
  for (const definition of definitions)
    ref = await workflow.save(definition, 0);
  return ref;
}

export async function start(
  session: Session,
  ref: { graph: string; revision: number },
  inputs: Record<string, Json>,
  grants: Grant[] = [],
) {
  const run = await session.workflow.start({
    ...ref,
    inputs,
    grants,
    event: { id: "event-1", type: "test.requested" },
    asOf: "2026-01-02T03:04:05.000Z",
    seed: "seed",
  });
  await session.drain();
  return run.id;
}

export async function summary({ storage }: Session, id: string) {
  const run = (await storage.run(id))!;
  return { status: run.status, outputs: run.outputs, error: run.error };
}

export async function statuses({ storage }: Session, id: string) {
  const result: Record<string, string> = {};
  for (const { path, status } of await storage.trace(id))
    result[path.join("/")] = status;
  return result;
}
