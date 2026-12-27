import { tenantId } from "./hosted";
import { workflowServer } from "./workflow-server";

export async function hostedAdvance(runId: string, tenant: string) {
  if (tenant !== tenantId()) throw Error("Unknown tenant");
  const { workflow, storage } = await workflowServer();
  const run = await storage.run(runId);
  if (!run) throw Error("Unknown run");
  if (
    ["complete", "failed", "cancelled", "held", "blocked"].includes(run.status)
  )
    return run.status;
  await workflow.work();
  return (await storage.run(runId))?.status ?? "failed";
}

export async function hostedRunStatus(runId: string, tenant: string) {
  if (tenant !== tenantId()) throw Error("Unknown tenant");
  const { storage } = await workflowServer();
  return (await storage.run(runId))?.status ?? "failed";
}

export function hookToken(runId: string, tenant = tenantId()) {
  return "studio-run-" + tenant + "-" + runId;
}
