export async function register() {
  if (
    process.env.NEXT_RUNTIME === "nodejs" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  ) {
    const { hostedPreview, previewDirectory } = await import("./lib/preview");
    if (hostedPreview()) {
      process.env.STUDIO_TEST_DATA = "1";
      process.env.STUDIO_DIRECTORY = previewDirectory();
      // Preview never inherits provider credentials or a crawl budget.
      for (const key of [
        "AI_GATEWAY_API_KEY",
        "STUDIO_AGENT_API_KEY",
        "STUDIO_AGENT_BASE_URL",
        "STUDIO_AGENT_MODEL",
        "COMPANIES_HOUSE_KEY",
        "CONTEXT_DEV_API_KEY",
        "STUDIO_CONTEXT_DEV_CALLS",
        "STUDIO_MCP_TOKEN",
        "STUDIO_LIVE_CONTEXT",
      ])
        delete process.env[key];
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
