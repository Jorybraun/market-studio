import { createHash } from "node:crypto";
import { isDeepStrictEqual, types } from "node:util";
import { z } from "zod";
import type { Queryable } from "../db/sql";
import type { Store } from "../store";
import { startApproval } from "./approval";
import { mentions, tidy } from "./extract";
import {
  plan,
  searchQueries,
  webUrl,
  withinPath,
  type Source,
  type DocumentDetail,
  type DocumentInspection,
  type DocumentRow,
  type Plan,
} from "./plan";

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
function captureSql(hosted: boolean, inspect = false) {
  const metadata = inspect
    ? `,r.version,v.revision,v.name,
    (select case when count(*)=1 and count(j.source)=0 then min(j.detail) end
      from ingest_journal j where j.run=d.run and j.label='Run started'${hosted ? " and j.tenant_id=d.tenant_id" : ""}) as started`
    : "";
  return `select ${fields},d.run,d.receipt,b.body,v.config${metadata}
    from ingest_documents d
    join ingest_blobs b on b.hash=d.raw${hosted ? " and b.tenant_id=d.tenant_id" : ""}
    join ingest_runs r on r.id=d.run${hosted ? " and r.tenant_id=d.tenant_id" : ""}
    join ingest_versions v on v.id=r.version${hosted ? " and v.tenant_id=d.tenant_id" : ""}
    where d.id=?${hosted ? tenantFilter : ""}`;
}

function verify(row: Row) {
  if (!matchesBody(row.body, row.hash)) throw altered(row.id);
  checkText(row);
  const { run, config, body, receipt, textHash, ...detail } = row;
  const definition = plan.parse(JSON.parse(config));
  const { brief, revision } = definition;
  const decoded = Buffer.from(body).toString("utf8");
  const document: DocumentDetail = {
    ...detail,
    receipt: JSON.parse(receipt),
    raw: decoded.slice(0, 200000),
    mentions: mentions(detail.text, brief.clues, brief.against),
  };
  return {
    saved: { document, run, textHash, sourceRevision: revision },
    definition,
    decoded,
  };
}

const evidence = (row: Row | undefined) => row && verify(row).saved;
type Capture = ReturnType<typeof evidence>;
export function readCapture(db: Store, id: number): Capture;
export function readCapture(
  db: Store | Queryable,
  id: number,
): Capture | Promise<Capture>;
export function readCapture(db: Store | Queryable, id: number) {
  if ("db" in db) return evidence(db.one<Row>(captureSql(false), id));
  return db.one<Row>(captureSql(db.dialect === "postgres"), id).then(evidence);
}

type InspectionRow = Row & {
  version: number;
  revision: number;
  name: string;
  started: string | null;
};
type Representation = DocumentInspection["capture"]["representation"];

const websiteReceipt = z.strictObject({
  requested: z.string(),
  redirects: z.array(z.string()).max(5),
  status: z.literal(200),
  contentType: z
    .string()
    .regex(/^(?:text\/html|application\/xhtml\+xml|text\/plain)(?:\s*;|$)/i),
  bytes: z.int().nonnegative().max(2_000_000),
  attempt: z.int().positive(),
  etag: z.string().optional(),
  lastModified: z.string().optional(),
});
const projectionReceipt = z.strictObject({
  tool: z.literal("context.dev"),
  query: z.string(),
  requested: z.string(),
  request: z.string().min(1).optional(),
  attempt: z.int().positive(),
});
const resultReceipt = z.strictObject({
  tool: z.literal("context.dev"),
  query: z.string(),
  unread: z.string().optional(),
});
const registerReceipt = z.strictObject({
  query: z.string(),
  position: z.int().nonnegative(),
});
const toolReceipt = z.strictObject({
  tool: z.string(),
  run: z.string().regex(/^[\w-]{1,80}$/),
  position: z.int().nonnegative(),
});

function responseBody(
  source: Extract<Source, { kind: "website" }>,
  doc: DocumentDetail,
  bytes: number,
  attempts: number,
) {
  const parsed = websiteReceipt.safeParse(doc.receipt);
  if (doc.kind !== "page" || !parsed.success) return false;
  const r = parsed.data;
  // The website connector records each address before a redirect, and
  // keeps the final address on the document.
  const chain = [...r.redirects, doc.url];
  if (
    r.bytes !== bytes ||
    r.attempt > attempts ||
    chain[0] !== r.requested ||
    new Set(chain).size !== chain.length ||
    (!source.depth &&
      !source.seeds.some((seed) => new URL(seed).href === r.requested))
  )
    return false;
  return chain.every((value, index) => {
    const url = webUrl(value);
    return (
      !!url &&
      url.href === value &&
      !url.hash &&
      withinPath(url, source.path) &&
      source.seeds.some((seed) => new URL(seed).host === url.host) &&
      !(
        index > 0 &&
        chain[index - 1].startsWith("https:") &&
        url.protocol === "http:"
      )
    );
  });
}

// Both the registry and tool connectors serialize one item from a larger
// response. Only identify an item when its receipt fits that pinned operation.
function recordedItem(
  source: Extract<Source, { kind: "registry" | "monid" }>,
  doc: DocumentDetail,
  item: Record<string, unknown>,
) {
  if (doc.kind !== "record") return false;
  if (source.kind === "monid") {
    const parsed = toolReceipt.safeParse(doc.receipt);
    if (!parsed.success) return false;
    const { tool, run, position } = parsed.data;
    if (
      tool !== source.provider + " " + source.endpoint ||
      position >= source.records
    )
      return false;
    const link = [
      item.url,
      item.link,
      item.jobUrl,
      item.job_url,
      item.postUrl,
      item.post_url,
      item.linkedinUrl,
    ].find((v) => typeof v === "string" && v.trim());
    return typeof link === "string" && webUrl(link)
      ? new URL(link).href === doc.url
      : doc.url === "https://monid.ai/tools#" + run + "-" + position;
  }
  const parsed = registerReceipt.safeParse(doc.receipt);
  if (!parsed.success || doc.publisher !== "Companies House") return false;
  const { query, position } = parsed.data;
  const params = new URLSearchParams(query);
  const sic = params.get("sic_codes");
  const start = Number(params.get("start_index"));
  const size = Math.min(100, source.records - start);
  const number = item.company_number;
  return (
    !!sic &&
    source.sic.includes(sic) &&
    Number.isSafeInteger(start) &&
    start >= 0 &&
    position >= start &&
    position < start + size &&
    query ===
      new URLSearchParams({
        sic_codes: sic,
        company_status: source.status,
        size: String(size),
        start_index: String(start),
      }).toString() &&
    typeof number === "string" &&
    !!number &&
    doc.url ===
      "https://find-and-update.company-information.service.gov.uk/company/" +
        encodeURIComponent(number) &&
    doc.title === (item.company_name || number) &&
    item.company_status === source.status &&
    Array.isArray(item.sic_codes) &&
    item.sic_codes.includes(sic)
  );
}

function representation(
  row: InspectionRow,
  definition: Plan,
  doc: DocumentDetail,
  decoded: string,
): Representation {
  const source = definition.sources.find((s) => s.id === doc.source);
  if (
    !source ||
    !["live", "fixture"].includes(doc.origin) ||
    !row.started ||
    row.revision !== definition.revision ||
    row.name !== definition.name
  )
    return "unknown";
  const start = JSON.parse(row.started);
  if (
    typeof start?.step !== "boolean" ||
    !Array.isArray(start.allowed) ||
    !start.allowed.includes(doc.source) ||
    !isDeepStrictEqual(
      start,
      startApproval(definition, row.version, start.allowed, start.step),
    )
  )
    return "unknown";
  if (source.kind === "website")
    return responseBody(
      source,
      doc,
      row.body.byteLength,
      definition.limits.attempts,
    )
      ? "response-body"
      : "unknown";

  // The other connectors encode UTF-8 strings, not arbitrary bytes.
  if (!Buffer.from(decoded).equals(row.body)) return "unknown";
  if (source.kind === "search") {
    const parsed =
      doc.kind === "page"
        ? projectionReceipt.safeParse(doc.receipt)
        : resultReceipt.safeParse(doc.receipt);
    const url = webUrl(doc.url);
    if (
      !parsed.success ||
      !url ||
      !searchQueries(definition, source).includes(parsed.data.query) ||
      source.exclude.some(
        (domain) =>
          url.hostname === domain || url.hostname.endsWith("." + domain),
      )
    )
      return "unknown";
    if ("requested" in parsed.data) {
      const { requested, attempt } = parsed.data;
      return source.read > 0 &&
        requested === doc.url &&
        attempt <= (source.account ? 1 : definition.limits.attempts) &&
        doc.text &&
        tidy(decoded) === doc.text
        ? "provider-projection"
        : "unknown";
    }
    if (doc.kind !== "result") return "unknown";
    const lead = {
      url: doc.url,
      title: doc.title,
      description: doc.text,
      published: doc.dated,
      query: parsed.data.query,
    };
    return JSON.stringify(lead) === decoded
      ? "reconstructed-record"
      : "unknown";
  }
  const item = JSON.parse(decoded);
  return item &&
    typeof item === "object" &&
    !Array.isArray(item) &&
    Object.keys(item).length &&
    JSON.stringify(item) === decoded &&
    recordedItem(source, doc, item)
    ? "reconstructed-record"
    : "unknown";
}

// Only the inspection route receives these annotations. Legacy receipts are
// not self-describing. An uncertain inference never changes the saved record.
export async function inspectCapture(
  db: Store | Queryable,
  id: number,
): Promise<DocumentInspection> {
  const hosted = "dialect" in db && db.dialect === "postgres";
  const row = await db.one<InspectionRow>(captureSql(hosted, true), id);
  if (!row) throw Error("Unknown document");
  const { version, revision, name, started, ...content } = row;
  const { saved, definition, decoded } = verify(content);
  let kind: Representation = "unknown";
  try {
    kind = representation(row, definition, saved.document, decoded);
  } catch {
    // A legacy start record or JSON projection can be incomplete.
  }
  return {
    ...saved.document,
    capture: {
      representation: kind,
      bytes: row.body.byteLength,
      previewShortened: decoded.length > saved.document.raw.length,
    },
  };
}
