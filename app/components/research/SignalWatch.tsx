import { useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  Check,
  FlaskConical,
  Pause,
  Play,
  RotateCw,
  X,
} from "lucide-react";
import type {
  OutboundCommand,
  WatchCommand,
  WatchEmployer,
  WatchSnapshot,
} from "../../../lib/ingest/watch";
import { api } from "../../client";
import { postingTarget } from "./RunEmployers";
import "./signal-watch.css";

type Item = WatchSnapshot["signals"][number];
type Draft = Pick<
  Extract<WatchCommand, { op: "feedback" }>,
  "note" | "outcome"
>;
type Send = (
  command: Exclude<WatchCommand, { op: "watch" }> | OutboundCommand,
) => void;
function request<T>(sandbox: boolean, command: WatchCommand | OutboundCommand) {
  if (sandbox) return api<T>("sandbox", { command }, "/api/ingest");
  const { op, ...payload } = command;
  return api<T>(op, payload, "/api/ingest");
}
const stamp = (at: string) => at.slice(0, 19).replace("T", " ") + " UTC";
const stages = { mandate: "Mandate", service: "Service", hiring: "Hiring" };
const stage = (s: Item) =>
  s.outbound?.result
    ? "Simulated"
    : s.outbound?.review
      ? "Outbound " + s.outbound.review.value.choice
      : s.outbound && s.feedback?.value.outcome === "supported"
        ? "Review outbound"
        : (s.feedback?.value.outcome ??
          s.decision?.value.choice ??
          "needs review");

function Proposal({
  item,
  send,
  busy,
}: {
  item: Item;
  send: Send;
  busy: boolean;
}) {
  const { proposal, review, result } = item.outbound!;
  if (!proposal) return null;
  const signal = item.id;
  const blocked =
    item.decision?.value.choice === "dismissed" ||
    (item.feedback && item.feedback.value.outcome !== "supported");
  return (
    <section className="watch-proposal">
      <div className="eyebrow">
        Outbound proposal · v{proposal.value.revision}
      </div>
      <p>{proposal.value.message}</p>
      <small>
        Source · {item.event.url} · SHA-256{" "}
        {proposal.value.evidence.slice(0, 12)}…
      </small>
      {blocked ? (
        <p>Closed · research did not support this proposal.</p>
      ) : !item.feedback ? (
        <p>Locked until you approve research and record a supported finding.</p>
      ) : !review ? (
        <>
          <p>
            Research approval does not approve outbound. Your decision is final
            for this example.
          </p>
          <div className="line wrap">
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                send({ op: "reviewOutbound", signal, choice: "approved" })
              }
            >
              Approve simulation
            </button>
            <button
              disabled={busy}
              onClick={() =>
                send({ op: "reviewOutbound", signal, choice: "rejected" })
              }
            >
              Reject proposal
            </button>
          </div>
        </>
      ) : (
        <>
          <p>
            <strong>Outbound {review.value.choice}</strong> ·{" "}
            {review.value.operator} · {stamp(review.at)}
          </p>
          {result ? (
            <div className="watch-result">
              <strong>Simulated outcome · {result.value.outcome}</strong>
              <small>Nothing sent · {stamp(result.at)}</small>
            </div>
          ) : (
            review.value.choice === "approved" && (
              <button
                className="primary"
                disabled={busy}
                onClick={() => send({ op: "simulate", signal })}
              >
                Run simulation
              </button>
            )
          )}
        </>
      )}
    </section>
  );
}

function SavedPosting({ signal }: { signal: string }) {
  const [result, setResult] = useState<WatchEmployer>();
  const [attempt, retry] = useState(0);
  const [allowed, setAllowed] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const value = await api<WatchEmployer>(
          "watchEmployer",
          { signal },
          "/api/ingest",
        );
        if (cancelled) return;
        setResult(value);
        if (
          value.read?.status === "running" ||
          value.read?.status === "stepping"
        )
          timer = setTimeout(check, 1000);
      } catch {
        if (!cancelled)
          setResult({ hold: "Could not verify the saved receipt." });
      }
    }
    void check();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [signal, attempt]);
  function recheck() {
    setAllowed(false);
    setError("");
    setResult(undefined);
    retry((n) => n + 1);
  }
  async function run(url: string) {
    setStarting(true);
    setError("");
    try {
      await api(
        "watchRead",
        { signal, url, allowed: ["posting"] },
        "/api/ingest",
      );
      recheck();
    } catch (e) {
      setAllowed(false);
      setError(
        e instanceof Error
          ? e.message
          : "Recheck the saved posting before retrying.",
      );
    } finally {
      setStarting(false);
    }
  }
  if (!result) return <small role="status">Checking saved postings…</small>;
  const { posting, pending, read } = result;
  return (
    <section className="watch-proposal" aria-label="Saved employer review">
      {posting ? (
        <>
          <div className="eyebrow">
            {posting.origin === "fixture" ? "Fixture only" : "Saved posting"} ·{" "}
            {posting.decision}
          </div>
          <p>
            <b>{posting.title}</b> · {posting.reason}
          </p>
          <a
            href={`/ingest?run=${posting.run}${postingTarget(posting)}`}
            target="_blank"
            rel="noopener"
          >
            Review employer · Run #{posting.run} · v{posting.revision} · Receipt
            #{posting.document} ↗
          </a>
          <small>
            Check the employer, hiring owner and agency permission before any
            approach. No approval carries over.
          </small>
        </>
      ) : (
        <>
          <b>Evidence hold</b>
          <p>{result.hold}</p>
          {pending && (
            <div className="watch-grant">
              <div className="eyebrow">
                {pending.fixture ? "Fixture only · " : ""}Pending evidence read
              </div>
              <strong>{pending.url}</strong>
              <small>
                PIPEY hiring · Save one page and check robots.txt. No redirects,
                linked pages, paid calls or contact.
              </small>
              <label className="grant">
                <input
                  type="checkbox"
                  checked={allowed}
                  disabled={starting}
                  onChange={(e) => setAllowed(e.target.checked)}
                />
                Allow this page once
              </label>
              <button
                className="primary"
                disabled={!allowed || starting}
                onClick={() => run(pending.url)}
              >
                {starting ? "Starting…" : "Run evidence read"}
              </button>
              {error && <small role="alert">{error}</small>}
            </div>
          )}
          {read && (
            <p role="status">
              <a
                href={`/ingest?run=${read.run}`}
                target="_blank"
                rel="noopener"
              >
                Evidence run #{read.run} · {read.status} ↗
              </a>
            </p>
          )}
          <button disabled={starting} onClick={recheck}>
            Recheck saved postings
          </button>
        </>
      )}
    </section>
  );
}

function Evidence({
  item,
  draft,
  edit,
  send,
  busy,
  focus,
}: {
  item: Item;
  draft?: Draft;
  edit: (draft: Draft) => void;
  send: Send;
  busy: boolean;
  focus?: () => void;
}) {
  const { event, decision, feedback, id } = item;
  const { note = "", outcome = "inconclusive" } = draft ?? {};
  return (
    <article className="watch-evidence">
      <div className="line wrap">
        <span className="eyebrow">
          {stages[event.kind]} · {item.accountId}
        </span>
        {focus && (
          <button className="quiet push" onClick={focus}>
            Company history
          </button>
        )}
      </div>
      <h2>{event.name}</h2>
      <div className="line wrap">
        Event {event.date} <small>Observed {stamp(item.at)}</small>
      </div>
      <blockquote>{event.quote}</blockquote>
      <small>{event.url}</small>
      <details>
        <summary>Saved source row · SHA-256</summary>
        <code>{item.raw}</code>
        <small>{item.hash}</small>
        <p>Matched by the supplied GB number, not independently verified.</p>
      </details>
      {!item.outbound &&
        event.kind === "hiring" &&
        decision?.value.choice !== "dismissed" &&
        (!feedback || feedback.value.outcome === "supported") && (
          <SavedPosting signal={id} />
        )}
      <div className="watch-action">
        <div className="eyebrow">Research action · v{item.revision}</div>
        <h3>{item.action}</h3>
        {!decision ? (
          <>
            <p>Approval records a manual check only. Nothing is sent.</p>
            <div className="line wrap">
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  send({ op: "decide", signal: id, choice: "approved" })
                }
              >
                <Check size={15} /> Approve research
              </button>
              <button
                disabled={busy}
                onClick={() =>
                  send({ op: "decide", signal: id, choice: "dismissed" })
                }
              >
                Dismiss
              </button>
            </div>
          </>
        ) : (
          <small>
            {decision.value.operator} {decision.value.choice} ·{" "}
            {stamp(decision.at)}
          </small>
        )}
      </div>
      {feedback ? (
        <section>
          <strong>Outcome · {feedback.value.outcome}</strong>
          <p>{feedback.value.note}</p>
          <small>
            {feedback.value.operator} · {stamp(feedback.at)}
          </small>
        </section>
      ) : (
        decision?.value.choice === "approved" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              send({ op: "feedback", signal: id, outcome, note });
            }}
          >
            <div className="line wrap">
              <strong>Research outcome</strong>
              <select
                className="push"
                aria-label="Research outcome"
                value={outcome}
                onChange={(e) =>
                  edit({ note, outcome: e.target.value as typeof outcome })
                }
              >
                <option value="inconclusive">Inconclusive</option>
                <option value="supported">Supported</option>
                <option value="contradicted">Contradicted</option>
              </select>
            </div>
            <textarea
              aria-label="Research finding"
              placeholder="What did you find? Cite the supporting or contrary evidence."
              rows={3}
              maxLength={500}
              required
              value={note}
              onChange={(e) => edit({ note: e.target.value, outcome })}
            />
            <button className="primary" disabled={busy || !note.trim()}>
              Record outcome
            </button>
          </form>
        )
      )}
      {item.outbound && <Proposal item={item} send={send} busy={busy} />}
    </article>
  );
}

export function SignalWatch({
  close,
  sandbox,
}: {
  close: () => void;
  sandbox: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<WatchSnapshot>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [offline, setOffline] = useState(false);
  const [selected, select] = useState(() =>
    sandbox ? (sessionStorage.getItem("sandbox-signal") ?? "") : "",
  );
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [trace, setTrace] = useState(false);
  const [account, setAccount] = useState<string>();
  const [before, setBefore] = useState<number>();
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    if (busy) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const next = await request<WatchSnapshot>(sandbox, {
          op: "watch",
          before,
          account,
        });
        if (stopped) return;
        setOffline(false);
        setData(next);
        select((id) =>
          next.signals.some((s) => s.id === id)
            ? id
            : (next.signals[0]?.id ?? ""),
        );
      } catch {
        if (!stopped) setOffline(true);
      }
      if (!stopped) timer = setTimeout(refresh, 2000);
    }
    refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [busy, before, account, sandbox]);
  useEffect(() => {
    if (sandbox && selected) sessionStorage.setItem("sandbox-signal", selected);
  }, [sandbox, selected]);
  const send: Send = async (command) => {
    setBusy(true);
    setError("");
    try {
      await request(sandbox, command);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Refresh and try again.");
    } finally {
      setBusy(false);
    }
  };
  const status = data?.status;
  const complete =
    data?.limit && status && status.scheduled >= data.limit && !status.issue;
  const item = data?.signals.find((s) => s.id === selected);
  function filter(id?: string) {
    setBefore(undefined);
    setAccount(id);
  }
  return (
    <dialog
      ref={dialog}
      className="signal-watch"
      aria-label={sandbox ? "Outbound sandbox" : "Signal watch"}
      onClose={close}
    >
      <div className="line wrap inspector-title">
        <span className="iconbox">
          {sandbox ? <FlaskConical size={18} /> : <Activity size={18} />}
        </span>
        <strong>{sandbox ? "Outbound sandbox" : "Signal watch"}</strong>
        {status && (
          <span className="pill">
            {complete
              ? "Complete"
              : !status.enabled
                ? status.revision
                  ? "Paused"
                  : "Off"
                : status.issue
                  ? "Read failed"
                  : "Watching"}
          </span>
        )}
        {!sandbox && (
          <a
            className="discovery-link"
            href="/ingest?new&watch=sandbox"
            target="_blank"
            rel="noopener"
          >
            Try fictional sandbox ↗
          </a>
        )}
        <button
          className="quiet push"
          aria-label="Close signal watch"
          onClick={() => dialog.current?.close()}
        >
          <X size={18} />
        </button>
      </div>
      {offline && <div role="alert">Workspace unavailable. Retrying…</div>}
      {error && <div role="alert">{error}</div>}
      {data && status && (
        <>
          <div className="line wrap watch-source">
            <div>
              {sandbox ? (
                <>
                  <b>Fictional only</b> · No recipients or sending
                  <small>
                    {status.scheduled} of {data.limit} scheduled checks ·
                    Separate from research
                  </small>
                </>
              ) : (
                <>
                  <b>company-events.jsonl</b> · Local workspace
                  <small>
                    {status.checked
                      ? "Last check " + stamp(status.checked)
                      : "Read mapped GB company events every 10 seconds while Studio runs."}
                  </small>
                </>
              )}
            </div>
            <div className="line wrap push">
              {!!status.enabled && (
                <button
                  disabled={busy}
                  onClick={() => send({ op: "retryWatch" })}
                >
                  <RotateCw size={14} />
                  {status.issue ? "Retry now" : "Check now"}
                </button>
              )}
              {!complete && (
                <button
                  className={status.enabled ? "" : "primary"}
                  disabled={busy}
                  onClick={() =>
                    send({
                      op: "monitor",
                      enabled: !status.enabled,
                      revision: status.revision,
                    })
                  }
                >
                  {status.enabled ? (
                    <>
                      <Pause size={14} /> Pause
                    </>
                  ) : (
                    <>
                      <Play size={14} />{" "}
                      {sandbox
                        ? status.revision
                          ? "Resume sandbox"
                          : "Start sandbox"
                        : "Allow local reads"}
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
          {status.issue && (
            <div role="alert">
              {status.issue} No changes saved.{" "}
              {status.enabled
                ? "Automatic retry every 30 seconds."
                : "Reads paused."}
            </div>
          )}
          <div className="line inspector-tabs">
            <button aria-pressed={!trace} onClick={() => setTrace(false)}>
              Signals · {data.events}
            </button>
            <button aria-pressed={trace} onClick={() => setTrace(true)}>
              Live trace
            </button>
            <small className="push">
              {data.companies} {data.companies === 1 ? "company" : "companies"}
            </small>
          </div>
          {trace ? (
            <div className="watch-trace">
              <h3>Source activity</h3>
              <p>
                Reads run on the server, even with this tab closed. No external
                requests or sending.
              </p>
              <small>
                {sandbox ? "Built-in examples" : "Local file"} · v1 ·{" "}
                {status.succeeded
                  ? "Last success " + stamp(status.succeeded)
                  : "No successful reads yet"}
              </small>
              <small>
                {status.enabled
                  ? "Next check " + stamp(new Date(status.due).toISOString())
                  : "Reads off"}
              </small>
              {data.trace.map(({ at, value }, i) => (
                <div key={i}>
                  <small>{stamp(at)}</small>
                  <b>{value.label}</b>{" "}
                  {value.scheduled && " · Scheduled #" + value.scheduled}
                  {value.added !== undefined &&
                    " · " + value.added + " new"}{" "}
                  {value.issue}
                  {value.digest && <small>SHA-256 {value.digest}</small>}
                </div>
              ))}
            </div>
          ) : !data.events && sandbox ? (
            <section className="watch-empty">
              <h2>Try a decision without sending anything</h2>
              <p>
                Start with one fictional company update, then watch a new one
                arrive every 10 seconds. Pause at any time to review.
              </p>
              <ol>
                <li>Check the quote and record your research finding.</li>
                <li>If supported, approve or reject the proposed message.</li>
                <li>
                  Run an approved simulation to save a fictional response.
                </li>
              </ol>
            </section>
          ) : !data.events ? (
            <section className="watch-empty">
              <h2>Follow a company event feed</h2>
              <p>
                Have your export write one JSON object per line to{" "}
                <b>company-events.jsonl</b> beside the workspace database. Use
                mapped GB numbers, HTTPS citations and dated quotes. Only
                include public company evidence.
              </p>
              <small>Example · fictional data</small>
              <code>
                {JSON.stringify({
                  number: "00123456",
                  name: "Example Ltd",
                  kind: "hiring",
                  date: "2025-04-20",
                  url: "https://example.test/jobs",
                  quote: "Analysts reconcile target lists.",
                })}
              </code>
              <p>
                Use hiring, mandate or service. Up to 512 KiB per file. Saved
                evidence stays in the workspace when reads stop.
              </p>
            </section>
          ) : (
            <div className="watch-body">
              <div className="watch-list">
                {account && (
                  <button className="quiet" onClick={() => filter()}>
                    <ArrowLeft size={14} /> All companies
                  </button>
                )}
                {before && (
                  <button
                    className="quiet"
                    onClick={() => setBefore(undefined)}
                  >
                    Latest signals
                  </button>
                )}
                {data.signals.map((s) => (
                  <button
                    key={s.id}
                    aria-pressed={s.id === selected}
                    onClick={() => select(s.id)}
                  >
                    <small>
                      {stages[s.event.kind]} · {s.event.date}
                    </small>
                    <b>{s.event.name}</b>
                    <span>{stage(s)}</span>
                  </button>
                ))}
                {data.more && (
                  <button
                    className="quiet"
                    onClick={() => setBefore(data.signals.at(-1)?.seq)}
                  >
                    Older signals
                  </button>
                )}
              </div>
              {item && (
                <Evidence
                  key={item.id}
                  item={item}
                  draft={drafts[item.id]}
                  edit={(draft) =>
                    setDrafts((previous) => ({ ...previous, [item.id]: draft }))
                  }
                  busy={busy || offline}
                  send={send}
                  focus={account ? undefined : () => filter(item.accountId)}
                />
              )}
            </div>
          )}
        </>
      )}
    </dialog>
  );
}
