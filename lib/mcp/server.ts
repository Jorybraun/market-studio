import {
  industryQuery,
  industryDescription,
  lookupIndustries,
} from "../agents/graph-builder/market-catalogue";
import {
  blankDefinition,
  previousPreview,
} from "../agents/graph-builder/proposal";
import {
  checkMcpDefinition,
  mcpGraphProblems,
  registerGraphEdits,
} from "./graph-edits";
import {
  inspectionContext,
  evaluateRunRoutes,
} from "../workflow/run-inspection";
import { activityPath } from "../workflow/run-activity";
import { isRetired } from "../workflow-templates/origin";
import { routeEvaluationInput } from "../workflow/run-evaluation";
import { compareRuns } from "../workflow/run-comparison";
import { recordedOutputs } from "../workflow/run-history";
import { skillCatalogue } from "../agents/eve-skills";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { evaluatePlanning, evaluatePlanningInput } from "./evaluate-planning";
import {
  evaluateResearch,
  evaluateResearchCases,
  evaluateResearchCasesInput,
  evaluateResearchInput,
  planResearchEval,
  planResearchEvalInput,
} from "./evaluate-research";
import type { Workspace } from "../../app/components/graph-studio/model";
import { readiness } from "../ingest/collect";
import { plan } from "../ingest/plan";
import {
  dataDefinition,
  dataType,
  grantsOf,
  graphDefinition,
  graphLayout,
  id,
  listeners,
  operationKey,
  type GraphNode,
  type GraphRef,
  type Hold,
} from "../workflow";
import { loadLibrary } from "../workflow/graph";
import { requiredGrants } from "../workflow/manifest";
import { authorable, modelProblems } from "../workflow/model-authority";
import {
  checkSupplied,
  grantLimits,
  handle,
  type Server,
} from "../workflow-api";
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
  const listed = (process.env.STUDIO_MCP_GRANTS ?? "").split(",");
  return Object.keys(grantLimits).filter((grant) => listed.includes(grant));
}

// Check only configured adapters and pins. Never invoke a tool, resolve a
// credential, or return settings, provider responses or budget values.
function missingFor({ catalog, dependencies: deps }: Server, node: GraphNode) {
  if (node.kind !== "operation") return [];
  const { operation, config } = node;
  const step = catalog.get(operationKey(operation, node.revision));
  // checkGraph reports historical operations and invalid configurations.
  if (!step || !authorable(step) || !step.config.safeParse(config).success)
    return [];
  const grants = grantsOf(step, config);
  const missing: string[] = [];
  if (grants.includes("companies-house.read")) {
    if (!process.env.COMPANIES_HOUSE_KEY)
      missing.push("Companies House credential");
    if (
      operation === "confirm-companies"
        ? !deps.lookupCompany
        : !deps.searchRegister
    )
      missing.push("Companies House connector");
  }
  if (
    ["agent", "tool", "confirm-companies"].includes(operation) &&
    grants.includes("source.read") &&
    !deps.readPage
  )
    missing.push("page reader");
  if (operation === "define-sources") {
    for (const source of plan.shape.sources.parse(config.sources))
      if (readiness(source)) missing.push(`${source.kind} source ${source.id}`);
  }
  if (operation === "collect-sources" && !deps.driveSources)
    missing.push("source worker");
  if (
    !deps.ingest &&
    ["collect-sources", "companies-from-sources"].includes(operation)
  )
    missing.push("evidence store");
  if (
    operation === "enrich-company" &&
    !deps.ingest &&
    !deps.enrichmentReaders?.size
  )
    missing.push("evidence store or enrichment reader");
  // Agent's own unready check is already part of checkGraph.
  return missing;
}

async function preflight(
  server: Server,
  ref: GraphRef,
  draft?: z.infer<typeof graphDefinition>,
) {
  const { storage, catalog } = server;
  const root = draft ?? (await storage.graph(ref));
  if (!root) throw Error("Unknown graph or revision");
  const library = [
    { definition: root, revision: ref.revision },
    ...(await loadLibrary(root, (child) => storage.graph(child))),
  ];
  const retired = !draft && (await isRetired(storage, ref, root));
  const required = requiredGrants(library, catalog);
  const allowed = allowedGrants();
  const checks = library.map(({ definition, revision }) => ({
    graph: definition.id,
    revision: draft && definition === root ? null : revision,
    issues: checkMcpDefinition(server, definition, library).map((issue) =>
      issue.replace(
        /^(Node "[^"]+": )the model .+ is not connected$/s,
        "$1agent model is not connected",
      ),
    ),
    missingDependencies: definition.nodes.flatMap((node) =>
      missingFor(server, node).map((missing) => ({
        node: node.id,
        missing,
      })),
    ),
  }));
  if (retired)
    checks[0].issues.push(
      "This retired graph is available for historical review only.",
    );
  return {
    mode: "live",
    verification: "configuration only",
    requiredGrants: required,
    allowedGrants: allowed,
    missingGrants: required.filter((grant) => !allowed.includes(grant)),
    checks,
  };
}

export function createMcpServer(server: Server, signal: AbortSignal) {
  const { storage } = server;
  const mcp = new McpServer(
    { name: "market-studio", version: "1.0.0" },
    {
      instructions:
        "Design, inspect and run versioned Studio workflows. Ask Eve for a proposal or edit individual agents, sources, tools and typed handoffs. Call read_guide first.",
    },
  );
  registerGraphEdits(mcp, server, (definition) =>
    preflight(server, { graph: definition.id, revision: 0 }, definition),
  );
  const open = async () =>
    (await handle(server, { op: "open" } as never, signal)) as Workspace;

  async function historyOnly(definition: z.infer<typeof graphDefinition>) {
    if (modelProblems(definition, server.catalog).length) return true;
    const children = await loadLibrary(definition, (ref) => storage.graph(ref));
    return children.some(
      (g) => modelProblems(g.definition, server.catalog).length > 0,
    );
  }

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
      description: `Studio graph rules, individual node edits and execution. Version ${guideVersion}.`,
      annotations: reads,
    },
    async () => text(guide),
  );
  mcp.registerTool(
    "lookup_industries",
    {
      description: industryDescription,
      inputSchema: industryQuery,
      annotations: reads,
    },
    async (args) => text(lookupIndustries(industryQuery.parse(args))),
  );
  mcp.registerTool(
    "list_research_skills",
    {
      description:
        "Inspect versioned company-specialist revision 2 procedures, required inspections, evidence, stop conditions, evaluation and pin digests. Skills cannot grant access.",
      annotations: reads,
    },
    async () => text(skillCatalogue),
  );
  mcp.registerTool(
    "list_operations",
    {
      description:
        "List operation revisions available for authoring. Model cards run through Vercel Eve and AI Gateway.",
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
      description:
        "Read one step's settings, default ports and permissions. Specify a revision or omit it for the newest authorable revision. Use inspect_agent_graph for historical cards.",
      inputSchema: { operation: id, revision: z.int().positive().optional() },
      annotations: reads,
    },
    async ({ operation, revision }) => {
      const entry = (await open()).catalog
        .filter(
          (c) =>
            c.id === operation &&
            (revision === undefined || c.revision === revision),
        )
        .sort((a, b) => b.revision - a.revision)[0];
      if (!entry)
        throw Error(
          "Operation unavailable for authoring. Check list_operations or inspect a saved card with inspect_agent_graph.",
        );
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
    {
      description:
        "List the latest saved workspace graphs. Read historical revisions by ID with get_graph.",
      annotations: reads,
    },
    async () => {
      const graphs = [];
      for (const ref of await storage.graphs()) {
        const definition = await storage.graph(ref);
        if (!definition || (await isRetired(storage, ref, definition)))
          continue;
        graphs.push(
          (await historyOnly(definition)) ? { ...ref, historyOnly: true } : ref,
        );
      }
      return text(graphs);
    },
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
      const layout = await storage.layout(ref);
      return text({
        revision: ref.revision,
        latestRevision: latest?.revision,
        ...((await historyOnly(definition)) && { historyOnly: true }),
        ...((await isRetired(storage, ref, definition, layout)) && {
          retired: true,
        }),
        definition,
        layout,
      });
    },
  );
  mcp.registerTool(
    "ask_eve",
    {
      description:
        "Give Eve a goal alone for a new editable agent graph. Eve chooses sources and proposes a checked preview. For an edit supply definition. For a runtime review, supply reviewRun with the unchanged latest saved definition. Include selected to limit the edit to that observed root card. To revise a preview, send previous with baseDigest and proposal instead. Requires model.call and can spend up to $1 on planning. No saves, research runs or grants.",
      inputSchema: z.strictObject({
        goal: z.string().trim().min(3).max(500),
        definition: graphDefinition.optional(),
        reviewRun: z.string().min(1).max(80).optional(),
        selected: id.optional(),
        previous: previousPreview.optional(),
      }),
    },
    async ({ goal, definition, selected, previous, reviewRun }, extra) => {
      if (!allowedGrants().includes("model.call"))
        throw Error("Eve planning requires the model.call grant");
      if (!definition && (selected || previous || reviewRun))
        throw Error(
          "Include the original graph definition for a revision or run review.",
        );
      const base = definition ?? blankDefinition();
      const result = await handle(
        server,
        {
          op: "propose",
          reviewRun,
          previous,
          goal,
          definition: base,
          selected,
          layout: {},
          workspace: randomUUID(),
        },
        AbortSignal.any([signal, extra.signal]),
      );
      return text(definition ? result : { ...result, base });
    },
  );
  mcp.registerTool(
    "evaluate_planning",
    {
      description:
        "Compare saved enrichment studies against independent labels for first proposals, shortlisted dimensions and stops. Pairs require the same pinned market and one changed evidence condition. No model calls, grants or promotions.",
      inputSchema: evaluatePlanningInput,
      annotations: reads,
    },
    async (args) => text(await evaluatePlanning(storage, args)),
  );
  mcp.registerTool(
    "plan_research_eval",
    {
      description:
        "Prepare unlabelled verifier review cards from original reader inputs and stored evidence in a completed research run. Omits model answers and reviewer notes. Does not create gold labels, score or promote agents.",
      inputSchema: planResearchEvalInput,
      annotations: reads,
    },
    async (args) => {
      const run = await storage.run(args.run);
      if (!run) throw Error("Unknown research run");
      return text(
        await planResearchEval(
          run,
          await storage.holds(run.id),
          await storage.outcomes(run.id),
          server.dependencies.ingest,
          args,
        ),
      );
    },
  );
  mcp.registerTool(
    "evaluate_research_cases",
    {
      description:
        "Check one independent human label per original review card. Use the exact run, kind, limit and worksheetId from plan_research_eval. Returns disagreements, abstentions and missing checks separately. No new model calls or promotions.",
      inputSchema: evaluateResearchCasesInput,
      annotations: reads,
    },
    async (args) => {
      const run = await storage.run(args.run);
      if (!run) throw Error("Unknown research run");
      return text(
        await evaluateResearchCases(
          run,
          await storage.holds(run.id),
          await storage.outcomes(run.id),
          server.dependencies.ingest,
          args,
        ),
      );
    },
  );
  mcp.registerTool(
    "evaluate_research",
    {
      description:
        "Compare recorded claim verdicts in one completed, reviewed packet to human labels by GB account ID. Returns coverage, disagreements and precision and recall. Does not predict business outcomes.",
      inputSchema: evaluateResearchInput,
      annotations: reads,
    },
    async (args) => {
      const run = await storage.run(args.run);
      if (!run) throw Error("Unknown research run");
      return text(evaluateResearch(run, await storage.holds(run.id), args));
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
      const issues = await mcpGraphProblems(server, definition);
      if (issues.length) throw Error(issues.join("\n"));
      return text(await server.workflow.save(definition, baseRevision, layout));
    },
  );
  mcp.registerTool(
    "preflight_graph",
    {
      description:
        "Check a saved revision and its pinned graphs for issues, missing MCP grants and missing connections. Reads configuration only. Never starts a run or tests providers.",
      inputSchema: { graph: id, revision: z.int().positive() },
      annotations: reads,
    },
    async (ref) => text(await preflight(server, ref)),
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
      if (await isRetired(storage, { graph, revision }, definition)) continue;
      const triggers = listeners(definition, server.catalog);
      if (!triggers.length || (await historyOnly(definition))) continue;
      for (const { event, type } of triggers)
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
    "inspect_run",
    {
      description:
        "Read structural status and recorded attempts per operation card. effects covers the entire run. Give node to prioritize a root card or activityPath to prioritize nested activity using item:* or pass:*. incoming counts direct source exits per recorded receiving step, even for skipped cards. An emitted exit does not prove input use. Check omittedIncoming and omittedCards. Active runs can change. Handoffs are sender reports. No delivery or accuracy verification, payloads or execution.",
      inputSchema: z.strictObject({
        run: z.string().min(1).max(80),
        node: id.optional(),
        activityPath: activityPath.optional(),
      }),
      annotations: reads,
    },
    async ({ run, node, activityPath }) => {
      const report = (
        await inspectionContext(storage, run, undefined, node, activityPath)
      )?.report;
      if (!report) throw Error("Unknown run or invalid pinned revision");
      return text(JSON.stringify(report));
    },
  );
  mcp.registerTool(
    "evaluate_run_routes",
    {
      description:
        "Check expected exit counts on completed runs of one pinned graph revision with identical runtime and grants. Group all exits per card path, using item:* or pass:* inside bodies. Missing and truncated traces are unscorable. An unanswered exit cannot verify deliberate abstention or quality. Read-only, no model or replay.",
      inputSchema: routeEvaluationInput,
      annotations: reads,
    },
    async (args) => text(await evaluateRunRoutes(storage, args)),
  );
  mcp.registerTool(
    "compare_runs",
    {
      description:
        "Compare observed paths, calls, decisions and handoffs of two distinct completed runs of one graph in one recorded data mode. Compare root cards, wiring and counts of changes to saved grants and limits, including unused grants. Never runs the graph. Does not score quality or compare record contents.",
      inputSchema: {
        before: z.string().min(1).max(80),
        after: z.string().min(1).max(80),
      },
      annotations: reads,
    },
    async ({ before, after }) =>
      text(await compareRuns(storage, before, after)),
  );
  mcp.registerTool(
    "get_run",
    {
      description:
        "Read a run's trace, outputs, pinned output origins and open reviews. An origin identifies the emitting operation, without verifying the content. A person answers reviews in the app.",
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
        ...(await recordedOutputs(storage, run)),
        waitingFor: (await storage.holds(runId))
          .filter((h) => !h.decision)
          .map(({ path, reason, choices }) => ({ path, reason, choices })),
        trace: await storage.trace(runId),
      });
    },
  );
  mcp.registerTool(
    "replay_run",
    {
      description:
        "Check a completed run against its pinned graph and journal offline. Changed paths and missing receipts use item numbers scoped to this response. Open Studio to review the underlying evidence.",
      inputSchema: { run: z.string().min(1).max(100) },
      annotations: reads,
    },
    async ({ run: id }) => {
      const saved = await storage.run(id);
      if (!saved || saved.status !== "complete")
        throw Error("Choose a completed run");
      const { status, changes, missing } = await server.workflow
        .replay(id)
        .catch(() => {
          throw Error("Replay failed. Inspect the recorded run in Studio.");
        });
      // A foreach key can be a URL or a passage. Preserve correlation within
      // this response only, including repeated keys under different parents.
      const aliases = new Map<string, number>();
      const route = (path: string[]) =>
        path.map((segment, index) => {
          if (!segment.startsWith("item:")) return segment;
          const key = JSON.stringify(path.slice(0, index + 1));
          if (!aliases.has(key)) aliases.set(key, aliases.size + 1);
          return "item:" + aliases.get(key);
        });
      return text({
        run: id,
        graph: saved.graph,
        revision: saved.revision,
        status,
        changes: changes.map(({ path, before, after }) => ({
          path: route(path),
          before,
          after,
        })),
        missing: missing.map(({ path, reason }) => ({
          path: route(path),
          reason:
            reason === "No decision was recorded for this review"
              ? "Missing review decision"
              : "Missing recorded result",
        })),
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
