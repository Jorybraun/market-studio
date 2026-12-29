"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  CheckCircle2,
  CircleHelp,
  Building2,
  ArrowLeft,
  X,
  RefreshCw,
} from "lucide-react";
import { api } from "../../client";
import { BuyerChecks } from "./BuyerChecks";
import { boardDecision } from "../../../lib/research/buyer-checks";
import type { BoardIndex, BoardPacket } from "../../../lib/ingest/board-store";
import type { Posting } from "../../../lib/ingest/boards";
import type { Passage } from "../../../lib/research/facts";

const path = "/research/saved/packet";
const decisions = ["investigate", "hold", "reject"];
const date = (v: string) => v.slice(0, 16).replace("T", " ") + " UTC";
const read = (key: string, poll?: number) =>
  api<BoardPacket>("boardPacket", { key, poll }, path);
const index = () => api<BoardIndex>("boardIndex", {}, path);

function savedSelection(
  key: string,
  role: string,
  filter: string,
  poll: number,
) {
  const url = new URL(location.href);
  url.searchParams.set("boards", key);
  url.searchParams.set("role", role);
  url.searchParams.set("filter", filter);
  url.searchParams.set("poll", String(poll));
  history.replaceState(history.state, "", url);
}

export function clearBoardSelection() {
  const url = new URL(location.href);
  if (!url.searchParams.has("boards")) return;
  for (const key of ["boards", "role", "filter", "poll"])
    url.searchParams.delete(key);
  history.replaceState(history.state, "", url);
}

function Original({
  account,
  poll,
  role,
  quote,
}: {
  account: string;
  poll: number;
  role: string;
  quote?: Passage;
}) {
  const [source, setSource] = useState<Posting>();
  const [error, setError] = useState(false);
  const points = Array.from(source?.text ?? "");
  const start = quote?.locator.start ?? 0,
    end = quote?.locator.end ?? 0;
  return (
    <details
      onToggle={async (e) => {
        if (!e.currentTarget.open || source) return;
        try {
          setSource(
            await api<Posting>(
              "boardSource",
              { key: account, poll, role },
              path,
            ),
          );
          setError(false);
        } catch {
          setError(true);
        }
      }}
    >
      <summary>{quote ? "Show context" : "Read saved description"}</summary>
      {error ? (
        <p role="alert">Could not verify saved evidence.</p>
      ) : source ? (
        <div
          className="surface"
          style={{ maxHeight: 250, overflow: "auto", whiteSpace: "pre-wrap" }}
        >
          {points.slice(0, start).join("")}
          <mark
            ref={(node) => {
              if (node && quote) node.scrollIntoView({ block: "nearest" });
            }}
          >
            {points.slice(start, end).join("")}
          </mark>
          {points.slice(end).join("")}
        </div>
      ) : (
        <p>Opening…</p>
      )}
    </details>
  );
}

function Review({
  data,
  role,
  decision,
  onSaved,
}: {
  data: BoardPacket;
  role: string;
  decision: string;
  onSaved: (p: BoardPacket) => void;
}) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const history = data.reviews.filter((r) => r.role === role);
  return (
    <section className="surface">
      <h2>Human review</h2>
      {history.map((r) => (
        <p key={r.id}>
          <b>{r.decision}</b> · {date(r.at)}
          <br />
          {r.note}
        </p>
      ))}
      {data.history[0].id === data.receipt.id && (
        <form
          className="form"
          key={history.at(-1)?.id ?? 0}
          onSubmit={async (e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const values = new FormData(form);
            setBusy(true);
            try {
              const result = await api<BoardPacket>(
                "boardReview",
                {
                  key: data.receipt.account,
                  poll: data.receipt.id,
                  role,
                  previous: data.reviews.at(-1)?.id ?? 0,
                  decision: values.get("decision"),
                  note: values.get("note"),
                },
                path,
              );
              onSaved(result);
              setMessage("Review saved. Original recommendation preserved.");
            } catch (e) {
              setMessage(
                e instanceof Error ? e.message : "Could not save review.",
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          <label>
            Research decision
            <select
              name="decision"
              defaultValue={history.at(-1)?.decision ?? decision}
            >
              {decisions.map((d) => (
                <option key={d}>{d}</option>
              ))}
            </select>
          </label>
          <label>
            Reason or next check
            <textarea rows={3} name="note" maxLength={2000} required />
          </label>
          <button type="submit" className="primary" disabled={busy}>
            Save review
          </button>
          <p role="status">{message}</p>
        </form>
      )}
      <small>
        Research only. A posting does not prove buying intent, a mandate or
        permission to submit candidates.
      </small>
    </section>
  );
}

function Fit({ team }: { team: string | null }) {
  return (
    <p>
      {team && <b>{team} · </b>}
      UK role with evidence of customer work, coding and production ownership.
      Hiring owner and agency permission unverified.
    </p>
  );
}

function Packet({
  data,
  role,
  filter,
  select,
  open,
  onSaved,
}: {
  data: BoardPacket;
  role: string;
  filter: string;
  select: (id: string, filter: string) => void;
  open: (poll: number, role?: string) => void;
  onSaved: (p: BoardPacket) => void;
}) {
  const { packet, receipt, history, basis, hold } = data;
  const roles = packet?.screen.roles ?? [];
  const visible = roles.filter((r) => !filter || r.decision === filter);
  const check = visible.find((r) => r.id === role) ?? visible[0];
  const records = new Map(packet?.roles.map((r) => [r.id, r]));
  const post = records.get(check?.id);
  const key = receipt.account;
  const events = receipt.coverage === "complete" ? (packet?.events ?? []) : [];
  const review = data.lastReviews.find((r) => r.role === check?.id);
  const decision = hold
    ? "hold"
    : boardDecision(check?.decision, review, receipt.hash);
  const source = { account: key, poll: basis?.id ?? 0 };
  const controls = (
    <div className="site-queue">
      <select
        aria-label="Filter recommendations"
        value={filter}
        onChange={(e) => select("", e.target.value)}
      >
        <option value="">All roles ({roles.length})</option>
        {decisions.map((d) => (
          <option key={d} value={d}>
            {d} ({roles.filter((r) => r.decision === d).length})
          </option>
        ))}
      </select>
      <select
        aria-label="Role"
        value={post?.id ?? ""}
        onChange={(e) => select(e.target.value, filter)}
        disabled={!post}
      >
        {visible.map((r) => (
          <option key={r.id} value={r.id}>
            {records.get(r.id)?.title} · {records.get(r.id)?.location}
          </option>
        ))}
      </select>
    </div>
  );
  return (
    <div className="site-queue" key={receipt.id}>
      {hold && (
        <p role="status">
          <b>Hold · </b>
          {hold}. {receipt.issue}
        </p>
      )}
      {packet && basis && (
        <>
          {!post ? (
            <>
              <p>No roles in this selection.</p>
              {controls}
            </>
          ) : (
            <div key={post.id}>
              <section>
                <strong>
                  {decision === "investigate"
                    ? "Investigate"
                    : decision === "reject"
                      ? "Reject"
                      : "Hold"}{" "}
                  · {packet.account.name}
                </strong>
                <p>{post.title}</p>
                {decision === "investigate" && (
                  <p>
                    {post.team ?? "Team unknown"} · {post.location} ·{" "}
                    {check.count} / 3 duties supported
                  </p>
                )}
              </section>
              <details>
                <summary>Change role · {roles.length} listings</summary>
                {controls}
              </details>
              <details>
                <summary>Posting details</summary>
                <div className="line wrap">
                  <small>
                    {check.count} / 3 duties · rules v{packet.revision}
                  </small>
                </div>
                <h3>
                  <a href={post.url} target="_blank" rel="noreferrer">
                    {post.title} <ArrowUpRight size={17} />
                  </a>
                </h3>
                <p>
                  {post.location} · {post.team ?? "Team unknown"} ·{" "}
                  {post.dated
                    ? post.dateBasis + " " + post.dated.slice(0, 10)
                    : "Posting date unknown"}
                </p>
                <small>
                  Observed {date(basis.observed)} · {packet.account.key} · legal
                  identity needs review
                </small>
                <Original {...source} role={post.id} />
              </details>
              <section>
                {check.reasons.map((reason) => (
                  <p key={reason}>
                    <b>{reason}</b>
                  </p>
                ))}
                {check.conflict && (
                  <blockquote className="surface contract">
                    “{check.conflict.excerpt}”
                  </blockquote>
                )}
                {packet.screen.agency.map((p) => (
                  <div key={p.quote.excerpt} className="surface contract">
                    “{p.quote.excerpt}”{" "}
                    <a href={p.url} target="_blank" rel="noreferrer">
                      {p.title} ↗
                    </a>
                    <Original {...source} role={p.role} quote={p.quote} />
                  </div>
                ))}
                {decision !== check.decision && (
                  <small>Original recommendation · {check.decision}</small>
                )}
                <BuyerChecks data={data} post={post} check={check} />
                {check.reporting && (
                  <Original
                    {...source}
                    role={post.id}
                    quote={check.reporting}
                  />
                )}
              </section>
              <section>
                <h2>In the employer’s words</h2>
                {check.checks.map((c) => (
                  <div key={c.label} className="surface">
                    <div className="line wrap">
                      {c.support && !c.conflict ? (
                        <CheckCircle2 size={17} />
                      ) : (
                        <CircleHelp size={17} />
                      )}
                      <b>{c.label}</b>
                      <small>
                        {c.conflict
                          ? "Conflict"
                          : c.support
                            ? "Supported"
                            : "Unknown"}
                      </small>
                    </div>
                    {c.support && (
                      <>
                        <p>“{c.support.excerpt}”</p>
                        <Original
                          {...source}
                          role={post.id}
                          quote={c.support}
                        />
                      </>
                    )}
                    {c.conflict && (
                      <blockquote className="surface contract">
                        “{c.conflict.excerpt}”
                      </blockquote>
                    )}
                  </div>
                ))}
                <small>
                  Local phrase and context checks on this posting only. Unknown
                  means no supported wording, not absence of work.
                </small>
              </section>
              <Review
                data={data}
                role={post.id}
                decision={decision ?? "hold"}
                onSaved={onSaved}
              />
            </div>
          )}
        </>
      )}
      <details>
        <summary>Source history</summary>{" "}
        <div>
          <select
            aria-label="Board history"
            value={receipt.id}
            onChange={(e) => open(Number(e.target.value))}
          >
            {history.map((r) => (
              <option key={r.id} value={r.id}>
                #{r.id} · {date(r.observed)} · {r.coverage}
              </option>
            ))}
          </select>
        </div>
      </details>
      <details>
        <summary>
          Source receipt · {events.length} changes · 1 request · $0
        </summary>
        <p>
          <a href={receipt.url} target="_blank" rel="noreferrer">
            {receipt.url}
          </a>
        </p>
        <p>
          {receipt.http ?? "No response"} · {receipt.coverage} · observed{" "}
          {receipt.observed}
        </p>
        {receipt.hash && <small>SHA-256 · {receipt.hash}</small>}
        {events.map((e) => (
          <div key={e.role.id} className="surface">
            <b>{e.change}</b> · {e.role.title} · {e.role.location} · event time{" "}
            {e.eventAt ?? "unknown"}
            {e.before && (
              <small>
                Previously: {e.before.title} · {e.before.location} ·{" "}
                {e.before.digest}
              </small>
            )}
            <small>{e.role.digest}</small>
            <button
              onClick={() =>
                e.change === "withdrawn"
                  ? open(receipt.previous!, e.role.id)
                  : select(e.role.id, "")
              }
            >
              {e.change === "withdrawn"
                ? "Hold · last seen packet"
                : "Inspect role"}
            </button>
          </div>
        ))}
      </details>
    </div>
  );
}

export default function EmployerBoards({ close }: { close: () => void }) {
  const mounted = useRef(false);
  const [items, setItems] = useState<BoardIndex>([]);
  const [data, setData] = useState<BoardPacket>();
  const [role, setRole] = useState("");
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState("Opening saved boards…");
  const [error, setError] = useState("");
  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    const query = new URLSearchParams(location.search);
    index()
      .then(async (items) => {
        if (cancelled) return;
        setItems(items);
        const selected = items.find(
          (b) => b.key === query.get("boards") && b.receipt,
        );
        const poll = Number(query.get("poll"));
        const packet =
          selected &&
          (await read(
            selected.key,
            Number.isSafeInteger(poll) && poll > 0 ? poll : undefined,
          ));
        if (cancelled) return;
        setData(packet);
        setRole(query.get("role") ?? "");
        setFilter(decisions.find((d) => d === query.get("filter")) ?? "");
      })
      .catch(() => {
        if (!cancelled) setError("Unable to open boards. Reload to retry.");
      })
      .finally(() => {
        if (!cancelled) setBusy("");
      });
    return () => {
      cancelled = true;
      mounted.current = false;
    };
  }, []);

  async function open(key: string, poll?: number, id = "") {
    setError("");
    setBusy("Opening packet…");
    try {
      const packet = await read(key, poll);
      if (!mounted.current) return;
      setData(packet);
      setRole(id);
      setFilter("");
      savedSelection(key, id, "", packet.receipt.id);
    } catch {
      setError("Could not verify this packet. Reload and retry.");
    } finally {
      setBusy("");
    }
  }
  async function refresh(selection: BoardIndex) {
    const scope = selection
      .map((b) => b.employer + " · " + b.provider)
      .join("\n");
    if (
      !window.confirm(
        "Allow one public job board read per employer? $0. Save listings in this workspace.\n\n" +
          scope,
      )
    )
      return;
    setError("");
    try {
      for (const item of selection) {
        setBusy("Reading " + item.employer + "…");
        await api("boardPoll", { key: item.key, allowed: item.url }, path);
      }
      setItems(await index());
      if (selection.length === 1 && mounted.current)
        await open(selection[0].key);
    } catch {
      setError(
        "Could not read boards. Check that public sources are enabled and reload.",
      );
    } finally {
      setBusy("");
    }
  }
  return (
    <aside
      className="study-review card-inspector"
      aria-label="Employer evidence"
    >
      <div className="line inspector-title">
        <span className="iconbox">
          <Building2 size={18} />
        </span>
        <div>
          <h2>
            {data
              ? (data.packet?.account.name ?? data.receipt.account)
              : "PIPEY employers"}
          </h2>
          <small>Saved watchlist · separate from plan results</small>
        </div>
        <button
          className="quiet push"
          aria-label="Close employers"
          onClick={close}
        >
          <X size={17} />
        </button>
      </div>
      {data && (
        <div className="line inspector-tabs">
          <button
            disabled={!!busy}
            onClick={() => {
              clearBoardSelection();
              setData(undefined);
              setError("");
            }}
          >
            <ArrowLeft size={14} /> Employers
          </button>
          <b>Role evidence</b>
        </div>
      )}
      <div className="inspector-scroll" key={data?.receipt.id ?? 0}>
        {busy && <p role="status">{busy}</p>}
        {error && <p role="alert">{error}</p>}
        {data ? (
          <Packet
            data={data}
            role={role}
            filter={filter}
            select={(id, f) => {
              setRole(id);
              setFilter(f);
              savedSelection(data.receipt.account, id, f, data.receipt.id);
            }}
            open={(poll, id) => open(data.receipt.account, poll, id)}
            onSaved={(updated) => {
              setData((current) =>
                current?.receipt.id === updated.receipt.id ? updated : current,
              );
              index()
                .then(setItems)
                .catch(() => setError("Reload to update the watchlist."));
            }}
          />
        ) : (
          <div className="site-queue">
            {!busy && !items.some((b) => b.receipt) && (
              <p>
                No saved evidence yet. This shared watchlist is independent of
                your market and ICP.
              </p>
            )}
            {items
              .filter((b) => b.receipt)
              .map((b) =>
                b.decision === "investigate" && b.post ? (
                  <section key={b.key} className="surface">
                    <strong>Investigate {b.employer}</strong>
                    <p>{b.post.title}</p>
                    <small>
                      {b.post.dated
                        ? b.post.dateBasis + " " + b.post.dated.slice(0, 10)
                        : "Seen " + b.receipt?.observed.slice(0, 10)}
                    </small>
                    <Fit team={b.post.team} />
                    <button
                      disabled={!!busy}
                      onClick={() => open(b.key, undefined, b.post?.id)}
                    >
                      Review {b.employer} evidence
                    </button>
                  </section>
                ) : (
                  <button
                    key={b.key}
                    disabled={!!busy}
                    style={{
                      display: "block",
                      textAlign: "left",
                      whiteSpace: "normal",
                    }}
                    onClick={() => open(b.key)}
                  >
                    <span className="line">
                      <b>{b.employer}</b>
                      <span className="pill push">
                        {b.decision ?? "No open roles"}
                      </span>
                    </span>
                    {b.reason && <span>{b.reason}</span>}
                  </button>
                ),
              )}
            <details>
              <summary>Sources</summary>
              <p>
                Refresh public listings for this saved watchlist only. One
                request per employer, no paid calls.
              </p>
              {items.map((b) => (
                <div key={b.key} className="line">
                  <div>
                    {b.employer}
                    <small>
                      {b.provider} ·{" "}
                      {b.receipt
                        ? b.count != null
                          ? b.count + " roles"
                          : b.receipt.coverage
                        : "not read"}
                    </small>
                  </div>
                  <button
                    className="quiet push"
                    disabled={!!busy}
                    aria-label={"Refresh " + b.employer}
                    onClick={() => refresh([b])}
                  >
                    <RefreshCw size={15} />
                  </button>
                </div>
              ))}
              <button
                disabled={!!busy || !items.length}
                onClick={() => refresh(items)}
              >
                Refresh watchlist
              </button>
            </details>
          </div>
        )}
      </div>
    </aside>
  );
}
