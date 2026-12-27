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

export async function hostedNextDeadline(runId: string, tenant: string) {
  if (tenant !== tenantId()) throw Error("Unknown tenant");
  const { postgresQueryable } = await import("./db/postgres");
  const row = await postgresQueryable.one<{ due: number | null }>(
    "select min(t.due) due from workflow_timers t join workflow_holds h on h.id=t.hold where h.run=? and h.choice is null",
    runId,
  );
  return row?.due ? Number(row.due) : null;
}

export async function hostedDriveIngest(run: number, tenant: string) {
  if (tenant !== tenantId()) throw Error("Unknown tenant");
  const { HostedIngest } = await import("./ingest/hosted-store");
  const ingest = new HostedIngest();
  await ingest.drive(run, new AbortController().signal);
  return (await ingest.run(run)).status;
}
