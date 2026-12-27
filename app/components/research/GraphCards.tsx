import { Handle, Position, type NodeProps, type Node } from "@xyflow/react";
import {
  Archive,
  Braces,
  ClipboardCheck,
  Database,
  ListFilter,
  OctagonMinus,
  Sparkles,
} from "lucide-react";
import { useState } from "react";
import {
  labels,
  ports,
  proposal,
  type Card,
  type Draft,
  type Port,
  type Catalog,
  type Cursor,
  type Snapshot,
} from "../../../lib/ingest/graph";

export const icons = {
  source: Database,
  filter: ListFilter,
  review: ClipboardCheck,
  agent: Braces,
  list: Archive,
  stop: OctagonMinus,
};
export function describeCard(c: Card) {
  switch (c.kind) {
    case "source":
      return c.input.type === "list"
        ? "Frozen list · run " + c.input.run
        : c.input.type === "paste"
          ? "Pasted employers"
          : "3 fictional employers";
    case "filter":
      return c.field + " " + c.operator + " “" + c.value + "”";
    case "review":
    case "agent":
      return c.prompt;
    case "list":
      return "Keep in this run’s results";
    case "stop":
      return "End this path";
  }
}
type Data = { card: Card; focus: boolean; count?: number; editable: boolean };
export function GraphCard({
  data: { card: c, focus, count, editable },
}: NodeProps<Node<Data>>) {
  const Icon = icons[c.kind];
  return (
    <div className={"flow-card" + (focus ? " focus" : "")}>
      {c.kind !== "source" && (
        <Handle
          isConnectable={editable}
          type="target"
          position={Position.Left}
        />
      )}
      <div className="line">
        <Icon size={17} />
        <small>{labels[c.kind]}</small>
        {count !== undefined && <b className="push">{count}</b>}
      </div>
      <strong>{c.title}</strong>
      <div className="flow-description">{describeCard(c)}</div>
      {ports[c.kind].map((port) => (
        <div className="flow-port" key={port}>
          {port}
          <Handle
            isConnectable={editable}
            type="source"
            position={Position.Right}
            id={port}
          />
        </div>
      ))}
    </div>
  );
}
export function Settings({
  card: c,
  lists,
  change,
}: {
  card: Card;
  lists: Catalog["lists"];
  change: (card: Card) => void;
}) {
  return (
    <>
      <label>
        Card name
        <input
          maxLength={80}
          value={c.title}
          onChange={(e) => change({ ...c, title: e.target.value })}
        />
      </label>
      {c.kind === "source" && (
        <>
          <label>
            Read employers from
            <select
              value={
                c.input.type === "list"
                  ? c.input.run + ":" + c.input.epoch
                  : c.input.type
              }
              onChange={(e) => {
                const v = e.target.value;
                const [run, epoch] = v.split(":").map(Number);
                change({
                  ...c,
                  input:
                    v === "example"
                      ? { type: "example" }
                      : v === "paste"
                        ? { type: "paste", text: "" }
                        : { type: "list", run, epoch },
                });
              }}
            >
              <option value="example">Fictional example · 3 rows</option>
              <option value="paste">Paste names and evidence</option>
              <optgroup label="Saved employer lists">
                {lists.map((l) => (
                  <option
                    key={l.run + ":" + l.epoch}
                    value={l.run + ":" + l.epoch}
                  >
                    Run {l.run} · {l.frozenAt.slice(0, 19)}
                  </option>
                ))}
              </optgroup>
            </select>
          </label>
          {c.input.type === "paste" && (
            <label>
              One employer per line · name | evidence
              <textarea
                rows={6}
                maxLength={24000}
                value={c.input.text}
                onChange={(e) =>
                  change({
                    ...c,
                    input: { type: "paste", text: e.target.value },
                  })
                }
              />
            </label>
          )}
          <p>
            Use up to 250 rows. A saved list keeps verified companies separate
            from unresolved names. Filters read excerpts, not complete postings.
          </p>
          <a href="/ingest?new" target="_blank" rel="noopener">
            Find and save employers in research ↗
          </a>
        </>
      )}
      {c.kind === "filter" && (
        <>
          <label>
            Field
            <select
              value={c.field}
              onChange={(e) =>
                change({ ...c, field: e.target.value as typeof c.field })
              }
            >
              {["evidence", "name", "identity", "decision"].map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
          </label>
          <label>
            Match
            <select
              value={c.operator}
              onChange={(e) =>
                change({ ...c, operator: e.target.value as typeof c.operator })
              }
            >
              <option>contains</option>
              <option>equals</option>
            </select>
          </label>
          <label>
            Value
            <input
              maxLength={80}
              value={c.value}
              onChange={(e) => change({ ...c, value: e.target.value })}
            />
          </label>
          <p>
            Literal, case-insensitive text. Missing fields follow Unknown. A
            match is not proof of hiring.
          </p>
        </>
      )}
      {(c.kind === "review" || c.kind === "agent") && (
        <label>
          {c.kind === "review" ? "Question for reviewer" : "Boolean question"}
          <textarea
            rows={4}
            maxLength={500}
            value={c.prompt}
            onChange={(e) => change({ ...c, prompt: e.target.value })}
          />
        </label>
      )}
      {c.kind === "agent" && (
        <p>
          typesafe-ai/jev · experimental. Yes ≥ 80%, No ≤ 20%, otherwise
          Unknown. Missing evidence skips the model. Each call needs separate
          approval.
        </p>
      )}
    </>
  );
}

export function EveEdit({
  draft,
  card,
  apply,
}: {
  draft: Draft;
  card: Card;
  apply: (d: Draft) => void;
}) {
  const [kind, setKind] = useState<"agent" | "review" | "filter">("filter");
  const [text, setText] = useState("");
  const [port, setPort] = useState<Port>(ports[card.kind][0]!);
  const [preview, setPreview] = useState<{ draft: Draft; next: Draft }>();
  const [error, setError] = useState("");
  const dest = draft.graph.edges.find(
    (e) => e.from === card.id && e.port === port,
  )?.to;
  const target = draft.graph.cards.find((c) => c.id === dest);
  if (!ports[card.kind].length) return null;
  return (
    <details className="flow-eve">
      <summary>
        <Sparkles size={15} /> Edit with Eve · local rules
      </summary>
      <label>
        After exit
        <select
          value={port}
          onChange={(e) => {
            setPort(e.target.value as Port);
            setPreview(undefined);
          }}
        >
          {ports[card.kind].map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
      </label>
      <label>
        Insert
        <select
          aria-label="Insert"
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as typeof kind);
            setPreview(undefined);
          }}
        >
          <option value="filter">Filter evidence by phrase</option>
          <option value="agent">Ask Jev</option>
          <option value="review">Ask a reviewer</option>
        </select>
      </label>
      <label>
        {kind === "filter" ? "Phrase to find" : "Question"}
        <input
          value={text}
          maxLength={kind === "filter" ? 80 : 500}
          onChange={(e) => {
            setText(e.target.value);
            setPreview(undefined);
          }}
        />
      </label>
      <button
        disabled={!text.trim()}
        onClick={() => {
          try {
            setPreview({
              draft,
              next: proposal(
                draft,
                card.id,
                port,
                kind,
                text,
                "c" + crypto.randomUUID().slice(0, 12),
              ),
            });
            setError("");
          } catch (e) {
            setError((e as Error).message);
          }
        }}
      >
        Propose change
      </button>
      {error && <p role="alert">{error}</p>}
      {preview && preview.draft === draft && (
        <>
          <p>
            {card.title} → {labels[kind]} → {target?.title}. Negative answers
            stop.{kind !== "review" && " Unknowns go to human review."}
          </p>
          <button
            onClick={() => {
              apply(preview.next);
              setPreview(undefined);
            }}
          >
            Apply to draft
          </button>
        </>
      )}
    </details>
  );
}

export function Trace({
  snapshot,
  draft,
  resolve,
  jev,
  busy,
}: {
  snapshot: Snapshot;
  draft: Draft;
  resolve: (row: Cursor, choice: string) => void;
  jev: boolean;
  busy: boolean;
}) {
  const cards = new Map(draft.graph.cards.map((c) => [c.id, c]));
  const events = new Map<number, Snapshot["events"]>();
  for (const event of snapshot.events) {
    const steps = events.get(event.position) ?? [];
    steps.push(event);
    events.set(event.position, steps);
  }
  const rows = [...snapshot.rows].sort(
    (a, b) =>
      Number(["permission", "review"].includes(b.status)) -
      Number(["permission", "review"].includes(a.status)),
  );
  return (
    <>
      <h2>
        Run {snapshot.id} · {rows.length} employers
      </h2>
      <p>
        {rows.filter((r) => r.status === "listed").length} listed ·{" "}
        {rows.filter((r) => r.status === "stopped").length} stopped ·{" "}
        {rows.filter((r) => r.status === "failed").length} failed
      </p>
      {rows.map((row) => {
        const c = cards.get(row.node)!;
        const waiting = row.status === "permission" || row.status === "review";
        return (
          <div className="flow-record" key={row.position}>
            <b>{row.employer.name}</b>
            <small>
              {row.employer.identity} · {row.status} · {c.title}
            </small>
            {waiting && (
              <>
                <p>{describeCard(c)}</p>
                <blockquote>
                  {row.employer.evidence.slice(0, 2100) || "No evidence"}
                </blockquote>
              </>
            )}
            {row.status === "review" && (
              <div className="line">
                <button disabled={busy} onClick={() => resolve(row, "accept")}>
                  Accept
                </button>
                <button disabled={busy} onClick={() => resolve(row, "reject")}>
                  Reject
                </button>
              </div>
            )}
            {row.status === "permission" && (
              <>
                <p>
                  {jev
                    ? "Send only this excerpt and question to Jev via AI Gateway. One potentially billable call."
                    : "Jev is disconnected. No model called."}
                </p>
                {jev && (
                  <button
                    disabled={busy}
                    onClick={() => resolve(row, "authorize")}
                  >
                    Approve one Jev call
                  </button>
                )}
                <button disabled={busy} onClick={() => resolve(row, "skip")}>
                  Skip as unknown
                </button>
              </>
            )}
            {waiting && (
              <button disabled={busy} onClick={() => resolve(row, "stop")}>
                Stop this row
              </button>
            )}
            <details>
              <summary>Trace and evidence</summary>
              <p>{row.employer.evidence || "Missing evidence"}</p>
              {row.employer.accountId} {row.employer.decision}
              {row.employer.documents?.map((d) => (
                <small key={d}>Receipt #{d}</small>
              ))}
              {events.get(row.position)?.map((event) => (
                <p key={event.id}>
                  <small>
                    {event.at.slice(11, 19)} UTC ·{" "}
                    {cards.get(event.node)?.title}
                  </small>
                  {event.detail} {event.route && "→ " + event.route}
                </p>
              ))}
            </details>
          </div>
        );
      })}
    </>
  );
}
