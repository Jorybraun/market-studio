import type { Store } from "../store";

// The sequence is also the journal order. The journal exposes references only.
export const registrySchema = `
create table if not exists registry_entries(
  seq integer primary key,
  id text not null unique,
  kind text not null,
  at text not null,
  run integer references ingest_runs(id),
  document integer references ingest_documents(id),
  payload text not null
);
create index if not exists registry_lookup on registry_entries(kind,run,at);
create index if not exists registry_document on registry_entries(document,kind);
create view if not exists registry_journal as
  select seq,id,kind,at,run,document from registry_entries;
create trigger if not exists registry_no_update before update on registry_entries
  begin select raise(abort,'Immutable registry'); end;
create trigger if not exists registry_no_delete before delete on registry_entries
  begin select raise(abort,'Immutable registry'); end;
`;

export type Entry<T> = { id: string; at: string; value: T };

type Stored = { id: string; at: string; payload: string };
function decode<T>({ id, at, payload }: Stored): Entry<T> {
  return { id, at, value: JSON.parse(payload) };
}

export function entries<T>(
  store: Store,
  kind: string,
  run: number,
  cutoff: string,
) {
  return store
    .many<Stored>(
      "select id,at,payload from registry_entries where kind=? and run=? and at<=? order by seq",
      kind,
      run,
      cutoff,
    )
    .map(decode<T>);
}

export function read<T>(store: Store, id: string) {
  const row = store.one<Stored>(
    "select id,at,payload from registry_entries where id=?",
    id,
  );
  return row && decode<T>(row);
}

// Call inside Store.tx. Check the original request before re-evaluating
// mutable conditions such as the expected revision or current coverage.
export function append<T>(
  store: Store,
  kind: string,
  entry: Entry<T>,
  run: number | null,
  document: number | null,
) {
  store.write(
    "insert into registry_entries(id,kind,at,run,document,payload) values(?,?,?,?,?,?)",
    entry.id,
    kind,
    entry.at,
    run,
    document,
    JSON.stringify(entry.value),
  );
  return entry;
}

export function retry<T>(store: Store, id: string, request: T) {
  const prior = read<T>(store, id);
  if (prior && JSON.stringify(prior.value) !== JSON.stringify(request))
    throw Error("Request key conflict");
  return prior;
}

export function retryRequest<T extends { request: unknown }>(
  store: Store,
  id: string,
  request: T["request"],
) {
  const prior = read<T>(store, id);
  if (prior && JSON.stringify(prior.value.request) !== JSON.stringify(request))
    throw Error("Request key conflict");
  return prior;
}
