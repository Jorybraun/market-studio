import { createHash } from "node:crypto";
import type { DocumentDetail, SourceStatus } from "../ingest/plan";
import { instant, passageSchema, type Passage } from "./facts";

// The caller supplies immutable corpus metadata. DocumentDetail.raw is a
// preview, so the corpus must verify the original bytes before authorizing use.
export type EvidenceSnapshot = {
  document: DocumentDetail;
  run: number;
  receiptId: string;
  sourceRevision: number;
  connectorRevision: number;
  normalizationVersion: number;
  textHash: string;
  coverage: SourceStatus;
  permitted: boolean;
};

export function sha256(text: string) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function provenance(snapshot: EvidenceSnapshot) {
  const {
    document,
    run,
    receiptId,
    sourceRevision,
    connectorRevision,
    normalizationVersion,
    textHash,
    coverage,
  } = snapshot;
  return {
    documentId: String(document.id),
    rawHash: document.hash,
    textHash,
    normalizationVersion,
    run,
    sourceRevision,
    connectorRevision,
    receiptId,
    coverage,
    source: document.source,
    url: document.url,
    kind: document.kind,
    publisher: document.publisher,
    origin: document.origin,
    observedAt: document.observed,
    dated: document.dated,
    dateBasis: document.dateBasis,
  };
}

export type EvidenceRef = ReturnType<typeof provenance> &
  Passage & { claimId: string };

export function snapshotIssue(snapshot: EvidenceSnapshot, cutoffAt: string) {
  const { document: doc, coverage } = snapshot;
  if (
    snapshot.permitted !== true ||
    ["failed", "not allowed", "disconnected"].includes(coverage)
  )
    return "source_unavailable";
  if (!doc.text?.trim() || doc.receipt == null || !snapshot.receiptId?.trim())
    return "unavailable";
  if (
    !instant.safeParse(cutoffAt).success ||
    !instant.safeParse(doc.observed).success
  )
    return "invalid_time";
  if (doc.observed > cutoffAt) return "late";
  if (
    doc.dated &&
    (!Number.isFinite(Date.parse(doc.dated)) ||
      Date.parse(doc.dated) > Date.parse(cutoffAt))
  )
    return "invalid_time";
  const revisions = [
    doc.id,
    snapshot.run,
    snapshot.sourceRevision,
    snapshot.connectorRevision,
    snapshot.normalizationVersion,
  ];
  if (
    revisions.some((n) => !Number.isSafeInteger(n) || n < 1) ||
    !/^[a-f0-9]{64}$/.test(doc.hash) ||
    sha256(doc.text) !== snapshot.textHash
  )
    return "snapshot_mismatch";
  return null;
}

// Models copy text reliably but miscount offsets. A quote found exactly once
// has one possible position; a repeated or missing quote stays as cited.
export function locatePassage(text: string, passage: Passage): Passage {
  const { excerpt } = passage;
  const index = text.indexOf(excerpt);
  if (!excerpt || index < 0 || text.indexOf(excerpt, index + 1) >= 0)
    return passage;
  const start = Array.from(text.slice(0, index)).length;
  return {
    excerpt,
    locator: { start, end: start + Array.from(excerpt).length },
  };
}

export function resolvePassage(
  snapshot: EvidenceSnapshot,
  cutoffAt: string,
  claimId: string,
  proposal: Passage,
) {
  const issue = snapshotIssue(snapshot, cutoffAt);
  if (issue) return { status: "unknown", code: issue } as const;
  const parsed = passageSchema.safeParse(proposal);
  if (!parsed.success)
    return { status: "unknown", code: "invalid_span" } as const;
  const { start, end } = parsed.data.locator;
  const points = Array.from(snapshot.document.text);
  if (start >= end || end > points.length)
    return { status: "unknown", code: "invalid_span" } as const;
  if (points.slice(start, end).join("") !== parsed.data.excerpt)
    return { status: "unknown", code: "quote_mismatch" } as const;
  const ref: EvidenceRef = { ...provenance(snapshot), claimId, ...parsed.data };
  return { status: "resolved", ref } as const;
}
