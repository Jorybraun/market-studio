import { createHash } from "node:crypto";
import type { ReadSource } from "../enrichment";
import type { Ingest } from "../ingest/store";
import { connectorRevisions } from "../registry/capture";
import { sha256, type EvidenceSnapshot } from "../research/passages";

// Load a saved document only after its stored bytes and text match their hashes.
export function savedEvidence(ingest: Ingest, id: number): EvidenceSnapshot {
  const row = ingest.s.one<{
    run: number;
    text: string;
    textHash: string;
    hash: string;
    body: Uint8Array;
  }>(
    "select d.run,d.text,d.text_hash textHash,d.raw hash,b.body from ingest_documents d join ingest_blobs b on b.hash=d.raw where d.id=?",
    id,
  );
  if (
    !row ||
    sha256(row.text) !== row.textHash ||
    createHash("sha256").update(row.body).digest("hex") !== row.hash
  )
    throw Error("Missing or altered saved evidence: " + id);
  const document = ingest.detail(id);
  const { version } = ingest.run(row.run);
  const branch = ingest
    .branches(row.run)
    .find((b) => b.source === document.source);
  const connectorRevision = connectorRevisions(ingest.s, row.run)[
    document.source
  ];
  if (!branch || !connectorRevision)
    throw Error("No source grant for evidence");
  return {
    document,
    run: row.run,
    receiptId: sha256(JSON.stringify(document.receipt)),
    sourceRevision: ingest.version(version).revision,
    connectorRevision,
    normalizationVersion: 1,
    textHash: row.textHash,
    coverage: branch.state.status,
    permitted: branch.state.status !== "not allowed",
  };
}

// Project documents already saved for this company. This makes no request, and
// having no linked document never proves that a source has nothing.
export function savedReader(ingest: Ingest, documents: number[]): ReadSource {
  return async ({ scope: { member, source }, cursor }) => {
    const saved = documents
      .map((id) => savedEvidence(ingest, id))
      .filter((s) => s.permitted && s.document.source === source.sourceId);
    const offset = Number(cursor ?? 0);
    const page = saved.slice(offset, offset + source.pageSize);
    const next = offset + page.length;
    const more = next < saved.length;
    const finished =
      saved.length > 0 && saved.every((s) => s.coverage === "complete");
    return {
      sourceRun: "saved:" + (saved[0]?.run ?? "none"),
      status: more ? "open" : finished ? "complete" : "limited",
      exhausted: !more,
      next: more ? String(next) : null,
      requests: 0,
      costMicros: 0,
      items: page.map(({ document }) => {
        const { receipt, kind, raw } = document;
        return {
          accountId: member.accountId,
          document: {
            ...document,
            raw: kind === "record" ? raw : "",
            // The operator approved the search when these pages were collected.
            receipt:
              receipt && typeof receipt === "object"
                ? { ...receipt, query: undefined }
                : receipt,
          },
        };
      }),
    };
  };
}
