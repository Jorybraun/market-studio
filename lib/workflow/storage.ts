import type { BaseCheckpointSaver } from "@langchain/langgraph-checkpoint";
import type {
  EffectResult,
  GraphDefinition,
  GraphLayout,
  Json,
  NodeStatus,
  TraceEvent,
} from "./contract";
import type { GraphRef } from "./graph";
import type { Manifest } from "./manifest";

export type RunStatus =
  | "queued"
  | "running"
  | "held"
  | "blocked"
  | "failed"
  | "complete"
  | "cancelled";

export type Grant = { id: string; budgetMicros: number };

/** Runs start from events. `causedBy` keeps a follow-up run in the same trace. */
export type StartEvent = {
  id: string;
  type: string;
  causedBy?: string;
  payload?: Json;
};

export type Run = GraphRef & {
  id: string;
  traceId: string;
  event: StartEvent;
  inputs: Record<string, Json>;
  asOf: string;
  seed: string;
  grants: Grant[];
  manifest: Manifest;
  status: RunStatus;
  outputs: Record<string, Json> | null;
  error: string | null;
  createdAt: string;
};

export type NewRun = Pick<
  Run,
  | "id"
  | "graph"
  | "revision"
  | "event"
  | "inputs"
  | "asOf"
  | "seed"
  | "grants"
  | "manifest"
>;

export type Job = {
  cause: "start" | "decision" | "retry";
};

/** A worker's claim. Every write made under a superseded lease is refused. */
export type Lease = { job: number; run: string; token: number };

export class LeaseLost extends Error {
  override name = "LeaseLost";
}
export class BudgetExceeded extends Error {
  override name = "BudgetExceeded";
}

export type Outcome = { path: string[]; port: string; value: Json };

export type Effect = {
  path: string[];
  key: string;
  attempt: number;
  grant: string;
  inputHash: string;
  maxCostMicros: number;
  state: "started" | "done" | "unknown";
  value: Json | null;
  // The provider's reported cost. The reservation counts while this is null.
  costMicros: number | null;
  receipt: Json | null;
};

export type NewEffect = Omit<
  Effect,
  "state" | "value" | "costMicros" | "receipt"
>;

export type Decision = {
  choice: string;
  note: string;
  value?: Json;
  by: string;
};

export type Hold = {
  id: string;
  run: string;
  path: string[];
  // "wait" is a decision requested by an operation. "effect" is an external
  // call whose outcome is unknown.
  kind: "wait" | "effect";
  subject: string;
  reason: string;
  choices: string[];
  payload: Json;
  decision: (Decision & { at: string }) | null;
};

export type NewHold = Omit<Hold, "decision"> & {
  timer?: { afterMs: number; choice: string };
};

export type Note = {
  path: readonly string[];
  status: NodeStatus;
  port?: string;
  summary: string;
  // Re-entering a parent after a pause must not repeat its trace.
  once?: boolean;
};

/**
 * Durable state for graphs and runs. SQLite implements it locally; a production
 * store must keep the same transactions, lease checks and append-only history.
 */
export interface WorkflowStorage {
  saveGraph(
    definition: GraphDefinition,
    expectedRevision: number,
  ): Promise<GraphRef>;
  graph(ref: GraphRef): Promise<GraphDefinition | undefined>;
  revisions(
    graph: string,
  ): Promise<{ revision: number; digest: string; createdAt: string }[]>;
  graphs(): Promise<(GraphRef & { name: string })[]>;
  saveLayout(ref: GraphRef, layout: GraphLayout): Promise<void>;
  layout(ref: GraphRef): Promise<GraphLayout>;

  createRun(run: NewRun): Promise<Run>;
  run(id: string): Promise<Run | undefined>;
  runs(traceId?: string): Promise<Run[]>;
  enqueue(run: string, job: Job): Promise<void>;
  cancel(run: string): Promise<void>;
  decide(hold: string, decision: Decision): Promise<void>;

  claim(leaseMs: number): Promise<{ lease: Lease; job: Job } | undefined>;
  heartbeat(lease: Lease, leaseMs: number): Promise<boolean>;
  finish(
    lease: Lease,
    status: Extract<RunStatus, "held" | "blocked" | "failed" | "complete">,
    result: { outputs?: Record<string, Json>; error?: string },
  ): Promise<void>;
  checkpoints(lease: Lease): BaseCheckpointSaver;

  note(lease: Lease, note: Note): Promise<void>;
  complete(lease: Lease, outcome: Outcome, summary: string): Promise<void>;
  // Reserve against the run grant and the exact card invocation in one transaction.
  startEffect(
    lease: Lease,
    effect: NewEffect,
    cardLimitMicros?: number,
  ): Promise<void>;
  finishEffect(
    lease: Lease,
    effect: Pick<Effect, "path" | "key" | "attempt">,
    result: EffectResult<Json> | "unknown",
  ): Promise<void>;
  hold(lease: Lease, hold: NewHold): Promise<void>;

  effects(run: string): Promise<Effect[]>;
  effect(
    run: string,
    path: readonly string[],
    key: string,
  ): Promise<Effect | undefined>;
  holds(run: string, path?: readonly string[]): Promise<Hold[]>;
  outcomes(run: string): Promise<Outcome[]>;
  outcome(run: string, path: readonly string[]): Promise<Outcome | undefined>;
  trace(run: string, after?: number): Promise<TraceEvent[]>;
}
