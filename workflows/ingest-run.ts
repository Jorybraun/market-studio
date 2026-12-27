async function driveIngest(run: number, tenant: string) {
  "use step";
  const { hostedDriveIngest } = await import("../lib/hosted-run");
  return hostedDriveIngest(run, tenant);
}

/** Durable source collection for one hosted ingest run. */
export async function ingestRunWorkflow(run: number, tenant: string) {
  "use workflow";
  return driveIngest(run, tenant);
}
