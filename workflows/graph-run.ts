import { createHook, sleep } from "workflow";

async function advanceRun(runId: string, tenant: string) {
  "use step";
  const { hostedAdvance } = await import("../lib/hosted-run");
  return hostedAdvance(runId, tenant);
}

async function runStatus(runId: string, tenant: string) {
  "use step";
  const { hostedRunStatus } = await import("../lib/hosted-run");
  return hostedRunStatus(runId, tenant);
}

async function nextDeadline(runId: string, tenant: string) {
  "use step";
  const { hostedNextDeadline } = await import("../lib/hosted-run");
  return hostedNextDeadline(runId, tenant);
}

/** One Market Studio graph run. Steps survive Function timeouts; holds wait on a hook. */
export async function graphRunWorkflow(runId: string, tenant: string) {
  "use workflow";
  for (;;) {
    const status = await advanceRun(runId, tenant);
    if (["complete", "failed", "cancelled"].includes(status)) return status;
    if (status === "held" || status === "blocked") {
      using hook = createHook<{ resume: true }>({
        token: "studio-run-" + tenant + "-" + runId,
      });
      const due = await nextDeadline(runId, tenant);
      if (due) await Promise.race([hook, sleep(new Date(due))]);
      else await hook;
      continue;
    }
    const latest = await runStatus(runId, tenant);
    if (["complete", "failed", "cancelled"].includes(latest)) return latest;
  }
}
