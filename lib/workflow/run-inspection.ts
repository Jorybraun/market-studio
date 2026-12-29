import type { GraphDefinition, TraceEvent } from "./contract";
import {
  decisionHistory,
  pinnedGraphs,
  recordedOutputs,
  type DecisionRow,
} from "./run-history";
import type { Queryable } from "../db/sql";
import type { Manifest } from "./manifest";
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
  }>("select graph,revision,status,manifest from workflow_runs where id=?", id);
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
  return {
    ...pins,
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
  };
}

export type RunHistory = NonNullable<Awaited<ReturnType<typeof runHistory>>>;
