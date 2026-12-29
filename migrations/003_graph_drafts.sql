-- Incomplete editor state. Never referenced by executable workflow revisions.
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
