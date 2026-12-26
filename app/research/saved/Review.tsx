"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { api, download } from "../../client";
import type { DocumentDetail, DocumentRow } from "../../../lib/ingest/plan";
import type { SavedPacket } from "./packet/route";
import styles from "./review.module.css";

const path = "/research/saved/packet";

export default function Review({ run, site }: { run: number; site: string }) {
  const [packet, setPacket] = useState<SavedPacket>();
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [doc, setDoc] = useState<DocumentRow>();
  const [audit, setAudit] = useState(false);
  useEffect(() => {
    let cancelled = false;
    api<SavedPacket>("read", { run, site }, path)
      .then((result) => {
        if (!cancelled) setPacket(result);
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [run, site]);

  async function save() {
    if (!packet || saving || !note.trim()) return;
    setSaving(true);
    setError("");
    try {
      setPacket(
        await api<SavedPacket>(
          "review",
          {
            run,
            site,
            epoch: packet.epoch,
            note,
            previous: packet.reviews.at(-1)?.id ?? 0,
          },
          path,
        ),
      );
      setNote("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save review.");
    } finally {
      setSaving(false);
    }
  }
  const gaps = packet?.coverage.filter((s) => s.status !== "complete").length;
  return (
    <main className={styles.review}>
      <div>
        <header className="line wrap">
          <Link href={{ pathname: "/ingest", query: { run } }}>
            ← Search results
          </Link>
          {packet && (
            <button className="push" onClick={() => setAudit(!audit)}>
              {audit ? "Back to review" : "Sources & history"}
            </button>
          )}
        </header>
        {!packet ? (
          error ? (
            <p role="alert">{error}</p>
          ) : (
            <p>Opening saved pages…</p>
          )
        ) : (
          <>
            <div className={styles.kicker}>
              {packet.pages.some((p) => p.origin === "fixture")
                ? "Fictional example · "
                : ""}
              Website review · Identity unverified
            </div>
            <h1>{packet.site}</h1>
            <p className={styles.question}>{packet.question}</p>
            {audit ? (
              <>
                <h2>
                  Search coverage · Run {run} · Plan v{packet.planRevision}
                </h2>
                {packet.coverage.map((s) => (
                  <section key={s.source}>
                    <b>
                      {s.source} · {s.status}
                    </b>{" "}
                    · Connector revision {s.connectorRevision ?? "unknown"}
                    <p>{s.scope.join(" · ")}</p>
                    <p>
                      {s.requests ?? "Unknown"} requests this attempt · Cost:{" "}
                      {s.usd == null ? "unknown" : "USD " + s.usd}
                      {s.credits != null && " · " + s.credits + " credits"}
                    </p>
                    {s.gap && <p>{s.gap}</p>}
                  </section>
                ))}
                <h2>Saved pages</h2>
                {packet.pages.map((page) => (
                  <button key={page.id} onClick={() => setDoc(page)}>
                    {page.title || page.url}
                  </button>
                ))}
                <h2>Review history</h2>
                {packet.reviews.length === 0 && (
                  <p>No review saved for this snapshot.</p>
                )}
                {packet.reviews.map((r) => (
                  <section key={r.id}>
                    {r.at}
                    <p>{r.note}</p>
                  </section>
                ))}
                {packet.priorReviews.length > 0 && (
                  <h2>Earlier snapshots · not applied to this review</h2>
                )}
                {packet.priorReviews.map((r) => (
                  <section key={r.id}>
                    {r.at}
                    <p>{r.note}</p>
                  </section>
                ))}
              </>
            ) : (
              <>
                <div className={styles.columns}>
                  {(["for", "against"] as const).map((stance) => {
                    const matches = packet.pages.flatMap((page) =>
                      page.mentions
                        .filter((m) => m.stance === stance)
                        .map((m) => ({ page, m })),
                    );
                    return (
                      <section key={stance}>
                        <h2>
                          {stance === "for"
                            ? "Possible support"
                            : "Contrary evidence"}
                        </h2>
                        {matches.length === 0 && (
                          <p>Unknown · no matching passage</p>
                        )}
                        {matches.map(({ page, m }, i) => (
                          <button
                            className={styles.quote}
                            key={i}
                            onClick={() => setDoc(page)}
                          >
                            “{m.excerpt}”<span>{page.title || page.url} →</span>
                          </button>
                        ))}
                      </section>
                    );
                  })}
                </div>
                <section>
                  <h2>Still unknown</h2>
                  <p>
                    Who operates this site and how the team works internally are
                    unverified.{" "}
                    {gaps
                      ? gaps +
                        " of " +
                        packet.coverage.length +
                        " sources incomplete."
                      : ""}
                  </p>
                </section>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void save();
                  }}
                >
                  <label htmlFor="note">What needs checking next?</label>
                  <p role="status">
                    {packet.reviews.length
                      ? "Latest review: " + packet.reviews.at(-1)?.note
                      : "Check the quoted pages before drawing a conclusion."}
                  </p>
                  <textarea
                    id="note"
                    disabled={saving}
                    maxLength={2000}
                    value={note}
                    rows={3}
                    placeholder="Record a question or correction…"
                    onChange={(e) => setNote(e.target.value)}
                  />
                  {error && <p role="alert">{error}</p>}
                  <div className="line wrap">
                    <button
                      type="submit"
                      className="primary"
                      disabled={saving || !note.trim()}
                    >
                      Save review
                    </button>
                    <button
                      type="button"
                      disabled={saving || !!note.trim()}
                      onClick={() => download("site-review.json", packet)}
                    >
                      Export packet
                    </button>
                    <span>Local only · Not submitted for evaluation</span>
                  </div>
                </form>
              </>
            )}
            {doc && <Original page={doc} close={() => setDoc(undefined)} />}
          </>
        )}
      </div>
    </main>
  );
}

function Original({ page, close }: { page: DocumentRow; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [detail, setDetail] = useState<DocumentDetail>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    let cancelled = false;
    api<DocumentDetail>("document", { id: page.id }, "/api/ingest")
      .then((row) => {
        if (cancelled) return;
        if (
          row.id !== page.id ||
          row.hash !== page.hash ||
          row.url !== page.url ||
          row.source !== page.source
        )
          throw Error();
        setDetail(row);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      node.close();
    };
  }, [page]);
  return (
    <dialog ref={dialog} aria-label="Saved page" onClose={close}>
      <button className="push" onClick={() => dialog.current?.close()}>
        Close
      </button>
      <h2>{page.title}</h2>
      <p>{page.url}</p>
      <p>
        Source date: {page.dated ?? "unknown"} {page.dateBasis} · Observed:{" "}
        {page.observed}
      </p>
      {failed ? (
        <p role="alert">
          Could not verify this saved page. Close and reopen to retry.
        </p>
      ) : detail ? (
        <>
          <pre>{detail.text}</pre>
          <small>
            {page.source} · SHA-256 {page.hash}
          </small>
          <pre>{JSON.stringify(detail.receipt, null, 2)}</pre>
        </>
      ) : (
        <p>Loading…</p>
      )}
    </dialog>
  );
}
