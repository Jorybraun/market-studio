"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { api, download } from "../../client";
import type { DocumentDetail, DocumentRow } from "../../../lib/ingest/plan";
import type { SavedPacket } from "./packet/route";
import styles from "./review.module.css";

type Quote = SavedPacket["evidence"][number];
type Span = Pick<Quote, "excerpt" | "locator">;
type Assessment = NonNullable<SavedPacket["reviews"][number]["assessment"]>;
const path = "/research/saved/packet";

export default function Review({ run, site }: { run: number; site: string }) {
  const [packet, setPacket] = useState<SavedPacket>();
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState("");
  const [checkError, setCheckError] = useState("");
  const [doc, setDoc] = useState<{ page: DocumentRow; quote?: Span }>();
  const [citation, setCitation] = useState("");
  const [verdict, setVerdict] = useState<Assessment["verdict"]>("unknown");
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

  async function check(citation: string) {
    if (!packet || saving || checking) return;
    setChecking(citation);
    setCheckError("");
    try {
      const result = await api<SavedPacket>(
        "check",
        { run, site, epoch: packet.epoch, citation },
        path,
      );
      setPacket({
        ...packet,
        checks: result.checks,
        verification: result.verification,
      });
    } catch {
      setCheckError(citation);
    } finally {
      setChecking("");
    }
  }
  async function save() {
    if (!packet || saving || checking || !note.trim()) return;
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
            assessment: citation ? { citation, verdict } : undefined,
            previous: packet.reviews.at(-1)?.id ?? 0,
          },
          path,
        ),
      );
      setNote("");
      setCitation("");
      setVerdict("unknown");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save review.");
    } finally {
      setSaving(false);
    }
  }
  const gaps = packet?.coverage.filter((s) => s.status !== "complete").length;
  const evidencePages = new Map(
    packet?.pages.map((page) => [page.id, page]) ?? [],
  );
  const captured = packet?.pages
    .map((page) => page.observed)
    .sort()
    .at(-1)
    ?.slice(0, 10);
  const counter = packet?.evidence.filter((q) => q.stance === "against") ?? [];
  const support = packet?.evidence.filter((q) => q.stance === "for") ?? [];
  const context = packet?.evidence.filter((q) => q.stance === "context") ?? [];
  const verified = packet?.checks.filter((c) => c.judgment).length ?? 0;
  function passage(quote: Quote) {
    const page = evidencePages.get(quote.document)!;
    const review = packet?.reviews.findLast(
      (r) => r.assessment?.citation === quote.id,
    );
    const result = packet?.checks.find((c) => c.citation === quote.id);
    return (
      <div key={quote.id}>
        <button
          id={"passage-" + quote.id}
          className={styles.quote}
          onClick={() => setDoc({ page, quote })}
        >
          “{quote.excerpt}”
          <span>
            {quote.category} · {page.observed.slice(0, 10)} · Open source →
          </span>
          {review && <b>Human review: {review.assessment?.verdict}</b>}
        </button>
        {result ? (
          <p aria-live="polite">
            {result.step && result.judgment ? (
              <>
                <b>Actor:</b> {result.step.actor} · <b>Action:</b>{" "}
                {result.step.action}
                <br />
                Second model:{" "}
                {result.judgment.verdict === "supported"
                  ? "supported by the passage"
                  : result.judgment.verdict === "contradicted"
                    ? "contradicted by nearby text"
                    : "not enough context"}
                .
                {result.judgment.verdict === "contradicted" && (
                  <button
                    type="button"
                    className={styles.check}
                    onClick={() =>
                      setDoc({
                        page,
                        quote: result.judgment?.passage ?? undefined,
                      })
                    }
                  >
                    “{result.judgment.passage.excerpt}” · Open source →
                  </button>
                )}
              </>
            ) : (
              "No clear actor and action. No second check ran."
            )}
          </p>
        ) : (
          packet?.canCheck &&
          (packet.oversized.includes(quote.id) ? (
            <p>Too long for a local check. Review this passage manually.</p>
          ) : (
            <button
              type="button"
              className={styles.check}
              disabled={saving || !!checking}
              aria-describedby={"passage-" + quote.id}
              onClick={() => void check(quote.id)}
            >
              {checking === quote.id
                ? "Checking locally…"
                : "Check workflow step"}
            </button>
          ))
        )}
        {checkError === quote.id && (
          <p role="alert">Check unavailable. Retry or reload the latest run.</p>
        )}
      </div>
    );
  }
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
                ? "Fictional test evidence"
                : `Captured public evidence${captured ? ` · ${captured}` : ""}`}
              {" · "}Identity unverified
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
                  <button key={page.id} onClick={() => setDoc({ page })}>
                    {page.title || page.url}
                  </button>
                ))}
                {!!packet.checks.length && <h2>Local passage checks</h2>}
                {packet.checks.map((c) => (
                  <section key={c.citation}>
                    <b>
                      {c.judgment?.verdict ?? "No clear step"} · {c.at}
                    </b>
                    <p>
                      {
                        packet.evidence.find((q) => q.id === c.citation)
                          ?.excerpt
                      }
                    </p>
                    <span>
                      Workflow step v{c.definitionRevision} · Reader{" "}
                      {c.reader.split(":")[1].slice(0, 12)}
                      {c.verifier &&
                        " · Verifier " + c.verifier.split(":")[1].slice(0, 12)}
                    </span>
                  </section>
                ))}
                <h2>Review history</h2>
                {packet.reviews.length === 0 && (
                  <p>No review saved for this snapshot.</p>
                )}
                {packet.reviews.map((r) => (
                  <section key={r.id}>
                    {r.at} {r.assessment && <b> · {r.assessment.verdict}</b>}
                    <p>{r.note}</p>
                  </section>
                ))}
                {packet.priorReviews.length > 0 && (
                  <h2>Earlier snapshots · not applied to this review</h2>
                )}
                {packet.priorReviews.map((r) => (
                  <section key={r.id}>
                    {r.at} {r.assessment && <b> · {r.assessment.verdict}</b>}
                    <p>{r.note}</p>
                  </section>
                ))}
              </>
            ) : (
              <>
                <section className={styles.decision}>
                  <h2>
                    {counter.length
                      ? "Check the contrary evidence"
                      : support.length
                        ? "Check how the work is done"
                        : "Insufficient evidence"}
                  </h2>
                  <p>{packet.nextCheck}</p>
                  {packet.reviewQuestion && (
                    <p>
                      <b>Review question</b> · {packet.reviewQuestion}
                    </p>
                  )}
                  <span>
                    {verified
                      ? `Second model checked ${verified} of ${packet.evidence.length} passages for wording, not actual practice.`
                      : "Saved text checked · Claims not independently verified"}
                  </span>
                </section>
                {context.length > 0 && (
                  <section>
                    <h2>Workflow context</h2>
                    {context.map(passage)}
                  </section>
                )}
                <div className={styles.columns}>
                  <section>
                    <h2>Matching passages</h2>
                    {support.length ? (
                      support.map(passage)
                    ) : (
                      <p>No supporting clue matched the saved pages.</p>
                    )}
                  </section>
                  <section>
                    <h2>Contrary evidence</h2>
                    {counter.length ? (
                      counter.map(passage)
                    ) : (
                      <p>
                        No contrary clue matched. This does not rule out other
                        explanations.
                      </p>
                    )}
                  </section>
                </div>
                <section>
                  <h2>Still unknown</h2>
                  <p>
                    These matches do not establish manual effort, cost, errors
                    or buying intent.
                  </p>
                  <p>
                    {packet.identityChecks.length
                      ? "Check the printed registration numbers against the register:"
                      : "Confirm which legal entity operates this site."}
                  </p>
                  {packet.identityChecks.map((c) => (
                    <button
                      key={c.document + ":" + c.number}
                      onClick={() =>
                        setDoc({ page: evidencePages.get(c.document)! })
                      }
                    >
                      {c.number} · unverified →
                    </button>
                  ))}
                  {!!gaps && (
                    <p>
                      {gaps} of {packet.coverage.length} sources incomplete:{" "}
                      {packet.coverage
                        .filter((s) => s.status !== "complete")
                        .map((s) => s.source + " (" + s.status + ")")
                        .join(", ")}
                      .
                    </p>
                  )}
                </section>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void save();
                  }}
                >
                  {packet.evidence.length > 0 && (
                    <div className={styles.assessment}>
                      <label>
                        Review a passage
                        <select
                          disabled={saving}
                          value={citation}
                          onChange={(e) => {
                            setCitation(e.target.value);
                            setVerdict("unknown");
                          }}
                        >
                          <option value="">General note</option>
                          {packet.evidence.map((q, i) => (
                            <option key={q.id} value={q.id}>
                              {i + 1}. {q.excerpt.slice(0, 90)}
                            </option>
                          ))}
                        </select>
                      </label>
                      {citation && (
                        <>
                          <p>
                            {
                              packet.evidence.find((q) => q.id === citation)
                                ?.excerpt
                            }
                          </p>
                          <label>
                            Does it support the market question?
                            <select
                              disabled={saving}
                              value={verdict}
                              onChange={(e) =>
                                setVerdict(
                                  e.target.value as Assessment["verdict"],
                                )
                              }
                            >
                              <option value="unknown">Unknown</option>
                              <option value="supported">Supported</option>
                              <option value="contradicted">Contradicted</option>
                            </select>
                          </label>
                        </>
                      )}
                    </div>
                  )}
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
                      disabled={saving || !!checking || !note.trim()}
                    >
                      Save review
                    </button>
                    <button
                      type="button"
                      disabled={
                        saving || !!checking || !!note.trim() || !!citation
                      }
                      onClick={() => download("site-review.json", packet)}
                    >
                      Export packet
                    </button>
                    <span>Local only · Not submitted for evaluation</span>
                  </div>
                </form>
              </>
            )}
            {doc && <Original {...doc} close={() => setDoc(undefined)} />}
          </>
        )}
      </div>
    </main>
  );
}

function Original({
  page,
  quote,
  close,
}: {
  page: DocumentRow;
  quote?: Span;
  close: () => void;
}) {
  const mark = useRef<HTMLElement>(null);
  const [parts, setParts] = useState<string[]>();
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
        if (quote) {
          const points = Array.from(row.text);
          const { start, end } = quote.locator;
          if (points.slice(start, end).join("") !== quote.excerpt)
            throw Error();
          setParts([
            points.slice(0, start).join(""),
            points.slice(end).join(""),
          ]);
        }
        setDetail(row);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      node.close();
    };
  }, [page, quote]);
  useEffect(() => {
    mark.current?.scrollIntoView({ block: "center" });
  }, [parts]);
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
          <pre>
            {parts && quote ? (
              <>
                {parts[0]}
                <mark ref={mark}>{quote.excerpt}</mark>
                {parts[1]}
              </>
            ) : (
              detail.text
            )}
          </pre>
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
