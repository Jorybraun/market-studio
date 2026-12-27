"use client";
import { useState } from "react";
import { z } from "zod";
import type { GraphDefinition } from "../../../lib/workflow/contract";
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

const packet = z.object({
  companies: z.array(
    z.object({
      accountId: z.string(),
      name: z.string(),
      facts: z.array(
        z.object({
          fact: z.object({
            context: z.object({ source: z.object({ url: z.string() }) }),
            proposal: z.object({ passage: z.object({ excerpt: z.string() }) }),
          }),
        }),
      ),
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

function Packet({ payload }: { payload: Hold["payload"] }) {
  const parsed = packet.safeParse(payload);
  if (!parsed.success) return null;
  return (
    <ul className="gs-items" aria-label="Companies to review">
      {parsed.data.companies.map((c) => (
        <li key={c.accountId}>
          <div>
            <strong>{c.name}</strong>
            {Object.entries(c.decisions).map(([name, d]) => (
              <p key={name}>
                {words(name)}: {d.choice ? words(d.choice) : "Needs evidence"}.{" "}
                {d.reason}
              </p>
            ))}
            {c.facts.map(({ fact }, i) => (
              <p key={i}>
                <q>{fact.proposal.passage.excerpt}</q>{" "}
                <a
                  href={fact.context.source.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  Source
                </a>
              </p>
            ))}
            {!c.facts.length && <p>No verified facts.</p>}
          </div>
        </li>
      ))}
    </ul>
  );
}

function Decision({
  hold,
  title,
  decide,
}: {
  hold: Hold;
  title: string;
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
      {!retry && (
        <label>
          Note
          <input value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
      )}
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
    </section>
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
