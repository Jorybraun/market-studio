import { isDeepStrictEqual } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Workspace } from "../../app/components/graph-studio/model";
import {
  dataDefinition,
  dataType,
  graphDefinition,
  graphLayout,
  id,
  listeners,
  type Hold,
} from "../workflow";
import {
  checkSupplied,
  grantLimits,
  handle,
  type Server,
} from "../workflow-api";
import { testData } from "../workflow-server";
import { guide, guideVersion } from "./guide";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const claimId = z
  .string()
  .min(8)
  .max(100)
  .describe("Your own unique ID for this claim. Reuse it only to retry.");
const agent = z.string().trim().min(1).max(80).describe("Your name");
const handedOff = z.object({
  draftId: hash,
  to: z.string(),
  subject: z.string(),
  body: z.string(),
});
const awaiting = z.strictObject({ draftId: hash });

const text = (value: unknown) => ({
  content: [
    {
      type: "text" as const,
      text: typeof value === "string" ? value : JSON.stringify(value, null, 2),
    },
  ],
});
const reads = { readOnlyHint: true };

// Live sources and models need the operator's standing permission.
function allowedGrants() {
  if (testData()) return Object.keys(grantLimits);
  const listed = (process.env.STUDIO_MCP_GRANTS ?? "").split(",");
  return Object.keys(grantLimits).filter((grant) => listed.includes(grant));
}

export function createMcpServer(server: Server, signal: AbortSignal) {
  const { storage } = server;
  const mcp = new McpServer(
    { name: "market-studio", version: "1.0.0" },
    {
      instructions:
        "Build and run go-to-market research graphs, and collect approved email drafts to send from your own account. Call read_guide first.",
    },
  );
  const open = async () =>
    (await handle(server, { op: "open" } as never, signal)) as Workspace;

  async function draftHolds() {
    const found: { hold: Hold; draft: z.infer<typeof handedOff> }[] = [];
    for (const run of await storage.runs())
      for (const hold of await storage.holds(run.id)) {
        const parsed = handedOff.safeParse(hold.payload);
        if (parsed.success) found.push({ hold, draft: parsed.data });
      }
    return found;
  }
  // The worker opens the next hold just after a decision.
  async function settled<T>(
    find: () => Promise<T | undefined>,
    missing: string,
  ) {
    for (let i = 0; ; i++) {
      const found = await find();
      if (found) return found;
      if (i === 20) throw Error(missing);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  mcp.registerResource(
    "builder-guide",
    "market-studio://guide",
    { title: "Builder guide", mimeType: "text/markdown" },
    async (uri) => ({ contents: [{ uri: uri.href, text: guide }] }),
  );
  mcp.registerTool(
    "read_guide",
    {
      description: `Go-to-market basics, graph rules and working order. Version ${guideVersion}.`,
      annotations: reads,
    },
    async () => text(guide),
  );
  mcp.registerTool(
    "list_operations",
    {
      description: "List every step a graph can use.",
      annotations: reads,
    },
    async () =>
      text(
        (await open()).catalog.map(({ id, revision, title, description }) => ({
          id,
          revision,
          title,
          description,
        })),
      ),
  );
  mcp.registerTool(
    "get_operation",
    {
      description: "Read one step's settings, default ports and permissions.",
      inputSchema: { operation: id },
      annotations: reads,
    },
    async ({ operation }) => {
      const entry = (await open()).catalog.find((c) => c.id === operation);
      if (!entry) throw Error("Unknown operation: " + operation);
      const { ports } = server.catalog.get(`${entry.id}@${entry.revision}`)!;
      return text({ ...entry, ports: ports(entry.defaultConfig) });
    },
  );
  mcp.registerTool(
    "list_data",
    {
      description:
        'List the data types people and agents have defined, with every revision. Use one as "data:<id>@<revision>".',
      annotations: reads,
    },
    async () => text(await storage.allData()),
  );
  mcp.registerTool(
    "save_data",
    {
      description:
        "Save a data type. Give the revision you started from, or 0 for a new one. Graphs keep the revision they name.",
      inputSchema: {
        definition: dataDefinition,
        baseRevision: z.int().nonnegative(),
      },
    },
    async ({ definition, baseRevision }) => {
      const revision = await storage.saveData(definition, baseRevision);
      return text({ revision, type: dataType(definition.id, revision) });
    },
  );
  mcp.registerTool(
    "list_graphs",
    { description: "List saved graphs.", annotations: reads },
    async () => text(await storage.graphs()),
  );
  mcp.registerTool(
    "get_graph",
    {
      description: "Read a saved graph and its layout. Defaults to the latest.",
      inputSchema: { graph: id, revision: z.int().positive().optional() },
      annotations: reads,
    },
    async ({ graph, revision }) => {
      const latest = (await storage.graphs()).find((g) => g.graph === graph);
      const ref = { graph, revision: revision ?? latest?.revision ?? 1 };
      const definition = await storage.graph(ref);
      if (!definition) throw Error("Unknown graph or revision");
      return text({
        revision: ref.revision,
        latestRevision: latest?.revision,
        definition,
        layout: await storage.layout(ref),
      });
    },
  );
  mcp.registerTool(
    "check_graph",
    {
      description: "Check a graph without saving it. Returns ports and issues.",
      inputSchema: { definition: graphDefinition },
      annotations: reads,
    },
    async ({ definition }) =>
      text(await handle(server, { op: "check", definition } as never, signal)),
  );
  mcp.registerTool(
    "save_graph",
    {
      description:
        "Save a new revision, which appears on the canvas. Give the revision you started from, or 0 for a new graph. Never runs it.",
      inputSchema: {
        definition: graphDefinition,
        baseRevision: z.int().nonnegative(),
        layout: graphLayout.default({}),
      },
    },
    async ({ definition, baseRevision, layout }) => {
      // A person can save unfinished work in the app. An agent must finish it.
      const issues = await server.workflow.check(definition);
      if (issues.length) throw Error(issues.join("\n"));
      return text(await server.workflow.save(definition, baseRevision, layout));
    },
  );
  mcp.registerTool(
    "start_run",
    {
      description:
        "Run a saved graph. Repeat the same requestId to retry safely. Live permissions must be allowed by the operator.",
      inputSchema: {
        graph: id,
        revision: z.int().positive(),
        requestId: z.uuid(),
        event: z.string().trim().min(1).max(80).default("Agent request"),
        inputs: z
          .record(z.string(), z.json())
          .default({})
          .describe("The graph's market or own-data inputs, by name."),
        grants: z.array(z.string()).max(20).default([]),
      },
    },
    async ({ graph, revision, requestId, event, inputs, grants }) => {
      const allowed = allowedGrants();
      const refused = grants.find((grant) => !allowed.includes(grant));
      if (refused)
        throw Error(
          "The operator has not allowed agents to use " +
            refused +
            ". Ask them to start this run in the app.",
        );
      await checkSupplied(server, { graph, revision }, inputs);
      const run = await server.workflow.start({
        graph,
        revision,
        event: { id: "mcp-" + requestId, type: event },
        inputs,
        grants: grants.map((grant) => ({
          id: grant,
          budgetMicros: grantLimits[grant].budgetMicros,
        })),
      });
      const { dispatchRun } = await import("../workflow-server");
      await dispatchRun(run.id);
      return text({ run: run.id, status: run.status });
    },
  );
  async function listening() {
    const found = [];
    for (const { graph, revision } of await storage.graphs()) {
      const definition = (await storage.graph({ graph, revision }))!;
      for (const { event, type } of listeners(definition, server.catalog))
        found.push({ event, data: type, graph, revision });
    }
    return found;
  }
  mcp.registerTool(
    "list_events",
    {
      description:
        "List the events that start a graph, and the data each needs.",
      annotations: reads,
    },
    async () => text(await listening()),
  );
  mcp.registerTool(
    "send_event",
    {
      description:
        "Report that something happened. Starts the latest version of every graph that listens for it. Use the event's own ID, so sending it again never starts a second run.",
      inputSchema: {
        event: z.string().trim().min(1).max(80),
        eventId: z.string().trim().min(1).max(100),
        data: z.json(),
      },
    },
    async ({ event, eventId, data }) => {
      const graphs = (await listening()).filter((l) => l.event === event);
      if (!graphs.length) throw Error("No graph listens for " + event);
      const allowed = allowedGrants();
      const results = [];
      for (const { graph, revision } of graphs)
        try {
          // An edited graph does not run again for an event it already handled.
          const earlier = (await storage.runs()).find(
            (r) => r.graph === graph && r.event.id === "event-" + eventId,
          );
          if (earlier) {
            if (
              earlier.event.type !== event ||
              !isDeepStrictEqual(earlier.event.payload, data)
            )
              throw Error(
                "This event id was already used for a different event",
              );
            results.push({
              graph,
              revision: earlier.revision,
              run: earlier.id,
              status: earlier.status,
            });
            continue;
          }
          const needed = await server.workflow.grantsFor({ graph, revision });
          const refused = needed.find((grant) => !allowed.includes(grant));
          if (refused)
            throw Error(
              "The operator has not allowed agents to use " + refused,
            );
          const run = await server.workflow.start({
            graph,
            revision,
            event: { id: "event-" + eventId, type: event, payload: data },
            inputs: {},
            grants: needed.map((grant) => ({
              id: grant,
              budgetMicros: grantLimits[grant].budgetMicros,
            })),
          });
          const { dispatchRun } = await import("../workflow-server");
          await dispatchRun(run.id);
          results.push({ graph, revision, run: run.id, status: run.status });
        } catch (error) {
          results.push({
            graph,
            revision,
            problem: error instanceof Error ? error.message : "Not started",
          });
        }
      return text(results);
    },
  );
  mcp.registerTool(
    "list_runs",
    { description: "List runs and their status.", annotations: reads },
    async () =>
      text(
        (await storage.runs()).map(
          ({ id, graph, revision, status, createdAt }) => ({
            run: id,
            graph,
            revision,
            status,
            createdAt,
          }),
        ),
      ),
  );
  mcp.registerTool(
    "get_run",
    {
      description:
        "Read a run's trace, outputs and open reviews. A person answers reviews in the app.",
      inputSchema: { run: z.string().max(100) },
      annotations: reads,
    },
    async ({ run: runId }) => {
      const run = await storage.run(runId);
      if (!run) throw Error("Unknown run");
      const { graph, revision, status, outputs, error } = run;
      return text({
        graph,
        revision,
        status,
        error,
        outputs,
        waitingFor: (await storage.holds(runId))
          .filter((h) => !h.decision)
          .map(({ path, reason, choices }) => ({ path, reason, choices })),
        trace: await storage.trace(runId),
      });
    },
  );
  mcp.registerTool(
    "stop_run",
    {
      description: "Stop a run for good.",
      inputSchema: { run: z.string().max(100) },
      annotations: { destructiveHint: true },
    },
    async ({ run }) => {
      await storage.cancel(run);
      return text("Stopped");
    },
  );

  const ready = async () => {
    const closed = new Set(
      (await storage.runs())
        .filter((r) => ["cancelled", "failed", "complete"].includes(r.status))
        .map((r) => r.id),
    );
    return (await draftHolds()).filter(
      ({ hold }) => hold.choices.includes("claimed") && !closed.has(hold.run),
    );
  };
  mcp.registerTool(
    "list_drafts",
    {
      description: "List approved drafts nobody has claimed.",
      annotations: reads,
    },
    async () =>
      text(
        (await ready())
          .filter(({ hold }) => !hold.decision)
          .map(({ hold, draft: { draftId, to, subject } }) => ({
            draftId,
            to,
            subject,
            run: hold.run,
          })),
      ),
  );
  mcp.registerTool(
    "claim_draft",
    {
      description:
        "Take one approved draft to send from your own account. Only one claim succeeds.",
      inputSchema: { draftId: hash, claimId, agent },
    },
    async ({ draftId, claimId, agent }) => {
      const found = (await ready()).find((d) => d.draft.draftId === draftId);
      if (!found) throw Error("Unknown draft, or its run has ended");
      const { decision } = found.hold;
      if (decision && decision.note !== claimId)
        throw Error("Another agent already claimed this draft");
      await storage.decide(found.hold.id, {
        choice: "claimed",
        note: claimId,
        by: "agent:" + agent,
      });
      const { resumeRun } = await import("../workflow-server");
      await resumeRun(found.hold.run);
      return text(found.draft);
    },
  );
  mcp.registerTool(
    "record_send",
    {
      description:
        "Report whether your claimed draft was sent. Use failed only when it certainly was not.",
      inputSchema: {
        draftId: hash,
        claimId,
        agent,
        outcome: z.enum(["sent", "failed"]),
        receipt: z
          .string()
          .trim()
          .min(1)
          .max(500)
          .describe("The provider's message ID, or the reason it failed"),
      },
    },
    async ({ draftId, claimId, agent, outcome, receipt }) => {
      const mine = async () =>
        (await draftHolds()).filter((d) => d.draft.draftId === draftId);
      const claim = (await mine()).find((d) =>
        d.hold.choices.includes("claimed"),
      );
      if (claim?.hold.decision?.note !== claimId)
        throw Error("You have not claimed this draft");
      const { hold } = await settled(
        async () => (await mine()).find((d) => d.hold.choices.includes("sent")),
        "The claim is still being saved. Try again.",
      );
      await storage.decide(hold.id, {
        choice: outcome,
        note: receipt,
        by: "agent:" + agent,
      });
      const { resumeRun } = await import("../workflow-server");
      await resumeRun(hold.run);
      return text("Recorded");
    },
  );
  mcp.registerTool(
    "record_reply",
    {
      description: "Record a reply to a sent draft. This stops its follow-ups.",
      inputSchema: {
        draftId: hash,
        claimId,
        agent,
        reply: z.string().trim().min(1).max(5000),
      },
    },
    async ({ draftId, claimId, agent, reply }) => {
      const claim = (await draftHolds()).find(
        (d) =>
          d.draft.draftId === draftId && d.hold.choices.includes("claimed"),
      );
      if (claim?.hold.decision?.note !== claimId)
        throw Error("You have not claimed this draft");
      const hold = await settled(async () => {
        for (const run of await storage.runs())
          for (const hold of await storage.holds(run.id))
            if (awaiting.safeParse(hold.payload).data?.draftId === draftId)
              return hold;
      }, "This draft is not waiting for a reply");
      await storage.decide(hold.id, {
        choice: "replied",
        note: reply,
        by: "agent:" + agent,
      });
      const { resumeRun } = await import("../workflow-server");
      await resumeRun(hold.run);
      return text("Recorded");
    },
  );
  return mcp;
}
