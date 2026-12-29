-- One current reviewed seller brief per authenticated business. Do not join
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
