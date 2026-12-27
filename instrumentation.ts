export async function register() {
  if (
    process.env.NEXT_RUNTIME === "nodejs" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  ) {
    const { hosted } = await import("./lib/hosted");
    if (hosted()) {
      try {
        const { migratePostgres } = await import("./lib/db/migrate");
        await migratePostgres();
      } catch (error) {
        console.error(
          "Hosted Postgres migration failed. Run npm run migrate. Requests that need the database will fail until migrations apply.",
          error,
        );
      }
      return;
    }
    const { wake } = await import("./lib/worker");
    wake();
    const { wakeIngest, wakeWatch } = await import("./lib/ingest/worker");
    wakeIngest();
    wakeWatch();
    const { wakeWorkflows } = await import("./lib/workflow-server");
    await wakeWorkflows();
  }
}
