// Runs one workflow until the test kills this process.
import { Store } from "../../lib/store";
import { Workflow } from "../../lib/workflow/runner";
import { SqliteWorkflowStorage } from "../../lib/workflow/sqlite";
import { companyCatalog } from "./companies";

const [file, log] = process.argv.slice(2);
const workflow = new Workflow({
  storage: new SqliteWorkflowStorage(new Store(file)),
  catalog: companyCatalog(log, 10),
  leaseMs: 1000,
});
while (await workflow.work());
