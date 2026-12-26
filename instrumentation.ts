export async function register() {
  if (
    process.env.NEXT_RUNTIME === "nodejs" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  ) {
    const { wake } = await import("./lib/worker");
    wake();
    const { wakeIngest } = await import("./lib/ingest/worker");
    wakeIngest();
  }
}
