import {
  workflowModels,
  jevVersionHash,
  type CallLog,
} from "./agents/workflow-models";
import { ingest, interrupt, wakeIngest } from "./ingest/worker";
import { active } from "./ingest/store";
import { HostedIngest } from "./ingest/hosted-store";
import { readPage } from "./ingest/company";
import { lookupCompany, search } from "./source";
import { store } from "./worker";
import { SqliteWorkflowStorage, startWorkers, Workflow } from "./workflow";
import { PostgresWorkflowStorage } from "./workflow/postgres";
import { testDependencies, withTestContacts } from "./workflow-test-data";
import {
  createOperationCatalog,
  type OperationDependencies,
} from "./workflow-operations";
import { typeSchema } from "./workflow-operations/types";
import { toJson } from "./workflow-operations/define";
import { digest } from "./workflow-operations/values";
import { starterGraphs } from "./workflow-templates";
import { hosted } from "./hosted";
import { migratePostgres } from "./db/migrate";
import { postgresQueryable } from "./db/postgres";

// The app has one source worker. Queue the run there and wait for it to settle.
async function driveSources(run: number, signal: AbortSignal) {
  if (hosted()) {
    const hostedIngest = new HostedIngest();
    await hostedIngest.drive(run, signal);
    return;
  }
  for (;;) {
    const status = ingest()
      .runs()
      .find((r) => r.id === run)?.status;
    if (!status || !active.includes(status)) return;
    if (signal.aborted) {
      interrupt(run);
      signal.throwIfAborted();
    }
    wakeIngest();
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

export const testData = () => process.env.STUDIO_TEST_DATA === "1";

const logBuilderCall: CallLog = ({ version, model, maxCostMicros }) => {
  if (hosted()) {
    let id = 0;
    const pending = postgresQueryable
      .write(
        "insert into workflow_builder_calls(version,model,reserved,created) values(?,?,?,?)",
        version,
        model,
        maxCostMicros,
        new Date().toISOString(),
      )
      .then((row) => {
        id = row;
      });
    return ({ costMicros, receipt }) => {
      void pending.then(() =>
        postgresQueryable.write(
          "update workflow_builder_calls set cost=?,receipt=? where id=?",
          costMicros,
          receipt,
          id,
        ),
      );
    };
  }
  const { lastInsertRowid } = store()
    .db.prepare(
      "insert into workflow_builder_calls(version,model,reserved,created) values(?,?,?,?)",
    )
    .run(version, model, maxCostMicros, new Date().toISOString());
  return ({ costMicros, receipt }) =>
    store().write(
      "update workflow_builder_calls set cost=?,receipt=? where id=?",
      costMicros,
      receipt,
      lastInsertRowid,
    );
};

async function create() {
  if (hosted()) {
    if (!process.env.DATABASE_URL && !process.env.POSTGRES_URL)
      throw Error("Hosted Market Studio needs DATABASE_URL or POSTGRES_URL");
    await migratePostgres();
  }
  // Test data must never reach a live, billed model.
  const models: ReturnType<typeof workflowModels> = testData()
    ? {
        missing: ["Live models are off while test data is on"],
        ...(process.env.STUDIO_EVE_SIMULATION === "1" && {
          graphBuilderModel: (await import("./agents/graph-builder/simulation"))
            .simulatedPlanner,
        }),
      }
    : workflowModels({ logBuilderCall });
  const storage = hosted()
    ? new PostgresWorkflowStorage(postgresQueryable)
    : new SqliteWorkflowStorage(store());
  if (storage instanceof PostgresWorkflowStorage) await storage.loadData();
  const findData = (data: string, revision: number) =>
    storage.data(data, revision);
  const hostedIngest = hosted() ? new HostedIngest() : undefined;
  const dependencies: OperationDependencies = testData()
    ? { ...testDependencies(store(), ingest()), findData }
    : {
        findData,
        searchRegister: search,
        lookupCompany,
        readPage,
        ingest: (hostedIngest ?? ingest()) as OperationDependencies["ingest"],
        driveSources,
        decisionModels: models.decisionModels,
        plannerModel: models.plannerModel,
        researchModels: models.researchModels,
        agentModels: models.agentModels,
      };
  const catalog = createOperationCatalog(dependencies);
  const workflow = new Workflow({
    storage,
    catalog,
    checkInput(type, value) {
      const parsed = typeSchema(type, findData).safeParse(value);
      if (!parsed.success)
        throw Error(`Not valid ${type}: ` + parsed.error.issues[0].message);
    },
    // Pinned, so a run on test data can never continue on live connections.
    dependencies: {
      data: testData() ? "test" : "live",
      ...(dependencies.decisionModels && { jev: jevVersionHash }),
      ...Object.fromEntries(
        Array.from(dependencies.researchModels ?? [], ([key, { version }]) => [
          "research:" + key,
          digest(toJson(version)),
        ]),
      ),
    },
    // A source collection is one call and can take several minutes.
    effectTimeoutMs: hosted() ? 800_000 : 15 * 60_000,
  });
  const saved = new Set((await storage.graphs()).map((g) => g.graph));
  for (const graph of starterGraphs)
    if (!saved.has(graph.id))
      await workflow.save(
        testData() && !hosted() ? withTestContacts(graph) : graph,
        0,
      );
  return { models, catalog, dependencies, storage, workflow };
}

const state = globalThis as typeof globalThis & {
  workflowServer?: ReturnType<typeof create>;
  workflowWorkers?: () => Promise<void>;
};
export const workflowServer = () =>
  (state.workflowServer ??= create().catch((error) => {
    // All callers share one startup attempt. A later request can retry a
    // transient initialization failure without restarting the process.
    state.workflowServer = undefined;
    throw error;
  }));

export async function wakeWorkflows() {
  const { workflow } = await workflowServer();
  if (hosted()) return;
  state.workflowWorkers ??= startWorkers(workflow, {
    onError: () =>
      console.error("Workflow worker failed. Check workspace storage."),
  });
}

export async function dispatchRun(runId: string) {
  if (!hosted()) return;
  const { start } = await import("workflow/api");
  const { graphRunWorkflow } = await import("../workflows/graph-run");
  const { tenantId } = await import("./hosted");
  await start(graphRunWorkflow, [runId, tenantId()]);
}

export async function dispatchIngest(run: number) {
  if (!hosted()) return;
  const { start } = await import("workflow/api");
  const { ingestRunWorkflow } = await import("../workflows/ingest-run");
  const { tenantId } = await import("./hosted");
  await start(ingestRunWorkflow, [run, tenantId()]);
}

export async function resumeRun(runId: string) {
  if (!hosted()) return;
  const { resumeHook } = await import("workflow/api");
  const { hookToken } = await import("./hosted-run");
  try {
    await resumeHook(hookToken(runId), { resume: true });
  } catch {
    await dispatchRun(runId);
  }
}
