import type { GraphDefinition, TraceEvent } from "./contract";
import {
  decisionHistory,
  pinnedGraphs,
  recordedOutputs,
  type DecisionRow,
} from "./run-history";
import type { Queryable } from "../db/sql";
import type { Manifest } from "./manifest";
import type { Library } from "./graph";
import {
  checkRoutes,
  routeChoices,
  routeEvaluationInput,
} from "./run-evaluation";
import { digest } from "./json";
import type { Effect, RunStatus, WorkflowStorage } from "./storage";
type Observation = Pick<
  TraceEvent,
  "path" | "status" | "attempt" | "sequence" | "port"
>;

// Collapse repeated invocations only after taking the latest status per
// concrete path. In particular, never pass foreach keys to a planner.
export function summarizeTrace(events: readonly Observation[], focus?: string) {
  const latest = new Map<string, Observation>();
  for (const event of events) {
    const id = JSON.stringify(event.path);
    if ((latest.get(id)?.sequence ?? -1) < event.sequence)
      latest.set(id, event);
  }
  const groups = new Map<
    string,
    {
      path: string[];
      status: TraceEvent["status"];
      port: string | null;
      maxAttempt: number;
      invocations: number;
    }
  >();
  for (const event of latest.values()) {
    const path = event.path.map((part) =>
      part.startsWith("item:")
        ? "item:*"
        : part.startsWith("pass:")
          ? "pass:*"
          : /^[a-z][a-z0-9-]{0,63}$/.test(part)
            ? part
            : "*",
    );
    const port =
      event.port && /^[a-z][a-zA-Z0-9]{0,39}$/.test(event.port)
        ? event.port
        : null;
    const { status, attempt } = event;
    const key = JSON.stringify([path, status, port]);
    const group = groups.get(key) ?? {
      path,
      status,
      port,
      maxAttempt: 0,
      invocations: 0,
    };
    group.maxAttempt = Math.max(group.maxAttempt, attempt);
    group.invocations++;
    groups.set(key, group);
  }
  const rows = [...groups.values()];
  const priority = ({ status, port }: (typeof rows)[number]) =>
    ["blocked", "failed", "held"].includes(status)
      ? 0
      : port === "unanswered" || status === "skipped"
        ? 1
        : 2;
  // Keep the requested card visible even when many other paths failed.
  // Preserve context on both sides of the handoff within the usual limit.
  const rank = (row: (typeof rows)[number]) =>
    focus && row.path[0] === focus
      ? row.path.length === 1
        ? -4
        : priority(row) - 3
      : priority(row);
  rows.sort((a, b) => rank(a) - rank(b));
  // Keep space for the original graph and card contracts in this turn.
  let available = 26000;
  const routes = [];
  for (const row of rows) {
    available -= Buffer.byteLength(JSON.stringify(row)) + 1;
    if (available < 0 || routes.length === 100) break;
    routes.push(row);
  }
  return {
    routes,
    omittedGroups: rows.length - routes.length,
    invocations: latest.size,
  };
}

// SQL deliberately excludes the run payloads, tool inputs, outputs, journal
// values, receipts and error text, even when the run processed a large list.
export async function readRunStructure(
  db: Queryable,
  id: string,
  focus?: string,
) {
  const head = await db.one<{
    graph: string;
    revision: number;
    status: RunStatus;
    manifest: string;
    grants: string;
  }>(
    "select graph,revision,status,manifest,grants from workflow_runs where id=?",
    id,
  );
  if (!head) return;
  const trace = await db.many<Omit<Observation, "path"> & { path: string }>(
    "select sequence,path,status,attempt,port from workflow_trace where run=? order by sequence",
    id,
  );
  const effects = await db.many<{
    grant_id: string;
    state: Effect["state"];
    calls: number;
    unpriced: number;
    reported: number;
    reserved: number;
  }>(
    `select grant_id,state,count(*) calls,
      sum(case when cost is null then 1 else 0 end) unpriced,
      sum(coalesce(cost,0)) reported,
      sum(case when cost is null then reserved else 0 end) reserved
      from workflow_effects where run=? group by grant_id,state`,
    id,
  );
  const totals = {
    modelCalls: 0,
    sourceReads: 0,
    other: 0,
    started: 0,
    done: 0,
    unknown: 0,
    reportedCostMicros: 0,
    unpriced: 0,
    reservedMicros: 0,
  };
  for (const row of effects) {
    const count = Number(row.calls);
    if (row.grant_id === "model.call") totals.modelCalls += count;
    else if (["source.read", "companies-house.read"].includes(row.grant_id))
      totals.sourceReads += count;
    else totals.other += count;
    totals[row.state] += count;
    totals.unpriced += Number(row.unpriced);
    totals.reservedMicros += Number(row.reserved);
    totals.reportedCostMicros += Number(row.reported);
  }
  // Never select notes, payloads, receipts, or a sender's name.
  const decisions = await db.many<DecisionRow>(
    `select path,kind,choice,decided_at,
       case when decided_by='operator' then 'operator'
            when decided_by='timer' then 'timer'
            when substr(decided_by,1,6)='agent:' then 'agent'
            else 'other' end actor
     from workflow_holds where run=? order by decided_at desc, id`,
    id,
  );
  return {
    ...head,
    decisions,
    manifest: JSON.parse(head.manifest) as Manifest,
    trace: summarizeTrace(
      trace.map((t) => ({ ...t, path: JSON.parse(t.path) })),
      focus,
    ),
    effects: totals,
  };
}

// Kept out of the public inspection report and model context. Compare the
// run grants themselves, never the subset requested or used by its cards.
function recordedGrants(raw: string) {
  let grants: unknown;
  try {
    grants = JSON.parse(raw);
  } catch {
    return;
  }
  if (
    !Array.isArray(grants) ||
    grants.some(
      (g) =>
        !g ||
        Object.keys(g).length !== 2 ||
        typeof g.id !== "string" ||
        !g.id ||
        !Number.isSafeInteger(g.budgetMicros) ||
        g.budgetMicros < 0,
    ) ||
    new Set(grants.map((g) => g.id)).size !== grants.length
  )
    return;
  return new Map<string, number>(
    grants
      .map(({ id, budgetMicros }) => [id, budgetMicros] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

function evaluationIdentity(
  run: { graph: string; revision: number; manifest: Manifest },
  pins: { root: GraphDefinition; library: Library },
  grants: ReadonlyMap<string, number> | undefined,
) {
  if (!grants) return;
  for (const { definition, revision } of [
    { definition: pins.root, revision: run.revision },
    ...pins.library,
  ]) {
    for (const node of definition.nodes) {
      if (node.kind !== "operation") continue;
      const key = definition.id + "@" + revision + "/" + node.id;
      if (!/^[a-f0-9]{64}$/.test(run.manifest.operations[key] ?? "")) return;
    }
  }
  return digest([run.graph, run.revision, run.manifest, [...grants]]);
}

/** Only structural observations. A trace summary, exception or receipt can
 * contain source text, customer data or untrusted instructions. */
export async function inspectionContext(
  storage: WorkflowStorage,
  id: string,
  draft?: GraphDefinition,
  focus?: string,
) {
  const run = await storage.runStructure(id, focus);
  if (!run) return;
  const { graph, revision, manifest, status } = run;
  const pins = await pinnedGraphs(storage, run);
  if (!pins) return;
  if (focus && !pins.root.nodes.some((node) => node.id === focus))
    throw Error("Choose a card on the pinned root graph.");
  if (
    draft &&
    (digest(draft) !== digest(pins.root) ||
      !(await storage.graphs()).some(
        (g) => g.graph === graph && g.revision === revision,
      ))
  )
    return;
  const { decisions, handoffs, recent } = decisionHistory(pins, run.decisions);
  const data = manifest.dependencies.data;
  const mode = data === "test" || data === "live" ? data : "unknown";
  const grants = recordedGrants(run.grants);
  return {
    ...pins,
    grants,
    evaluationIdentity: evaluationIdentity(run, pins, grants),
    // Keep this internal. Only the comparison boolean can leave Studio.
    // Ignore renumbering the root revision when its operations are identical.
    runtimeFingerprint: digest({
      dependencies: manifest.dependencies,
      operations: Object.fromEntries(
        Object.entries(manifest.operations).map(([key, value]) => [
          key.startsWith(graph + "@" + revision + "/")
            ? key.slice(key.indexOf("/"))
            : key,
          value,
        ]),
      ),
    }),
    recent,
    report: {
      graph,
      revision,
      decisions,
      handoffs,
      mode,
      status,
      ...(focus && { focus }),
      ...run.trace,
      effects: run.effects,
    },
  };
}

export type RunInspection = NonNullable<
  Awaited<ReturnType<typeof inspectionContext>>
>["report"];

// Requested explicitly by the operator. Eve only receives the bounded report.
export async function runHistory(storage: WorkflowStorage, id: string) {
  const context = await inspectionContext(storage, id);
  if (!context) return;
  const { report, recent } = context;
  const { graph, revision, status, effects, decisions, handoffs, mode } =
    report;
  const run = status === "complete" ? await storage.run(id) : undefined;
  if (
    status === "complete" &&
    (!run ||
      run.graph !== graph ||
      run.revision !== revision ||
      run.status !== status)
  )
    return;
  const trail = run
    ? await recordedOutputs(storage, run, context)
    : { outputOrigins: [], unresolvedOutputs: [] };
  return {
    graph,
    revision,
    status,
    mode,
    effects,
    decisions,
    handoffs,
    recent,
    ...trail,
    routeChoices:
      status === "complete" && mode !== "unknown" && context.evaluationIdentity
        ? routeChoices(context)
        : undefined,
  };
}

export type RunHistory = NonNullable<Awaited<ReturnType<typeof runHistory>>>;

// Evaluation, unlike a visual diff, requires the same exact revision, operation
// pins, dependencies and recorded ceilings, even for grants that went unused.
export async function evaluateRunRoutes(
  storage: WorkflowStorage,
  input: unknown,
) {
  const parsed = routeEvaluationInput.safeParse(input);
  if (!parsed.success)
    throw Error(
      "Use completed run IDs, structural card paths and positive exit counts.",
    );
  const { cases } = parsed.data;
  if (new Set(cases.map((c) => c.run)).size !== cases.length)
    throw Error("Duplicate run in route checks.");
  const checks = cases.flatMap((c) => c.checks);
  if (
    checks.length > 100 ||
    checks.reduce((n, c) => n + c.expected.length, 0) > 200
  )
    throw Error("Use at most 100 card checks and 200 expected exits.");
  let baseline:
    | {
        graph: string;
        revision: number;
        mode: "test" | "live";
        identity: string;
      }
    | undefined;
  const results = [];
  const totals = {
    matched: 0,
    mismatched: 0,
    unscorable: 0,
    total: checks.length,
  };
  for (const entry of cases) {
    const context = await inspectionContext(storage, entry.run).catch(
      () => undefined,
    );
    if (
      !context ||
      context.report.status !== "complete" ||
      (context.report.mode !== "test" && context.report.mode !== "live") ||
      !context.evaluationIdentity
    )
      throw Error(
        "Choose complete runs with verified graph pins, grants and a known data mode.",
      );
    const { graph, revision, mode } = context.report;
    if (baseline && baseline.identity !== context.evaluationIdentity)
      throw Error(
        "Use one graph revision, data mode, runtime and identical recorded grants and budgets.",
      );
    baseline ??= {
      graph,
      revision,
      mode,
      identity: context.evaluationIdentity,
    };
    const rows = checkRoutes(context, entry.checks);
    for (const row of rows) totals[row.outcome]++;
    results.push({ run: entry.run, checks: rows });
  }
  if (!baseline) throw Error("Choose a run.");
  const { graph, revision, mode } = baseline;
  return {
    graph,
    revision,
    mode,
    totals,
    cases: results,
    evidence:
      mode === "test" ? "Synthetic conformance" : "Recorded route conformance",
    limitation:
      "Checks only the selected paths and grouped exit counts. Intent, field support and quality are unverified. No independent labels or promotion approval.",
  };
}

export type RouteEvaluation = Awaited<ReturnType<typeof evaluateRunRoutes>>;
