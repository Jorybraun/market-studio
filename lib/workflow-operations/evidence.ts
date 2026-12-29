import { readCapture } from "../ingest/capture-reader";
import type { ReadSource } from "../enrichment";
import type { HostedIngest } from "../ingest/hosted-store";
import type { Ingest } from "../ingest/store";
import { connectorRevisions } from "../registry/capture";
import { sha256, type EvidenceSnapshot } from "../research/passages";

type EvidenceIngest = Ingest | HostedIngest;

async function connectorMap(ingest: EvidenceIngest, run: number) {
  if ("db" in ingest.s) return connectorRevisions(ingest.s, run);
  const start = await ingest.s.one<{ detail: string }>(
    "select detail from ingest_journal where run=? and label='Run started' order by id limit 1",
    run,
  );
  return start ? (JSON.parse(start.detail).connectors ?? {}) : {};
}

// Load a saved document only after its stored bytes and text match their hashes.
export async function savedEvidence(
  ingest: EvidenceIngest,
  id: number,
): Promise<EvidenceSnapshot> {
  const saved = await readCapture(ingest.s, id);
  if (!saved) throw Error("Missing or altered saved evidence: " + id);
  const { run, document } = saved;
  const branch = (await ingest.branches(run)).find(
    (b) => b.source === document.source,
  );
  const connectorRevision = (await connectorMap(ingest, run))[document.source];
  if (!branch || !connectorRevision)
    throw Error("No source grant for evidence");
  return {
    document,
    run,
    receiptId: sha256(JSON.stringify(document.receipt)),
    sourceRevision: saved.sourceRevision,
    connectorRevision,
    normalizationVersion: 1,
    textHash: saved.textHash,
    coverage: branch.state.status,
    permitted: branch.state.status !== "not allowed",
  };
}

// Project documents already saved for this company. This makes no request, and
// having no linked document never proves that a source has nothing.
export function savedReader(
  ingest: EvidenceIngest,
  documents: number[],
): ReadSource {
  return async ({ scope: { member, source }, cursor }) => {
    const saved = (
      await Promise.all(documents.map((id) => savedEvidence(ingest, id)))
    ).filter((s) => s.permitted && s.document.source === source.sourceId);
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
