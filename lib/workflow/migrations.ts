import type { Store } from "../store";

const immutable = (table: string, op: "update" | "delete", when = "") =>
  `create trigger ${table}_${op} before ${op} on ${table} ${when} begin select raise(abort,'Immutable history'); end;`;

// Append a migration; never edit one that has shipped.
const migrations = [
  `
create table workflow_graphs(graph text not null,revision integer not null,digest text not null,definition text not null,created text not null,primary key(graph,revision));
create table workflow_layouts(graph text not null,revision integer not null,layout text not null,primary key(graph,revision),foreign key(graph,revision) references workflow_graphs(graph,revision));
create table workflow_events(id text primary key,type text not null,caused_by text references workflow_runs(id),trace text not null,depth integer not null,created text not null);
create table workflow_runs(id text primary key,event text not null references workflow_events(id),graph text not null,revision integer not null,inputs text not null,as_of text not null,seed text not null,grants text not null,manifest text not null,status text not null,outputs text,error text,created text not null,unique(event,graph,revision),foreign key(graph,revision) references workflow_graphs(graph,revision));
create table workflow_jobs(id integer primary key,run text not null references workflow_runs(id),cause text not null,status text not null default 'queued',token integer not null default 0,lease_until integer);
create index workflow_jobs_open on workflow_jobs(status,id) where status in ('queued','leased');
create table workflow_checkpoints(run text not null references workflow_runs(id),ns text not null,id text not null,parent text,type text not null,checkpoint blob not null,metadata blob not null,primary key(run,ns,id));
create table workflow_checkpoint_writes(run text not null references workflow_runs(id),ns text not null,checkpoint text not null,task text not null,idx integer not null,task_path text not null,channel text not null,type text not null,value blob not null,primary key(run,ns,checkpoint,task,idx));
create table workflow_outcomes(run text not null references workflow_runs(id),path text not null,port text not null,value text not null,primary key(run,path));
create table workflow_effects(run text not null references workflow_runs(id),path text not null,key text not null,attempt integer not null,grant_id text not null,input_hash text not null,reserved integer not null,state text not null,value text,cost integer,receipt text,created text not null,primary key(run,path,key,attempt));
create table workflow_holds(id text primary key,run text not null references workflow_runs(id),path text not null,kind text not null,subject text not null,reason text not null,choices text not null,payload text not null,choice text,note text,value text,decided_by text,decided_at text,created text not null);
create index workflow_holds_run on workflow_holds(run,path);
create table workflow_trace(sequence integer primary key,run text not null references workflow_runs(id),path text not null,status text not null,attempt integer not null,port text,summary text not null,at text not null);
create index workflow_trace_run on workflow_trace(run,path,status);
${["graphs", "events", "outcomes", "trace"].map((t) => immutable("workflow_" + t, "update")).join("\n")}
${["graphs", "events", "runs", "outcomes", "effects", "holds", "trace"].map((t) => immutable("workflow_" + t, "delete")).join("\n")}
${immutable("workflow_effects", "update", "when old.state<>'started'")}
${immutable("workflow_holds", "update", "when old.choice is not null")}
create trigger workflow_runs_pins before update of id,event,graph,revision,inputs,as_of,seed,grants,manifest,created on workflow_runs begin select raise(abort,'Run pins are immutable'); end;
`,
  `create table workflow_timers(hold text primary key references workflow_holds(id),due integer not null,choice text not null);
create index workflow_timers_due on workflow_timers(due);`,
  `create table workflow_builder_calls(id integer primary key,version text not null,model text not null,reserved integer not null,cost integer,receipt text,created text not null);
${immutable("workflow_builder_calls", "delete")}
${immutable("workflow_builder_calls", "update", "when old.receipt is not null")}`,
  `create table workflow_data(data text not null,revision integer not null,digest text not null,definition text not null,created text not null,primary key(data,revision));
${immutable("workflow_data", "update")}
${immutable("workflow_data", "delete")}`,
  `alter table workflow_events add column payload text;`,
  `create table workflow_graph_drafts(draft text primary key, version integer not null,
    base_revision integer not null, definition text not null, expires text not null);
  create index workflow_graph_draft_expiry on workflow_graph_drafts(expires);`,
];

export function migrate(store: Store) {
  store.tx(() => {
    store.db.exec(
      "create table if not exists workflow_migrations(version integer primary key)",
    );
    const current =
      store.one<{ version: number | null }>(
        "select max(version) version from workflow_migrations",
      )?.version ?? 0;
    if (current > migrations.length)
      throw Error("This workspace needs a newer version of Market Studio");
    migrations.slice(current).forEach((sql, index) => {
      store.db.exec(sql);
      store.write(
        "insert into workflow_migrations values(?)",
        current + index + 1,
      );
    });
  });
}
