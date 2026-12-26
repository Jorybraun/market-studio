import { createHash } from "node:crypto";
import { z } from "zod";
import { webUrl, type DocumentDetail } from "../ingest/plan";
import {
  grant,
  id,
  instant,
  positive,
  type Evidence,
  type Grant,
  type Page,
  type Coverage,
} from "./contracts";

export function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

const date = z.union([instant, z.iso.date()]);
const text = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .transform((v) => v.replace(/\s+/g, " "));
const businessText = text.refine(
  (v) => !/@|(?:\+?\d[\s().-]*){7,}|https?:|mailto:|tel:/i.test(v),
);
const searchReceipt = z.object({
  query: z.string().optional(),
  unread: z.string().optional(),
});
const metadata = z.object({
  id: positive,
  source: id,
  kind: z.enum(["record", "page", "result"]),
  url: z
    .string()
    .max(2048)
    .refine((v) => !!webUrl(v)),
  publisher: text,
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  origin: z.enum(["fixture", "live"]),
  dated: date.nullable(),
  dateBasis: text.nullable(),
  observed: instant,
});

const profile = z.object({
  company_number: id,
  company_name: text,
  company_status: text.optional(),
  sic_codes: z.array(id).max(50).optional(),
  date_of_creation: date.optional(),
});
const filing = z.object({
  company_number: id,
  transaction_id: id,
  type: id,
  date: date,
});
const job = z.object({
  postingId: id,
  title: businessText,
  team: businessText.optional(),
  location: businessText.optional(),
  postedAt: date.optional(),
  closedAt: date.optional(),
});
const role = z.strictObject({
  title: businessText,
  team: businessText.optional(),
});

export function roleItemKey(urlHash: string, fields: z.infer<typeof role>) {
  return "role:" + digest([urlHash, fields.title, fields.team]);
}

function record(doc: DocumentDetail) {
  if (doc.kind !== "record" || doc.raw.length > 200000)
    throw Error("Expected bounded record");
  return z.record(z.string(), z.unknown()).parse(JSON.parse(doc.raw));
}

function projection(doc: DocumentDetail, permission: Grant) {
  const { member, source } = permission.scope;
  const family = source.family;
  if (family === "profile" || family === "filing") {
    const fields = (family === "profile" ? profile : filing).parse(record(doc));
    if (member.namespace !== "GB" || fields.company_number !== member.number)
      throw Error("Registry subject mismatch");
    if ("transaction_id" in fields)
      return {
        itemKey: fields.transaction_id,
        value: {
          type: "filing" as const,
          filingType: fields.type,
          filed: fields.date,
        },
      };
    return {
      itemKey: member.number,
      value: {
        type: "profile" as const,
        name: fields.company_name,
        status: fields.company_status,
        sic: fields.sic_codes?.sort(),
        incorporated: fields.date_of_creation,
      },
    };
  }

  if (family === "role") {
    // Only a pre-filtered public role record can enter this field. Never
    // forward a person's name, contact, profile URL, title metadata or prose.
    const fields = role.parse(record(doc));
    return {
      itemKey: roleItemKey(digest(doc.url), fields),
      value: { type: "role" as const, ...fields },
    };
  }

  if (source.kind === "monid") {
    const row = record(doc);
    if (family === "jobs") {
      const fields = job.parse({
        postingId: row.postingId ?? row.jobId ?? row.job_id ?? row.id,
        title: row.title ?? row.jobTitle,
        team: row.team,
        location: row.location,
        postedAt: row.postedAt ?? row.posted_at,
        closedAt: row.closedAt ?? row.closed_at,
      });
      return {
        itemKey: fields.postingId,
        value: { type: "job" as const, ...fields },
      };
    }
    return {
      itemKey: id.parse(
        row.id ?? row.postId ?? row.companyId ?? digest(doc.url),
      ),
      value: {
        type: family,
        title: text.parse(doc.title),
        contentHash: digest(doc.text.trim().replace(/\s+/g, " ")),
      },
    };
  }

  if (doc.kind !== "page" || !doc.text.trim()) throw Error("Unread page");
  const title = text.parse(doc.title);
  if (family === "news")
    return {
      itemKey: doc.url,
      value: { type: "news" as const, headline: title, publishedAt: doc.dated },
    };
  if (family === "jobs")
    return {
      itemKey: doc.url,
      value: { type: "job" as const, postingId: doc.url, title },
    };
  return {
    itemKey: doc.url,
    value: {
      type: family,
      title,
      contentHash: digest(doc.text.trim().replace(/\s+/g, " ")),
    },
  };
}

// Input is an approved source page. All returned values are fresh projections,
// never a copy of the ingestion payload, raw receipt or untrusted snippet.
export function mapDocument(item: Evidence, approved: Grant, now: number) {
  const permission = grant.parse(approved);
  if (!Number.isFinite(now) || Date.parse(permission.expiresAt) <= now)
    throw Error("Expired permission");
  const { member, source } = permission.scope;
  const doc = item.document;
  const meta = metadata.parse(doc);
  if (meta.source !== source.sourceId || member.accountId !== item.accountId)
    throw Error("Unresolved source or subject");
  const receipt =
    source.kind === "search" ? searchReceipt.parse(doc.receipt) : null;
  if (receipt?.query !== undefined && receipt.query !== permission.query)
    throw Error("Unapproved search query");
  const observed = Date.parse(meta.observed);
  const expires = observed + permission.retentionDays * 86400000;
  if (observed > now || expires <= now) throw Error("Outside retention window");
  const isRole = source.family === "role";
  const reference = {
    documentId: meta.id,
    hash: meta.hash,
    origin: meta.origin,
    url: isRole ? null : meta.url,
    publisher: isRole ? new URL(meta.url).hostname : meta.publisher,
    dated: meta.dated,
    dateBasis: isRole ? null : meta.dateBasis,
    observed: meta.observed,
    expiresAt: new Date(expires).toISOString(),
  };
  if (doc.kind === "result" || receipt?.unread !== undefined)
    return { state: "discovery" as const, ...reference };
  const projected = projection(doc, permission);
  const value = projected.value;
  let eventAt = date.nullish().parse(item.eventAt);
  if ("filed" in value) eventAt ??= value.filed;
  if ("postedAt" in value) eventAt ??= value.postedAt;
  return {
    state: "observed" as const,
    ...reference,
    field: source.family,
    fieldRevision: 1,
    locator: isRole ? "record.title" : id.parse(item.locator ?? doc.kind),
    eventAt: eventAt ?? null,
    ...projected,
  };
}

export function mapCoverage(
  page: Pick<Page, "status" | "exhausted" | "next">,
  gap: boolean,
  canContinue: boolean,
): Coverage {
  switch (page.status) {
    case "disconnected":
    case "not allowed":
    case "failed":
    case "limited":
      return page.status;
    case "complete":
      return page.exhausted && page.next === null && !gap
        ? "complete"
        : "limited";
    case "open":
      return !page.exhausted && !!page.next && canContinue ? "open" : "limited";
    default:
      return "failed";
  }
}
