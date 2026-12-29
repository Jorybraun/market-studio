import { readRunStructure } from "./run-inspection";
import {
  graphDefinition,
  graphLayout,
  type EffectResult,
  type GraphDefinition,
  type GraphLayout,
  type Json,
  type NodeStatus,
} from "./contract";
import { dataDefinition, type DataDefinition, type SavedData } from "./data";
import type { GraphRef } from "./graph";
import { digest } from "./json";
import type { Queryable } from "../db/sql";
import {
  graphDrafts,
  consumeDraft,
  staleDraft,
  type DraftSave,
} from "./graph-drafts";
import {
  BudgetExceeded,
  LeaseLost,
  type Decision,
  type Effect,
  type Hold,
  type Job,
  type Lease,
  type NewEffect,
  type NewHold,
  type NewRun,
  type Note,
  type Outcome,
  type Run,
  type RunStatus,
  type WorkflowStorage,
} from "./storage";

const json = JSON.stringify;
const maxClaims = 5;
const maxEventDepth = 20;

type RunRow = {
  id: string;
  event: string;
  type: string;
  caused_by: string | null;
  trace: string;
  graph: string;
  revision: number;
  inputs: string;
  as_of: string;
  seed: string;
  grants: string;
  manifest: string;
  status: RunStatus;
  outputs: string | null;
  error: string | null;
  created: string;
  payload: string | null;
};
type EffectRow = {
  path: string;
  key: string;
  attempt: number;
  grant_id: string;
  input_hash: string;
  reserved: number;
  state: Effect["state"];
  value: string | null;
  cost: number | null;
  receipt: string | null;
};
type HoldRow = {
  id: string;
  run: string;
  path: string;
  kind: Hold["kind"];
  subject: string;
  reason: string;
  choices: string;
  payload: string;
  choice: string | null;
  note: string;
  value: string | null;
  decided_by: string;
  decided_at: string;
};
const selectRun =
  "select r.*,e.type,e.caused_by,e.trace,e.payload from workflow_runs r join workflow_events e on e.id=r.event";

const toRun = (row: RunRow): Run => ({
  id: row.id,
  graph: row.graph,
  revision: row.revision,
  traceId: row.trace,
  event: {
    id: row.event,
    type: row.type,
    ...(row.caused_by && { causedBy: row.caused_by }),
    ...(row.payload !== null && { payload: JSON.parse(row.payload) }),
  },
  inputs: JSON.parse(row.inputs),
  asOf: row.as_of,
  seed: row.seed,
  grants: JSON.parse(row.grants),
  manifest: JSON.parse(row.manifest),
  status: row.status,
  outputs: row.outputs === null ? null : JSON.parse(row.outputs),
  error: row.error,
  createdAt: row.created,
});
const toEffect = (row: EffectRow): Effect => ({
  path: JSON.parse(row.path),
  key: row.key,
  attempt: row.attempt,
  grant: row.grant_id,
  inputHash: row.input_hash,
  maxCostMicros: row.reserved,
  state: row.state,
  value: row.value === null ? null : JSON.parse(row.value),
  costMicros: row.cost,
  receipt: row.receipt === null ? null : JSON.parse(row.receipt),
});
const toHold = (row: HoldRow): Hold => ({
  id: row.id,
  run: row.run,
  path: JSON.parse(row.path),
  kind: row.kind,
  subject: row.subject,
  reason: row.reason,
  choices: JSON.parse(row.choices),
  payload: JSON.parse(row.payload),
  decision:
    row.choice === null
      ? null
      : {
          choice: row.choice,
          note: row.note,
          ...(row.value !== null && { value: JSON.parse(row.value) }),
          by: row.decided_by,
          at: row.decided_at,
        },
});

export class PostgresWorkflowStorage implements WorkflowStorage {
  readonly drafts;
  private dataCache: SavedData[] | undefined;

  constructor(
    private readonly db: Queryable,
    private readonly now: () => number = Date.now,
  ) {
    this.drafts = graphDrafts(db, now);
  }

  private at() {
    return new Date(this.now()).toISOString();
  }

  private async assertLease({ job, run, token }: Lease) {
    // Cancellation locks the run before retiring jobs. Take the same order
    // here so a finishing worker cannot deadlock with that cancellation.
    await this.db.one(
      "select id from workflow_runs where id=? for update",
      run,
    );
    if (
      !(await this.db.one(
        "select 1 from workflow_jobs where id=? and run=? and token=? and status='leased' for update",
        job,
        run,
        token,
      ))
    )
      throw new LeaseLost("Another worker owns this run");
  }

  private leased<T>(lease: Lease, fn: () => Promise<T>) {
    return this.db.tx(async () => {
      await this.assertLease(lease);
      return fn();
    });
  }

  async saveGraph(
    definition: GraphDefinition,
    expected: number,
    edit?: DraftSave,
  ) {
    const parsed = graphDefinition.parse(definition);
    const hash = digest(parsed);
    return this.db.tx(async () => {
      if (
        edit &&
        !(await this.db.run(
          consumeDraft,
          edit.draft,
          edit.version,
          expected,
          this.at(),
        ))
      )
        throw Error(staleDraft);
      const last = await this.db.one<{ revision: number; digest: string }>(
        "select revision,digest from workflow_graphs where graph=? order by revision desc limit 1",
        parsed.id,
      );
      const current = last?.revision ?? 0;
      if (expected !== current)
        throw Error("A newer graph revision exists. Reopen it before saving.");
      if (last?.digest === hash) return { graph: parsed.id, revision: current };
      await this.db.write(
        "insert into workflow_graphs(graph,revision,digest,definition,created) values(?,?,?,?,?)",
        parsed.id,
        current + 1,
        hash,
        json(parsed),
        this.at(),
      );
      const ref = { graph: parsed.id, revision: current + 1 };
      if (edit) await this.saveLayout(ref, edit.layout);
      return ref;
    });
  }

  async graph({ graph, revision }: GraphRef) {
    const row = await this.db.one<{ definition: string }>(
      "select definition from workflow_graphs where graph=? and revision=?",
      graph,
      revision,
    );
    return row && graphDefinition.parse(JSON.parse(row.definition));
  }

  async revisions(graph: string) {
    return this.db.many<{
      revision: number;
      digest: string;
      createdAt: string;
    }>(
      'select revision,digest,created as "createdAt" from workflow_graphs where graph=? order by revision desc',
      graph,
    );
  }

  async graphs() {
    return this.db.many<GraphRef & { name: string }>(
      "select graph,revision,definition::jsonb ->> 'name' as name from workflow_graphs g where revision=(select max(revision) from workflow_graphs where graph=g.graph) order by graph",
    );
  }

  async saveData(definition: DataDefinition, expected: number) {
    const parsed = dataDefinition.parse(definition);
    const hash = digest(parsed);
    const revision = await this.db.tx(async () => {
      const last = await this.db.one<{ revision: number; digest: string }>(
        "select revision,digest from workflow_data where data=? order by revision desc limit 1",
        parsed.id,
      );
      const current = last?.revision ?? 0;
      if (expected !== current)
        throw Error("A newer version of this data exists. Reopen it first.");
      if (last?.digest === hash) return current;
      await this.db.write(
        "insert into workflow_data(data,revision,digest,definition,created) values(?,?,?,?,?)",
        parsed.id,
        current + 1,
        hash,
        json(parsed),
        this.at(),
      );
      return current + 1;
    });
    this.dataCache = undefined;
    await this.loadData();
    return revision;
  }

  async loadData() {
    this.dataCache = (
      await this.db.many<{ revision: number; definition: string }>(
        "select revision,definition from workflow_data order by data,revision",
      )
    ).map(({ revision, definition }) => ({
      revision,
      definition: dataDefinition.parse(JSON.parse(definition)),
    }));
    return this.dataCache;
  }

  data(data: string, revision: number): DataDefinition | undefined {
    return this.dataCache?.find(
      (row) => row.definition.id === data && row.revision === revision,
    )?.definition;
  }

  allData(): SavedData[] {
    return this.dataCache ?? [];
  }

  async saveLayout({ graph, revision }: GraphRef, layout: GraphLayout) {
    await this.db.write(
      `insert into workflow_layouts(graph,revision,layout) values(?,?,?)
       on conflict (tenant_id, graph, revision) do update set layout=excluded.layout`,
      graph,
      revision,
      json(graphLayout.parse(layout)),
    );
  }

  async layout({ graph, revision }: GraphRef) {
    const row = await this.db.one<{ layout: string }>(
      "select layout from workflow_layouts where graph=? and revision=?",
      graph,
      revision,
    );
    return graphLayout.parse(JSON.parse(row?.layout ?? "{}"));
  }

  async createRun(input: NewRun) {
    const { event } = input;
    await this.db.tx(async () => {
      // There is no row to lock on first delivery. Serialize the tenant's
      // event until commit, then compare the original event, inputs and grants.
      await this.db.one(
        "select pg_advisory_xact_lock(hashtext(current_setting('app.tenant_id')), hashtext(?))",
        event.id,
      );
      const payload = event.payload === undefined ? null : json(event.payload);
      const prior = await this.db.one<{
        type: string;
        caused_by: string | null;
        payload: string | null;
      }>(
        "select type,caused_by,payload from workflow_events where id=?",
        event.id,
      );
      if (
        prior &&
        (prior.type !== event.type ||
          prior.caused_by !== (event.causedBy ?? null) ||
          digest(JSON.parse(prior.payload ?? "null")) !==
            digest(event.payload ?? null))
      )
        throw Error("This event id was already used for a different event");
      if (!prior) {
        const cause = event.causedBy
          ? await this.db.one<{ trace: string; depth: number }>(
              "select trace,depth from workflow_events where id=(select event from workflow_runs where id=?)",
              event.causedBy,
            )
          : undefined;
        if (event.causedBy && !cause) throw Error("Unknown causing run");
        const depth = cause ? cause.depth + 1 : 0;
        if (depth > maxEventDepth)
          throw Error("Event feedback exceeded its depth limit");
        await this.db.write(
          "insert into workflow_events(id,type,caused_by,trace,depth,payload,created) values(?,?,?,?,?,?,?)",
          event.id,
          event.type,
          event.causedBy ?? null,
          cause?.trace ?? event.id,
          depth,
          payload,
          this.at(),
        );
      }
      const existing = await this.db.one<{ inputs: string; grants: string }>(
        "select inputs,grants from workflow_runs where event=? and graph=? and revision=?",
        event.id,
        input.graph,
        input.revision,
      );
      if (existing) {
        if (
          digest(JSON.parse(existing.inputs)) !== digest(input.inputs) ||
          digest(JSON.parse(existing.grants)) !== digest(input.grants)
        )
          throw Error("This event already started a run with other inputs");
        return;
      }
      await this.db.write(
        "insert into workflow_runs(id,event,graph,revision,inputs,as_of,seed,grants,manifest,status,created) values(?,?,?,?,?,?,?,?,?,'queued',?)",
        input.id,
        event.id,
        input.graph,
        input.revision,
        json(input.inputs),
        input.asOf,
        input.seed,
        json(input.grants),
        json(input.manifest),
        this.at(),
      );
      await this.push(input.id, { cause: "start" });
    });
    return toRun(
      (await this.db.one<RunRow>(
        selectRun + " where r.event=? and r.graph=? and r.revision=?",
        event.id,
        input.graph,
        input.revision,
      ))!,
    );
  }

  runStructure(id: string, focus?: string) {
    return readRunStructure(this.db, id, focus);
  }

  async run(id: string) {
    const row = await this.db.one<RunRow>(selectRun + " where r.id=?", id);
    return row && toRun(row);
  }

  async runs(traceId?: string) {
    return (
      await this.db.many<RunRow>(
        selectRun +
          " where ?::text is null or e.trace=? order by r.created, r.id",
        traceId ?? null,
        traceId ?? null,
      )
    ).map(toRun);
  }

  private async push(run: string, job: Job) {
    await this.db.write(
      "insert into workflow_jobs(run,cause) values(?,?)",
      run,
      job.cause,
    );
  }

  private async open(run: string) {
    const row = await this.db.one<{ status: RunStatus }>(
      "select status from workflow_runs where id=? for update",
      run,
    );
    if (!row) throw Error("Unknown run");
    if (["complete", "cancelled"].includes(row.status))
      throw Error("Run already closed");
    return row.status;
  }

  async enqueue(run: string, job: Job) {
    await this.db.tx(async () => {
      const status = await this.open(run);
      if (job.cause === "retry" && !["failed", "blocked"].includes(status))
        throw Error("Only a failed or blocked run can be retried");
      await this.push(run, job);
      await this.status(run, "queued");
    });
  }

  private async status(run: string, status: RunStatus) {
    await this.db.write(
      "update workflow_runs set status=?,error=null where id=?",
      status,
      run,
    );
  }

  async cancel(run: string) {
    await this.db.tx(async () => {
      await this.open(run);
      await this.db.write(
        "update workflow_jobs set status='cancelled' where run=? and status in ('queued','leased')",
        run,
      );
      await this.status(run, "cancelled");
      for (const { path } of await this.db.many<{ path: string }>(
        "select path from workflow_trace t where run=? and status in ('running','held') and sequence=(select max(sequence) from workflow_trace where run=t.run and path=t.path)",
        run,
      ))
        await this.append(run, {
          path: JSON.parse(path),
          status: "cancelled",
          summary: "Run cancelled",
        });
    });
  }

  async decide(id: string, decision: Decision) {
    await this.db.tx(() => this.resolve(id, decision));
  }

  private async resolve(id: string, { choice, note, value, by }: Decision) {
    const row = await this.db.one<HoldRow>(
      "select * from workflow_holds where id=? for update",
      id,
    );
    if (!row) throw Error("Unknown hold");
    const hold = toHold(row);
    if (hold.decision) {
      const { choice: c, note: n, value: v = null } = hold.decision;
      if (digest([c, n, v]) === digest([choice, note, value ?? null])) return;
      throw Error("This hold already has a decision");
    }
    if (!hold.choices.includes(choice)) throw Error("Choose a listed option");
    if (!by.trim()) throw Error("Name the person making this decision");
    const status = await this.open(hold.run);
    await this.db.write(
      "update workflow_holds set choice=?,note=?,value=?,decided_by=?,decided_at=? where id=?",
      choice,
      note,
      value === undefined ? null : json(value),
      by,
      this.at(),
      id,
    );
    await this.push(hold.run, { cause: "decision" });
    if (status !== "running") await this.status(hold.run, "queued");
  }

  private async fireTimers(now: number) {
    for (const { hold, choice } of await this.db.many<{
      hold: string;
      choice: string;
    }>(
      "select t.hold,t.choice from workflow_timers t join workflow_holds h on h.id=t.hold join workflow_runs r on r.id=h.run where t.due<=? and h.choice is null and r.status in ('held','running','queued','blocked') order by t.due,t.hold for update of h,r skip locked",
      now,
    ))
      await this.resolve(hold, { choice, note: "Time ran out", by: "timer" });
  }

  async claim(leaseMs: number) {
    const now = this.now();
    return this.db.tx(async () => {
      await this.fireTimers(now);
      for (;;) {
        const row = await this.db.one<{
          id: number;
          run: string;
          cause: Job["cause"];
          token: number;
        }>(
          `select j.id,j.run,j.cause,j.token from workflow_jobs j
           join workflow_runs r on r.id=j.run
           where r.status not in ('cancelled','complete')
             and (j.status='queued' or (j.status='leased' and j.lease_until<=?))
             and not exists(select 1 from workflow_jobs o where o.run=j.run and o.id<>j.id and o.status='leased')
           order by j.status='leased' desc,j.id limit 1
           for update of r,j skip locked`,
          now,
        );
        if (!row) return;
        if (row.token >= maxClaims) {
          await this.db.write(
            "update workflow_jobs set status='failed' where id=?",
            row.id,
          );
          await this.db.write(
            "update workflow_runs set status='failed',error=? where id=?",
            "The worker stopped repeatedly while running this graph",
            row.run,
          );
          continue;
        }
        await this.db.write(
          "update workflow_jobs set status='leased',token=token+1,lease_until=? where id=?",
          now + leaseMs,
          row.id,
        );
        await this.status(row.run, "running");
        return {
          lease: { job: Number(row.id), run: row.run, token: row.token + 1 },
          job: { cause: row.cause },
        };
      }
    });
  }

  async heartbeat({ job, token }: Lease, leaseMs: number) {
    return (
      (await this.db.run(
        "update workflow_jobs set lease_until=? where id=? and token=? and status='leased'",
        this.now() + leaseMs,
        job,
        token,
      )) === 1
    );
  }

  async finish(
    lease: Lease,
    status: RunStatus,
    result: { outputs?: Record<string, Json>; error?: string },
  ) {
    await this.leased(lease, async () => {
      await this.db.write(
        "update workflow_jobs set status='done' where id=?",
        lease.job,
      );
      const queued =
        status !== "complete" &&
        (await this.db.one(
          "select 1 from workflow_jobs where run=? and status='queued'",
          lease.run,
        ));
      await this.db.write(
        "update workflow_runs set status=?,outputs=?,error=? where id=?",
        queued ? "queued" : status,
        result.outputs ? json(result.outputs) : null,
        result.error ?? null,
        lease.run,
      );
      if (status === "complete")
        await this.db.write(
          "update workflow_jobs set status='cancelled' where run=? and status='queued'",
          lease.run,
        );
    });
  }

  private async append(run: string, note: Note) {
    const path = json(note.path);
    const count = async (status: NodeStatus) =>
      (await this.db.one<{ n: string | number }>(
        "select count(*) n from workflow_trace where run=? and path=? and status=?",
        run,
        path,
        status,
      ))!.n;
    if (note.once && Number(await count(note.status))) return;
    const starts = Number(await count("running"));
    await this.db.write(
      "insert into workflow_trace(run,path,status,attempt,port,summary,at) values(?,?,?,?,?,?,?)",
      run,
      path,
      note.status,
      note.status === "running" ? starts + 1 : Math.max(starts, 1),
      note.port ?? null,
      note.summary,
      this.at(),
    );
  }

  async note(lease: Lease, note: Note) {
    await this.leased(lease, () => this.append(lease.run, note));
  }

  async complete(lease: Lease, outcome: Outcome, summary: string) {
    await this.leased(lease, async () => {
      await this.db.write(
        "insert into workflow_outcomes(run,path,port,value) values(?,?,?,?)",
        lease.run,
        json(outcome.path),
        outcome.port,
        json(outcome.value),
      );
      await this.append(lease.run, {
        path: outcome.path,
        status: "complete",
        port: outcome.port,
        summary,
      });
    });
  }

  async startEffect(lease: Lease, effect: NewEffect, cardLimitMicros?: number) {
    await this.leased(lease, async () => {
      const run = (await this.db.one<{ grants: string }>(
        "select grants from workflow_runs where id=? for update",
        lease.run,
      ))!;
      const grant = (JSON.parse(run.grants) as Run["grants"]).find(
        ({ id }) => id === effect.grant,
      );
      if (!grant) throw Error("This run does not grant " + effect.grant);
      const { spent } = (await this.db.one<{ spent: string | number }>(
        "select coalesce(sum(coalesce(cost,reserved)),0) spent from workflow_effects where run=? and grant_id=?",
        lease.run,
        effect.grant,
      ))!;
      if (Number(spent) + effect.maxCostMicros > grant.budgetMicros)
        throw new BudgetExceeded("The budget for " + grant.id + " is used up");
      if (cardLimitMicros !== undefined) {
        const card = (await this.db.one<{ spent: string | number }>(
          "select coalesce(sum(coalesce(cost,reserved)),0) spent from workflow_effects where run=? and path=?",
          lease.run,
          json(effect.path),
        ))!;
        if (Number(card.spent) + effect.maxCostMicros > cardLimitMicros)
          throw new BudgetExceeded("The card spending limit is used up");
      }
      await this.db.write(
        "insert into workflow_effects(run,path,key,attempt,grant_id,input_hash,reserved,state,created) values(?,?,?,?,?,?,?,'started',?)",
        lease.run,
        json(effect.path),
        effect.key,
        effect.attempt,
        effect.grant,
        effect.inputHash,
        effect.maxCostMicros,
        this.at(),
      );
    });
  }

  async finishEffect(
    lease: Lease,
    effect: Pick<Effect, "path" | "key" | "attempt">,
    result: EffectResult<Json> | "unknown",
  ) {
    await this.leased(lease, () =>
      this.db.write(
        "update workflow_effects set state=?,value=?,cost=?,receipt=? where run=? and path=? and key=? and attempt=?",
        result === "unknown" ? "unknown" : "done",
        result === "unknown" ? null : json(result.value),
        result === "unknown" ? null : result.costMicros,
        result === "unknown" ? null : json(result.receipt),
        lease.run,
        json(effect.path),
        effect.key,
        effect.attempt,
      ),
    );
  }

  async hold(lease: Lease, hold: NewHold) {
    await this.leased(lease, async () => {
      const inserted = await this.db.run(
        `insert into workflow_holds(id,run,path,kind,subject,reason,choices,payload,created)
         values(?,?,?,?,?,?,?,?,?)
         on conflict (tenant_id, id) do nothing`,
        hold.id,
        lease.run,
        json(hold.path),
        hold.kind,
        hold.subject,
        hold.reason,
        json(hold.choices),
        json(hold.payload),
        this.at(),
      );
      if (!inserted) return;
      if (hold.timer)
        await this.db.write(
          "insert into workflow_timers(hold,due,choice) values(?,?,?)",
          hold.id,
          this.now() + hold.timer.afterMs,
          hold.timer.choice,
        );
      await this.append(lease.run, {
        path: hold.path,
        status: "held",
        summary: hold.reason,
      });
    });
  }

  async effects(run: string) {
    return (
      await this.db.many<EffectRow>(
        "select * from workflow_effects where run=? order by created, attempt",
        run,
      )
    ).map(toEffect);
  }

  async effect(run: string, path: readonly string[], key: string) {
    const row = await this.db.one<EffectRow>(
      "select * from workflow_effects where run=? and path=? and key=? order by attempt desc limit 1",
      run,
      json(path),
      key,
    );
    return row && toEffect(row);
  }

  async holds(run: string, path?: readonly string[]) {
    return (
      await this.db.many<HoldRow>(
        "select * from workflow_holds where run=? and (?::text is null or path=?) order by created, id",
        run,
        path ? json(path) : null,
        path ? json(path) : null,
      )
    ).map(toHold);
  }

  private async readOutcomes(run: string, path?: string) {
    return (
      await this.db.many<{
        path: string;
        port: string;
        value: string;
      }>(
        "select path,port,value from workflow_outcomes where run=? and (?::text is null or path=?) order by path",
        run,
        path ?? null,
        path ?? null,
      )
    ).map(
      (row): Outcome => ({
        path: JSON.parse(row.path),
        port: row.port,
        value: JSON.parse(row.value),
      }),
    );
  }

  async outcomes(run: string) {
    return this.readOutcomes(run);
  }

  async outcome(run: string, path: readonly string[]) {
    return (await this.readOutcomes(run, json(path))).at(0);
  }

  async trace(run: string, after = 0) {
    return (
      await this.db.many<{
        sequence: number;
        path: string;
        status: NodeStatus;
        attempt: number;
        port: string | null;
        summary: string;
        at: string;
      }>(
        "select sequence,path,status,attempt,port,summary,at from workflow_trace where run=? and sequence>? order by sequence",
        run,
        after,
      )
    ).map((row) => ({
      ...row,
      sequence: Number(row.sequence),
      runId: run,
      path: JSON.parse(row.path),
    }));
  }
}
