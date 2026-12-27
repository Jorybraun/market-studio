"use client";
import { useState } from "react";
import { z } from "zod";
import type { GraphDefinition } from "../../../lib/workflow/contract";
import { evidence } from "../../../lib/workflow/data";
import { Status } from "./GraphCanvas";
import {
  graphKey,
  runsUnder,
  startsWith,
  statusAt,
  words,
  type Hold,
  type Revisions,
  type RunSnapshot,
  terminal,
} from "./model";

// Turns a trace path into step titles by walking the pinned definitions.
export function pathTitles(
  path: readonly string[],
  root: GraphDefinition | undefined,
  revisions: Revisions,
) {
  let graph = root;
  return path.map((part) => {
    if (part.startsWith("pass:")) return "Pass " + part.slice(5);
    if (part.startsWith("item:")) return part.slice(5).replaceAll("-", " ");
    const node = graph?.nodes.find((n) => n.id === part);
    graph =
      node && node.kind !== "operation"
        ? revisions[graphKey(node.body.graph, node.body.revision)]
        : undefined;
    return node?.title ?? part;
  });
}

const claims = z.array(
  z.object({
    fact: z.object({
      context: z.object({ source: z.object({ url: z.string() }) }),
      proposal: z.object({ passage: z.object({ excerpt: z.string() }) }),
    }),
  }),
);
const packet = z.object({
  held: z.array(z.object({ name: z.string(), reason: z.string() })),
  coverage: z.array(
    z.object({
      source: z.string(),
      query: z.string(),
      status: z.string(),
      returned: z.number(),
      total: z.number().nullable(),
      issue: z.string().nullable(),
    }),
  ),
  companies: z.array(
    z.object({
      accountId: z.string(),
      name: z.string(),
      facts: claims,
      counterevidence: claims,
      unknowns: z.array(z.string()),
      decisions: z.record(
        z.string(),
        z.object({ choice: z.string().nullable(), reason: z.string() }),
      ),
    }),
  ),
});

const message = z.object({
  to: z.string(),
  subject: z.string(),
  body: z.string(),
});

function Message({ payload }: { payload: Hold["payload"] }) {
  const parsed = message.safeParse(payload);
  if (!parsed.success) return null;
  const { to, subject, body } = parsed.data;
  return (
    <div aria-label="Message to approve">
      <p>To: {to}</p>
      <strong>{subject}</strong>
      <p style={{ whiteSpace: "pre-wrap" }}>{body}</p>
    </div>
  );
}

function Quotes({ claims: list }: { claims: z.infer<typeof claims> }) {
  return list.map(({ fact }, i) => (
    <p key={i}>
      <q>{fact.proposal.passage.excerpt}</q>{" "}
      <a href={fact.context.source.url} target="_blank" rel="noreferrer">
        Source
      </a>
    </p>
  ));
}

function Packet({ payload }: { payload: Hold["payload"] }) {
  const parsed = packet.safeParse(payload);
  if (!parsed.success) return null;
  const { companies, held, coverage } = parsed.data;
  return (
    <>
      <ul className="gs-items" aria-label="Companies to review">
        {companies.map((c) => (
          <li key={c.accountId}>
            <div>
              <strong>{c.name}</strong>
              {Object.entries(c.decisions).map(([name, d]) => (
                <p key={name}>
                  {words(name)}: {d.choice ? words(d.choice) : "Needs evidence"}
                  . {d.reason}
                </p>
              ))}
              <Quotes claims={c.facts} />
              {!c.facts.length && <p>No verified facts.</p>}
              {c.counterevidence.length > 0 && <p>Evidence against:</p>}
              <Quotes claims={c.counterevidence} />
              {c.unknowns.length > 0 && <p>Unknown: {c.unknowns.join("; ")}</p>}
            </div>
          </li>
        ))}
      </ul>
      {held.length > 0 && (
        <>
          <h4>Held companies</h4>
          <ul className="gs-items" aria-label="Held companies">
            {held.map((h, i) => (
              <li key={i}>
                {h.name}: {h.reason}
              </li>
            ))}
          </ul>
        </>
      )}
      <h4>Source coverage</h4>
      <ul className="gs-items" aria-label="Source coverage">
        {coverage.map((c, i) => (
          <li key={i}>
            {c.source}, {c.query}: {c.status}, {c.returned}
            {c.total === null ? "" : " of " + c.total} returned
            {c.issue ? ". " + c.issue : ""}
          </li>
        ))}
      </ul>
    </>
  );
}

function Decision({
  hold,
  title,
  closed,
  decide,
}: {
  hold: Hold;
  title: string;
  closed: boolean;
  decide: (hold: Hold, choice: string, note: string) => Promise<void>;
}) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const retry = hold.choices.length === 1 && hold.choices[0] === "retry";
  return (
    <section className="gs-hold" aria-label={`Decision: ${title}`}>
      <strong>{title}</strong>
      <p>{hold.reason}</p>
      <Packet payload={hold.payload} />
      <Message payload={hold.payload} />
      {!closed && !retry && (
        <label>
          Note
          <input value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
      )}
      {!closed && (
        <div className="gs-line">
          {hold.choices.map((choice) => (
            <button
              key={choice}
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                await decide(hold, choice, note);
                setBusy(false);
              }}
            >
              {words(choice)}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

type Value = z.infer<typeof cited>;
const cited = z.object({ value: z.json(), evidence: z.array(evidence) });
const record = z.record(z.string(), cited);
const rows = z.array(z.object({ key: z.string(), value: record }));

function Data({ value }: { value: unknown }) {
  const many = rows.safeParse(value);
  const one = record.safeParse(value);
  const list = many.success
    ? many.data
    : one.success
      ? [{ key: "", value: one.data }]
      : [];
  const text = (v: Value["value"]) =>
    v === null ? "Unknown" : Array.isArray(v) ? v.join(", ") : String(v);
  return (
    <ul className="gs-items">
      {list.slice(0, 50).map((row) => (
        <li key={row.key}>
          <div>
            {row.key && <strong>{row.key}</strong>}
            {Object.entries(row.value).map(([name, field]) => (
              <div key={name}>
                {words(name)}: {text(field.value)}
                {field.value !== null && !field.evidence.length && (
                  <small> (no source)</small>
                )}
                {field.evidence.map((e, i) => (
                  <p key={i}>
                    <q>{e.quote}</q>{" "}
                    {e.url && /^https?:/.test(e.url) ? (
                      <a href={e.url} target="_blank" rel="noreferrer">
                        {e.source}
                      </a>
                    ) : (
                      e.source
                    )}
                    , {e.observedAt.slice(0, 10)}
                  </p>
                ))}
              </div>
            ))}
          </div>
        </li>
      ))}
      {list.length > 50 && <li>First 50 of {list.length}</li>}
    </ul>
  );
}

export function Trace({
  run,
  revisions,
  prefix,
  node,
  decide,
  onShow,
}: {
  run: RunSnapshot;
  revisions: Revisions;
  prefix: string[];
  node?: string;
  decide: (hold: Hold, choice: string, note: string) => Promise<void>;
  onShow: (path: readonly string[]) => void;
}) {
  const root = revisions[graphKey(run.graph, run.revision)];
  const at = node ? [...prefix, node] : prefix;
  const items = node ? runsUnder(run.trace, at) : [];
  const events = run.trace.filter(
    (t) => startsWith(t.path, at) && (t.summary || t.status !== "running"),
  );
  const visible = events.slice(-200);
  const title = (path: readonly string[]) =>
    pathTitles(path, root, revisions).slice(prefix.length).join(" / ");
  return (
    <div className="gs-trace">
      <div className="gs-line">
        <span>
          Run {run.number} · {run.event.name}
        </span>
        <Status value={run.state} />
      </div>
      <small>
        {root?.name} r{run.revision}
      </small>
      {run.holds.map((h) => (
        <Decision
          key={h.path.join("/") + h.attempt}
          hold={h}
          closed={terminal(run)}
          title={pathTitles(h.path, root, revisions).join(" / ")}
          decide={decide}
        />
      ))}
      {items.length > 0 && (
        <section>
          <h4>{items[0].startsWith("item:") ? "Items" : "Passes"}</h4>
          <ul className="gs-items">
            {items.map((i) => {
              const own = statusAt(run.trace, [...at, i]);
              return (
                <li key={i}>
                  <button
                    className="gs-quiet"
                    onClick={() => onShow([...at, i, ""])}
                  >
                    <span>{pathTitles([i], root, revisions)[0]}</span>
                    {own && <Status value={own.status} />}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {run.data
        .filter((d) => startsWith(d.path, at))
        .slice(-10)
        .map((d) => (
          <section key={d.path.join("/")} aria-label={`Data: ${words(d.port)}`}>
            <h4>
              {title(d.path) || pathTitles(d.path, root, revisions).at(-1)},{" "}
              {words(d.port)}
            </h4>
            <Data value={d.value} />
          </section>
        ))}
      <h4>Events</h4>
      {!visible.length && <p className="gs-note">Not started.</p>}
      {events.length > visible.length && (
        <small>
          Latest {visible.length} of {events.length}
        </small>
      )}
      <ol className="gs-events" aria-label="Trace events">
        {visible.map((t) => (
          <li key={t.sequence}>
            <button className="gs-quiet" onClick={() => onShow(t.path)}>
              <span className="gs-line">
                <b>{title(t.path) || root?.name}</b>
                <Status value={t.status} />
              </span>
              {t.summary && <span>{t.summary}</span>}
              <small>
                {t.port ? words(t.port) + " · " : ""}
                {t.attempt > 1 ? `attempt ${t.attempt} · ` : ""}
                {new Date(t.at).toLocaleTimeString("en-GB")}
              </small>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
