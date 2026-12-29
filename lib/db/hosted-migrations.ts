// Embedded hosted SQL so Vercel functions do not depend on a cwd migrations directory.
// Keep this in sync with migrations/*.sql. The CLI migrator still reads those files.
export const hostedMigrations = [
  {
    version: 1,
    name: "001_hosted.sql",
    sql: `-- Hosted Market Studio schema. SQLite remains the local workspace store.
-- tenant_id + FORCE ROW LEVEL SECURITY isolate the first Algo Soup tenant
-- and any later tenant on the same Neon database.

create table if not exists studio_migrations(
  version integer primary key,
  applied_at timestamptz not null default now()
);

create table if not exists versions(
  tenant_id text not null,
  id bigserial,
  name text,
  revision integer,
  config text,
  primary key (tenant_id, id),
  unique (tenant_id, name, revision)
);
create table if not exists runs(
  tenant_id text not null,
  id bigserial,
  version bigint,
  dest text,
  status text,
  plan text,
  epoch integer default 1,
  created text,
  nonce text,
  primary key (tenant_id, id),
  unique (tenant_id, nonce)
);
create unique index if not exists exclusive_run
  on runs (tenant_id)
  where status in ('running','stepping','paused','blocked');
create table if not exists inputs(
  tenant_id text not null,
  run bigint not null,
  position integer,
  raw text,
  normalized text,
  primary key (tenant_id, run, position)
);
create table if not exists pages(
  tenant_id text not null,
  run bigint not null,
  sector text,
  cursor integer,
  at text,
  signature text,
  hash text,
  total integer,
  primary key (tenant_id, run, sector, cursor)
);
create table if not exists journal(
  tenant_id text not null,
  id bigserial,
  run bigint,
  at text,
  label text,
  detail text,
  primary key (tenant_id, id)
);
create table if not exists observations(
  tenant_id text not null,
  id bigserial,
  run bigint,
  sector text,
  position integer,
  at text,
  key text,
  decision text,
  record text,
  original text,
  primary key (tenant_id, id),
  unique (tenant_id, run, sector, position)
);
create table if not exists accounts(
  tenant_id text not null,
  key text,
  first text,
  business text,
  last bigint,
  primary key (tenant_id, key)
);
create table if not exists members(
  tenant_id text not null,
  run bigint,
  key text,
  observation bigint,
  primary key (tenant_id, run, key)
);
create table if not exists snapshots(
  tenant_id text not null,
  run bigint,
  key text,
  observation bigint,
  primary key (tenant_id, run, key)
);
create table if not exists reviews(
  tenant_id text not null,
  observation bigint,
  note text,
  at text,
  attempt bigint,
  primary key (tenant_id, observation)
);

create table if not exists ingest_versions(
  tenant_id text not null,
  id bigserial,
  name text not null,
  revision integer not null,
  config text not null,
  primary key (tenant_id, id),
  unique (tenant_id, name, revision)
);
create table if not exists ingest_runs(
  tenant_id text not null,
  id bigserial,
  version bigint not null,
  status text not null,
  epoch integer not null default 1,
  created text not null,
  nonce text not null,
  primary key (tenant_id, id),
  unique (tenant_id, nonce)
);
create unique index if not exists ingest_exclusive
  on ingest_runs (tenant_id)
  where status in ('running','stepping','paused');
create table if not exists ingest_sources(
  tenant_id text not null,
  run bigint not null,
  source text not null,
  requests integer not null default 0,
  state text not null,
  primary key (tenant_id, run, source)
);
create table if not exists ingest_blobs(
  tenant_id text not null,
  hash text not null,
  body bytea not null,
  primary key (tenant_id, hash)
);
create table if not exists ingest_documents(
  tenant_id text not null,
  id bigserial,
  run bigint not null,
  source text not null,
  kind text not null,
  url text not null,
  title text not null,
  publisher text not null,
  dated text,
  basis text,
  observed text not null,
  change text not null,
  raw text not null,
  text text not null,
  text_hash text not null,
  origin text not null,
  receipt text not null,
  primary key (tenant_id, id),
  unique (tenant_id, run, source, url, kind)
);
create table if not exists ingest_companies(
  tenant_id text not null,
  id bigserial,
  document bigint not null,
  number text not null,
  name text not null,
  basis text not null,
  status text not null,
  sic text not null,
  region text not null,
  excerpt text not null,
  primary key (tenant_id, id),
  unique (tenant_id, document, number)
);
create table if not exists ingest_journal(
  tenant_id text not null,
  id bigserial,
  run bigint not null,
  source text,
  at text not null,
  label text not null,
  detail text not null,
  primary key (tenant_id, id)
);

create table if not exists registry_entries(
  tenant_id text not null,
  seq bigserial,
  id text not null,
  kind text not null,
  at text not null,
  run bigint,
  document bigint,
  payload text not null,
  primary key (tenant_id, seq),
  unique (tenant_id, id)
);

create table if not exists signal_watch(
  tenant_id text not null,
  id integer not null check (id = 1),
  enabled integer not null default 0,
  revision integer not null default 0,
  scheduled integer not null default 0,
  checked text,
  succeeded text,
  issue text,
  due integer not null default 0,
  digest text,
  primary key (tenant_id, id)
);

create table if not exists board_requests(
  tenant_id text not null,
  id bigserial,
  account text not null,
  url text not null,
  started text not null,
  primary key (tenant_id, id)
);
create table if not exists board_receipts(
  tenant_id text not null,
  id bigint not null,
  account text not null,
  url text not null,
  observed text not null,
  http integer,
  coverage text not null,
  issue text,
  hash text,
  previous bigint,
  packet text,
  primary key (tenant_id, id)
);
create table if not exists board_reviews(
  tenant_id text not null,
  id bigserial,
  poll bigint not null,
  role text not null,
  at text not null,
  entry text not null,
  primary key (tenant_id, id)
);

create table if not exists workflow_graphs(
  tenant_id text not null,
  graph text not null,
  revision integer not null,
  digest text not null,
  definition text not null,
  created text not null,
  primary key (tenant_id, graph, revision)
);
create table if not exists workflow_layouts(
  tenant_id text not null,
  graph text not null,
  revision integer not null,
  layout text not null,
  primary key (tenant_id, graph, revision)
);
create table if not exists workflow_events(
  tenant_id text not null,
  id text not null,
  type text not null,
  caused_by text,
  trace text not null,
  depth integer not null,
  payload text,
  created text not null,
  primary key (tenant_id, id)
);
create table if not exists workflow_runs(
  tenant_id text not null,
  id text not null,
  event text not null,
  graph text not null,
  revision integer not null,
  inputs text not null,
  as_of text not null,
  seed text not null,
  grants text not null,
  manifest text not null,
  status text not null,
  outputs text,
  error text,
  created text not null,
  primary key (tenant_id, id),
  unique (tenant_id, event, graph, revision)
);
create table if not exists workflow_jobs(
  tenant_id text not null,
  id bigserial,
  run text not null,
  cause text not null,
  status text not null default 'queued',
  token integer not null default 0,
  lease_until bigint,
  primary key (tenant_id, id)
);
create table if not exists workflow_checkpoints(
  tenant_id text not null,
  run text not null,
  ns text not null,
  id text not null,
  parent text,
  type text not null,
  checkpoint bytea not null,
  metadata bytea not null,
  primary key (tenant_id, run, ns, id)
);
create table if not exists workflow_checkpoint_writes(
  tenant_id text not null,
  run text not null,
  ns text not null,
  checkpoint text not null,
  task text not null,
  idx integer not null,
  task_path text not null,
  channel text not null,
  type text not null,
  value bytea not null,
  primary key (tenant_id, run, ns, checkpoint, task, idx)
);
create table if not exists workflow_outcomes(
  tenant_id text not null,
  run text not null,
  path text not null,
  port text not null,
  value text not null,
  primary key (tenant_id, run, path)
);
create table if not exists workflow_effects(
  tenant_id text not null,
  run text not null,
  path text not null,
  key text not null,
  attempt integer not null,
  grant_id text not null,
  input_hash text not null,
  reserved integer not null,
  state text not null,
  value text,
  cost integer,
  receipt text,
  created text not null,
  primary key (tenant_id, run, path, key, attempt)
);
create table if not exists workflow_holds(
  tenant_id text not null,
  id text not null,
  run text not null,
  path text not null,
  kind text not null,
  subject text not null,
  reason text not null,
  choices text not null,
  payload text not null,
  choice text,
  note text,
  value text,
  decided_by text,
  decided_at text,
  created text not null,
  primary key (tenant_id, id)
);
create table if not exists workflow_trace(
  tenant_id text not null,
  sequence bigserial,
  run text not null,
  path text not null,
  status text not null,
  attempt integer not null,
  port text,
  summary text not null,
  at text not null,
  primary key (tenant_id, sequence)
);
create table if not exists workflow_timers(
  tenant_id text not null,
  hold text not null,
  due bigint not null,
  choice text not null,
  primary key (tenant_id, hold)
);
create table if not exists workflow_builder_calls(
  tenant_id text not null,
  id bigserial,
  version text not null,
  model text not null,
  reserved integer not null,
  cost integer,
  receipt text,
  created text not null,
  primary key (tenant_id, id)
);
create table if not exists workflow_data(
  tenant_id text not null,
  data text not null,
  revision integer not null,
  digest text not null,
  definition text not null,
  created text not null,
  primary key (tenant_id, data, revision)
);
create table if not exists studio_spend(
  tenant_id text not null,
  id bigserial,
  micros bigint not null,
  model text,
  receipt text,
  created text not null,
  primary key (tenant_id, id)
);
create table if not exists studio_workflow_hooks(
  tenant_id text not null,
  run text not null,
  token text not null,
  primary key (tenant_id, run)
);

-- Tenant default so application inserts can omit tenant_id when SET LOCAL is set.
do $$
declare
  t text;
begin
  foreach t in array array[
    'versions','runs','inputs','pages','journal','observations','accounts',
    'members','snapshots','reviews','ingest_versions','ingest_runs',
    'ingest_sources','ingest_blobs','ingest_documents','ingest_companies',
    'ingest_journal','registry_entries','signal_watch','board_requests',
    'board_receipts','board_reviews','workflow_graphs','workflow_layouts',
    'workflow_events','workflow_runs','workflow_jobs','workflow_checkpoints',
    'workflow_checkpoint_writes','workflow_outcomes','workflow_effects',
    'workflow_holds','workflow_trace','workflow_timers','workflow_builder_calls',
    'workflow_data','studio_spend','studio_workflow_hooks'
  ]
  loop
    execute format(
      'alter table %I alter column tenant_id set default current_setting(''app.tenant_id'', true)',
      t
    );
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format(
      'create policy tenant_isolation on %I using (tenant_id = current_setting(''app.tenant_id'', true)) with check (tenant_id = current_setting(''app.tenant_id'', true))',
      t
    );
  end loop;
end $$;
`,
  },
  {
    version: 2,
    name: "002_business_context.sql",
    sql: `-- One current reviewed seller brief per authenticated business. Do not join
-- to prospect or graph identities. Replacing a revision removes its contents.
create table if not exists studio_business_context(
  tenant_id text primary key,
  version text not null,
  revision integer not null check (revision > 0),
  reviewed_at text not null,
  payload text not null
);
alter table studio_business_context enable row level security;
alter table studio_business_context force row level security;
create policy tenant_isolation on studio_business_context
  using (tenant_id = current_setting('app.tenant_id', true))
  with check (tenant_id = current_setting('app.tenant_id', true));
`,
  },
  {
    version: 3,
    name: "003_graph_drafts.sql",
    sql: `-- Incomplete editor state. Never referenced by executable workflow revisions.
create table workflow_graph_drafts(
  tenant_id text not null default current_setting('app.tenant_id', true),
  draft text not null,
  version integer not null,
  base_revision integer not null,
  definition text not null,
  expires text not null,
  primary key (tenant_id, draft)
);
create index workflow_graph_draft_expiry on workflow_graph_drafts(tenant_id, expires);
alter table workflow_graph_drafts enable row level security;
alter table workflow_graph_drafts force row level security;
create policy tenant_isolation on workflow_graph_drafts
  using (tenant_id = current_setting('app.tenant_id', true))
  with check (tenant_id = current_setting('app.tenant_id', true));
`,
  },
];
