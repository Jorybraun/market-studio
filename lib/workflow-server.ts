import {
  workflowModels,
  jevVersionHash,
  type CallLog,
} from "./agents/workflow-models";
import { ingest, interrupt, wakeIngest } from "./ingest/worker";
import { active } from "./ingest/store";
import { readPage } from "./ingest/company";
import { lookupCompany, search } from "./source";
import { store } from "./worker";
import { SqliteWorkflowStorage, startWorkers, Workflow } from "./workflow";
import { testDependencies, withTestContacts } from "./workflow-test-data";
import {
  createOperationCatalog,
  type OperationDependencies,
} from "./workflow-operations";
import { typeSchema } from "./workflow-operations/types";
import { toJson } from "./workflow-operations/define";
import { digest } from "./workflow-operations/values";
import { starterGraphs } from "./workflow-templates";

// The app has one source worker. Queue the run there and wait for it to settle.
async function driveSources(run: number, signal: AbortSignal) {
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
  // Test data must never reach a live, billed model.
  const models: ReturnType<typeof workflowModels> = testData()
    ? { missing: ["Live models are off while test data is on"] }
    : workflowModels({ logBuilderCall });
  const storage = new SqliteWorkflowStorage(store());
  const findData = (data: string, revision: number) =>
    storage.data(data, revision);
  const dependencies: OperationDependencies = testData()
    ? { ...testDependencies(store(), ingest()), findData }
    : {
        findData,
        searchRegister: search,
        lookupCompany,
        readPage,
        ingest: ingest(),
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
        Array.from(dependencies.agentModels ?? [], ([model, { version }]) => [
          "agent:" + model,
          digest(toJson(version)),
        ]),
      ),
      ...Object.fromEntries(
        Array.from(dependencies.researchModels ?? [], ([key, { version }]) => [
          "research:" + key,
          digest(toJson(version)),
        ]),
      ),
    },
    // A source collection is one call and can take several minutes.
    effectTimeoutMs: 15 * 60_000,
  });
  const saved = new Set((await storage.graphs()).map((g) => g.graph));
  for (const graph of starterGraphs)
    if (!saved.has(graph.id))
      await workflow.save(testData() ? withTestContacts(graph) : graph, 0);
  return { models, catalog, dependencies, storage, workflow };
}

const state = globalThis as typeof globalThis & {
  workflowServer?: ReturnType<typeof create>;
  workflowWorkers?: () => Promise<void>;
};
export const workflowServer = () => (state.workflowServer ??= create());

export async function wakeWorkflows() {
  const { workflow } = await workflowServer();
  state.workflowWorkers ??= startWorkers(workflow, {
    onError: () =>
      console.error("Workflow worker failed. Check workspace storage."),
  });
}
