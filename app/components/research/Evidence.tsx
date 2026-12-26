import { useEffect, useRef, type ReactNode } from "react";
import { BookOpen, FileText, X } from "lucide-react";
import type { EvidenceRef } from "../../../lib/research/passages";
import type { Packet, Saved } from "../../research/packet";
import styles from "./research.module.css";

export type Selection = {
  saved: Saved;
  citation?: EvidenceRef;
  opener: HTMLButtonElement;
};
export type OpenDocument = (selection: Selection) => void;

export function Original({
  saved,
  open,
  children,
}: {
  saved: Saved;
  open: OpenDocument;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={styles.link}
      onClick={(e) => open({ saved, opener: e.currentTarget })}
    >
      <FileText size={15} />
      {children}
    </button>
  );
}

export function Citation({
  packet,
  citation,
  open,
  children,
}: {
  packet: Packet;
  citation: EvidenceRef;
  open: OpenDocument;
  children: ReactNode;
}) {
  const saved = packet.originals.find(
    (o) =>
      String(o.document.id) === citation.documentId &&
      o.document.hash === citation.rawHash &&
      o.receipt === citation.receiptId,
  );
  if (!saved) return <span role="alert">Unknown · Original unavailable</span>;
  return (
    <button
      type="button"
      className={styles.link}
      data-citation={citation.claimId}
      onClick={(e) => open({ saved, citation, opener: e.currentTarget })}
    >
      <BookOpen size={15} />
      {children}
    </button>
  );
}

export function DocumentDialog({
  selection,
  dismiss,
}: {
  selection: Selection;
  dismiss: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { saved, citation, opener } = selection;
  const { document: doc } = saved;
  const points = Array.from(doc.raw);
  const span = citation?.locator;
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-labelledby="original-title"
      onClose={() => {
        dismiss();
        opener.focus();
      }}
    >
      <div className={styles.row}>
        <small>Original document · Fictional</small>
        <button type="button" onClick={() => dialog.current?.close()}>
          <X size={15} /> Close
        </button>
      </div>
      <h2 id="original-title">{doc.title}</h2>
      <p>{doc.url}</p>
      <pre>
        {span ? (
          <>
            {points.slice(0, span.start).join("")}
            <mark>{points.slice(span.start, span.end).join("")}</mark>
            {points.slice(span.end).join("")}
          </>
        ) : (
          doc.raw
        )}
      </pre>
      {span && (
        <small>
          Unicode code points [{span.start}, {span.end})
        </small>
      )}
      <dl>
        <dt>Event time</dt>
        <dd>{saved.event ?? "Unknown"}</dd>
        <dt>Source date</dt>
        <dd>{doc.dated ?? "Unknown"}</dd>
        <dt>Observation time</dt>
        <dd>{doc.observed}</dd>
        <dt>Source</dt>
        <dd>
          {doc.source} · Connector v{saved.connector}
        </dd>
        <dt>Receipt</dt>
        <dd>{saved.receipt}</dd>
        <dt>SHA-256</dt>
        <dd>{doc.hash}</dd>
      </dl>
    </dialog>
  );
}

type Props = { packet: Packet; open: OpenDocument };
export function Facts({ packet, open }: Props) {
  return packet.facts.map((fact) => {
    const { proposal, definition, verdict } = fact;
    return (
      <article key={fact.claimId} className={styles.item} data-fact={fact.key}>
        <div className={styles.row}>
          <h3>
            {definition.kind.replaceAll("_", " ")} · v{definition.revision}
          </h3>
          <strong data-status={verdict}>Verifier · {verdict}</strong>
        </div>
        <small>
          Reader v{fact.reader} · {proposal.state.replaceAll("_", " ")}
          {"polarity" in proposal && " · " + proposal.polarity} · Verifier v
          {fact.verifier} · {fact.reason.replaceAll("_", " ")}
        </small>
        {proposal.value ? (
          <div className={styles.fields}>
            {Object.entries(proposal.value)
              .filter(([name]) => name !== "kind")
              .map(([name, value]) => (
                <span key={name}>
                  <b>{name}</b> {value ?? "Unknown"}
                </span>
              ))}
          </div>
        ) : (
          <p>
            Unknown ·{" "}
            {"reason" in proposal && proposal.reason.replaceAll("_", " ")} in
            this document.
          </p>
        )}
        <div className={styles.actions}>
          {fact.citation && (
            <Citation {...{ packet, open }} citation={fact.citation}>
              Reader passage
            </Citation>
          )}
          {fact.verification && (
            <Citation {...{ packet, open }} citation={fact.verification}>
              Verifier passage
            </Citation>
          )}
          {!fact.citation && (
            <Original saved={packet.originals[1]} open={open}>
              Inspect source
            </Original>
          )}
        </div>
      </article>
    );
  });
}

export function Hypothesis({ packet, open }: Props) {
  const { title, support, counter, question } = packet.hypothesis;
  return (
    <>
      <small>Workflow hypothesis · Researcher v1 · Unconfirmed</small>
      <h3>{title}</h3>
      <div className={styles.pair}>
        {[support, counter].map((key) => {
          const fact = packet.facts.find(
            (f) => f.key === key && f.verdict === "supported",
          );
          const heading =
            key === support ? "Supporting evidence" : "Counterevidence";
          return (
            <div key={key} className={styles.quote}>
              <strong>{heading}</strong>
              {fact?.citation ? (
                <>
                  <p>“{fact.citation.excerpt}”</p>
                  <Citation {...{ packet, open }} citation={fact.citation}>
                    {heading} passage
                  </Citation>
                </>
              ) : (
                <p>Unknown · No verified passage</p>
              )}
            </div>
          );
        })}
      </div>
      <p>
        <b>Open question</b> · {question}
      </p>
    </>
  );
}
