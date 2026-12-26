import { plan, type Company, type Plan } from "../ingest/plan";
import type { Store } from "../store";
import { append } from "./history";
import { observe, type Citation } from "./identity";

export function binding(store: Store, run: number) {
  const row = store.one<{ version: number; config: string; created: string }>(
    "select r.version,v.config,r.created from ingest_runs r join ingest_versions v on v.id=r.version where r.id=?",
    run,
  );
  if (!row) throw Error("Unknown run");
  return {
    version: row.version,
    created: row.created,
    config: plan.parse(JSON.parse(row.config)),
  };
}

type Subject = Omit<Company, "observed" | "document" | "url">;
type Document = Omit<Citation, "receipt" | "version" | "connectorRevision"> & {
  receipt: string;
  title: string;
  publisher: string;
};

export function connectorRevisions(
  store: Store,
  run: number,
): Record<string, number> {
  const start = store.one<{ detail: string }>(
    "select detail from ingest_journal where run=? and label='Run started' order by id limit 1",
    run,
  );
  return start ? (JSON.parse(start.detail).connectors ?? {}) : {};
}

// Include documents with no extracted company number.
export function captureDocuments(
  store: Store,
  run: number,
  version: number,
  config: Plan,
  at: string,
) {
  const revisions = connectorRevisions(store, run);
  const documents = store.many<Document>(
    `
    select d.id,d.run,d.source,d.kind,d.url,d.title,d.publisher,d.dated,d.basis dateBasis,
      d.observed,d.raw hash,d.text_hash textHash,d.origin,d.receipt
    from ingest_documents d where d.run=? and d.observed<=? and not exists (
      select 1 from registry_entries e where e.document=d.id and e.kind='observation'
    ) order by d.id`,
    run,
    at,
  );
  for (const { publisher, title, ...doc } of documents) {
    const source = config.sources.find((s) => s.id === doc.source);
    if (!source) throw Error("Document outside source plan");
    const citation: Citation = {
      ...doc,
      version,
      receipt: JSON.parse(doc.receipt),
      connectorRevision: Object.hasOwn(revisions, doc.source)
        ? revisions[doc.source]
        : null,
    };
    const subjects = store.many<Subject>(
      "select number,name,basis,status,sic,region,excerpt from ingest_companies where document=? order by id",
      doc.id,
    );
    if (!subjects.length)
      subjects.push({
        name: source.kind === "registry" ? title : publisher || title,
        number: "",
        status: "",
        sic: "",
        region: "",
        excerpt: title,
        basis: source.kind === "registry" ? "register" : "number on page",
      });
    for (const subject of subjects) {
      const company: Company = {
        ...subject,
        document: doc.id,
        url: doc.url,
        observed: doc.observed,
      };
      const trusted =
        subject.basis !== "register" ||
        (source.kind === "registry" &&
          doc.kind === "record" &&
          subjects.length === 1);
      const row = observe(company, at, citation, trusted);
      append(store, "observation", { id: row.id, at, value: row }, run, doc.id);
    }
  }
}
