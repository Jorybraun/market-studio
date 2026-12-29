import { createHash } from "node:crypto";
import { types } from "node:util";
import type { Queryable } from "../db/sql";
import type { Store } from "../store";
import { mentions } from "./extract";
import { plan, type DocumentDetail, type DocumentRow, type Plan } from "./plan";

// A legacy blob may be a response, a projection or a reconstructed record.
// Check equality with the stored bytes without claiming a particular origin.
export function matchesBody(body: unknown, hash: string | null) {
  return (
    types.isUint8Array(body) &&
    createHash("sha256").update(body).digest("hex") === hash
  );
}

export type ListedCapture = Omit<DocumentRow, "mentions"> & {
  text: string;
  textHash: string;
};
type Row = ListedCapture & {
  body: Uint8Array;
  receipt: string;
  run: number;
  config: string;
};

const fields = `d.id,d.source,d.kind,d.url,d.title,d.publisher,d.dated,
  d.basis as "dateBasis",d.observed,d.change,d.raw as hash,d.origin,d.text,
  d.text_hash as "textHash"`;

// Lists only consume the extracted text. Do not fetch a whole run of blobs
// just to build the existing mention snippets.
const tenantFilter = " and d.tenant_id=current_setting('app.tenant_id',true)";
export const listingSql = (postgres: boolean) =>
  `select ${fields} from ingest_documents d where d.run=?${postgres ? tenantFilter : ""} order by d.id`;

function altered(id: number) {
  return Error("Missing or altered saved evidence: " + id);
}

function checkText({ id, text, textHash }: ListedCapture) {
  if (
    typeof text !== "string" ||
    createHash("sha256").update(text).digest("hex") !== textHash
  )
    throw altered(id);
}

export function listedDocument(
  row: ListedCapture,
  brief: Plan["brief"],
): DocumentRow {
  checkText(row);
  const { text, textHash: _textHash, ...document } = row;
  return { ...document, mentions: mentions(text, brief.clues, brief.against) };
}

// The body, both digests, receipt and version must come from one snapshot.
// In Postgres every join is tenant-local even if two tenants reuse an ID or hash.
function captureSql(hosted: boolean) {
  return `select ${fields},d.run,d.receipt,b.body,v.config
    from ingest_documents d
    join ingest_blobs b on b.hash=d.raw${hosted ? " and b.tenant_id=d.tenant_id" : ""}
    join ingest_runs r on r.id=d.run${hosted ? " and r.tenant_id=d.tenant_id" : ""}
    join ingest_versions v on v.id=r.version${hosted ? " and v.tenant_id=d.tenant_id" : ""}
    where d.id=?${hosted ? tenantFilter : ""}`;
}

function verify(row: Row | undefined) {
  if (!row) return;
  if (!matchesBody(row.body, row.hash)) throw altered(row.id);
  checkText(row);
  const { run, config, body, receipt, textHash, ...detail } = row;
  const { brief, revision } = plan.parse(JSON.parse(config));
  const document: DocumentDetail = {
    ...detail,
    receipt: JSON.parse(receipt),
    raw: Buffer.from(body).toString("utf8").slice(0, 200000),
    mentions: mentions(detail.text, brief.clues, brief.against),
  };
  return { document, run, textHash, sourceRevision: revision };
}

type Capture = ReturnType<typeof verify>;
export function readCapture(db: Store, id: number): Capture;
export function readCapture(
  db: Store | Queryable,
  id: number,
): Capture | Promise<Capture>;
export function readCapture(db: Store | Queryable, id: number) {
  if ("db" in db) return verify(db.one<Row>(captureSql(false), id));
  return db.one<Row>(captureSql(db.dialect === "postgres"), id).then(verify);
}
