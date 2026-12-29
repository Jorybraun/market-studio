"use client";
import { useState } from "react";
import { z } from "zod";
import {
  leadOnlyClaim,
  leadOnlyURL,
  leadGap,
} from "../../../lib/research/lead-source";
import { factValues, type FactKind } from "../../../lib/research/facts";
import type { GraphDefinition } from "../../../lib/workflow/contract";
import { followUpReview } from "../../../lib/workflow/follow-up";
import { evidence } from "../../../lib/workflow/data";
import { Status } from "./GraphCanvas";
import { ResearchList } from "./ResearchList";
import { HistoryPanel } from "./RunHistory";
import { CompanySummary } from "./CompanySummary";
import {
  graphKey,
  isFixtureSource,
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
    id: z.string(),
    kind: z.string(),
    status: z.string(),
    value: z.unknown().optional(),
    fact: z.unknown().optional(),
    // A missing citation should affect just this claim, not the whole packet.
    check: z.unknown().optional(),
  }),
);
const checked = z.object({
  verdict: z.enum(["supported", "contradicted"]),
  passage: z.object({
    excerpt: z.string().regex(/\S/),
    origin: z.string().optional(),
    url: z.string().nullish(),
    publisher: z.string().nullish(),
    dated: z.string().nullish(),
    observedAt: z.string().nullish(),
  }),
});
const readerFact = z.object({
  proposal: z.object({ polarity: z.enum(["affirmed", "negated"]) }),
});
const packet = z.object({
  market: z.object({ question: z.string() }),
  held: z.array(
    z.object({
      accountId: z.string().nullable(),
      name: z.string(),
      reason: z.string(),
    }),
  ),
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
        z.object({
          choice: z.string().nullable(),
          reason: z.string(),
          evidence: z.array(z.string()).optional(),
        }),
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

function sourceLink(value: string | null | undefined) {
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  return ["http:", "https:"].includes(url.protocol) &&
    !url.username &&
    !url.password
    ? url
    : null;
}

const identityReview = z.object({
  unresolved: z.array(
    z.object({
      id: z.string(),
      reason: z.string(),
      row: z.record(z.string(), z.string()),
      candidates: z.array(
        z.object({ accountId: z.string(), basis: z.array(z.string()) }),
      ),
    }),
  ),
});
const observedAt = z.iso.datetime({ offset: true });

function Identities({ payload }: { payload: Hold["payload"] }) {
  const parsed = identityReview.safeParse(payload);
  if (!parsed.success) return null;
  return (
    <>
      <ul className="gs-items gs-takes" aria-label="Identities to review">
        {parsed.data.unresolved.map(({ id, row, reason, candidates }) => {
          const link = sourceLink(row.source_ref);
          const observed = observedAt.safeParse(row.observed_at);
          return (
            <li key={id}>
              <div>
                <p>
                  <strong>
                    {row.company_name?.trim() || "Unnamed company"}
                  </strong>{" "}
                  · {reason}
                </p>
                <p>
                  Supplied number ·{" "}
                  {row.registration_number?.trim() || "unknown"}
                </p>
                <p>
                  {link ? (
                    <a href={link.href} target="_blank" rel="noreferrer">
                      {link.hostname + link.pathname}
                    </a>
                  ) : (
                    "Source link unavailable"
                  )}
                  {" · "}
                  {observed.success
                    ? "Observed " + observed.data.slice(0, 10)
                    : "Observation date unknown"}
                </p>
                {candidates.length ? (
                  candidates.map(({ accountId, basis }) => (
                    <p key={accountId}>
                      Possible match · {accountId} · {basis.join(", ")}
                    </p>
                  ))
                ) : (
                  <p>No register match found in this run.</p>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <p>
        Your choice applies to all rows. Choose <b>Link exact numbers</b> for
        register matches only. <b>Accept supplied numbers</b> can also add
        companies without register confirmation. <b>Leave unresolved</b> keeps
        these rows on hold.
      </p>
    </>
  );
}

function ReaderClaim({ kind, value, fact }: z.infer<typeof claims>[number]) {
  const parsed = Object.hasOwn(factValues, kind)
    ? factValues[kind as FactKind].safeParse(value)
    : null;
  const reader = readerFact.safeParse(fact);
  if (!parsed?.success || !reader.success) return "Reader claim unavailable.";
  const fields = Object.entries(parsed.data)
    .filter(([name]) => name !== "kind")
    .map(([name, v]) => {
      const text = Array.isArray(v) ? v.join(", ") : v;
      return words(name) + " — " + (text ?? "unknown");
    });
  return (
    <>
      Reader claim · {reader.data.proposal.polarity}
      <br />
      {fields.join(" · ")}
    </>
  );
}

function Quotes({
  claims: list,
  verdict,
}: {
  claims: z.infer<typeof claims>;
  verdict: "supported" | "contradicted";
}) {
  return list.map((claim) => {
    const { id, kind, status, check } = claim;
    if (leadOnlyClaim(claim))
      return (
        <p key={id}>
          {kind.replaceAll("_", " ")} · {leadGap}
        </p>
      );
    // The verifier can cite a different passage to contradict the reader.
    const parsed = checked.safeParse(check);
    const label =
      (verdict === "supported" ? "Supported" : "Contradicted") +
      " · " +
      kind.replaceAll("_", " ");
    if (
      !parsed.success ||
      parsed.data.verdict !== verdict ||
      status !== verdict
    )
      return (
        <p key={id}>
          {kind.replaceAll("_", " ")} · Verifier passage unavailable.
        </p>
      );
    const { excerpt, url, publisher, dated, observedAt } = parsed.data.passage;
    const link = sourceLink(url);
    return (
      <p key={id}>
        <strong>{label}</strong>
        <br />
        <ReaderClaim {...claim} />
        <br />
        Verifier passage <q>{excerpt}</q>
        <br />
        <small>
          {isFixtureSource(parsed.data.passage.origin, link?.hostname) &&
            "Fixture source · "}
          {link ? (
            <a href={link.href} target="_blank" rel="noreferrer">
              {publisher?.trim() || link.hostname}
            </a>
          ) : (
            "Source link unavailable"
          )}
          {" · "}
          {dated ? "Source dated " + dated.slice(0, 10) : "Source date unknown"}
          {" · "}
          {observedAt
            ? "Observed " + observedAt.slice(0, 10)
            : "Observation date unknown"}
        </small>
      </p>
    );
  });
}

function Packet({
  payload,
  reviewed = false,
}: {
  payload: Hold["payload"];
  reviewed?: boolean;
}) {
  const parsed = packet.safeParse(payload);
  if (!parsed.success)
    return reviewed ? <p>Reviewed packet unavailable.</p> : null;
  const { market, companies, held, coverage } = parsed.data;
  return (
    <>
      <p>{market.question}</p>
      {companies.some((c) => c.facts.length || c.counterevidence.length) && (
        <p>
          Each verdict checks the reader’s claim against a source. A supported
          claim can describe a process without proving a problem.
        </p>
      )}
      {!companies.length && <p>No companies in this packet.</p>}
      <ul
        className="gs-items gs-takes"
        aria-label={reviewed ? "Reviewed companies" : "Companies to review"}
      >
        {companies.map((c) => {
          const leads = new Set(
            [...c.facts, ...c.counterevidence]
              .filter(leadOnlyClaim)
              .map((claim) => claim.id),
          );
          return (
            <li key={c.accountId}>
              <div>
                <p>
                  <strong>{c.name}</strong> · <small>{c.accountId}</small>
                </p>
                {Object.entries(c.decisions)
                  .filter(
                    ([, d]) =>
                      !leads.size ||
                      (d.evidence?.length &&
                        d.evidence.every((id) => !leads.has(id))),
                  )
                  .map(([name, d]) => (
                    <p key={name}>
                      {words(name)} ·{" "}
                      {d.choice ? words(d.choice) : "Needs evidence"}.{" "}
                      {d.reason}
                    </p>
                  ))}
                <Quotes claims={c.facts} verdict="supported" />
                <Quotes claims={c.counterevidence} verdict="contradicted" />
                {!c.facts.length && !c.counterevidence.length && (
                  <p>No checked evidence for this company.</p>
                )}
                {c.unknowns.map((gap, i) => (
                  <p key={i}>Unknown · {gap}</p>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
      <Coverage held={held} coverage={coverage} />
    </>
  );
}

type ListSummary = NonNullable<RunSnapshot["incomplete"]>;

function Coverage({ held, coverage }: ListSummary) {
  return (
    <>
      {held.length > 0 && (
        <>
          <h4>Held companies</h4>
          <ul className="gs-items" aria-label="Held companies">
            {held.map((h, i) => (
              <li key={i}>
                <p>
                  {h.name || "Unresolved company"}
                  {h.accountId && " · " + h.accountId} · {h.reason}
                </p>
              </li>
            ))}
          </ul>
        </>
      )}
      <h4>Source coverage</h4>
      {!coverage.length && <p>No source coverage recorded.</p>}
      <ul className="gs-items" aria-label="Source coverage">
        {coverage.map((c, i) => (
          <li key={i}>
            <p>
              {c.source}, {c.query} · {c.status}, {c.returned}
              {c.total === null ? "" : " of " + c.total} returned
              {c.issue ? ". " + c.issue : ""}
            </p>
          </li>
        ))}
      </ul>
    </>
  );
}

function IncompleteList({ held, excluded = [], coverage }: ListSummary) {
  const noMatches =
    !held.length &&
    !excluded.length &&
    coverage.length > 0 &&
    coverage.every((row) => row.status === "complete" && row.returned === 0);
  return (
    <section className="gs-hold" aria-label="Incomplete company list">
      <h4>
        {noMatches
          ? "No matches in the sources checked"
          : excluded.length && !held.length
            ? "No companies met the criteria"
            : "No companies reached packet review"}
      </h4>
      <p>
        This run covers only the selected searches and cannot estimate market
        size.
      </p>
      {excluded.length > 0 && (
        <>
          <h4>Excluded companies · {excluded.length}</h4>
          <ul className="gs-items" aria-label="Excluded companies">
            {excluded.map(({ accountId, name, reason, rule }, i) => (
              <li key={i}>
                <p>
                  {name || "Unnamed company"}
                  {accountId && " · " + accountId}
                  {rule && " · " + rule} · {reason}
                </p>
              </li>
            ))}
          </ul>
        </>
      )}
      <Coverage held={held} coverage={coverage} />
      {held.length > 0 && (
        <p>
          Check registration numbers and missing company details against the
          register before linking these rows in a new run.
        </p>
      )}
      {coverage.some((row) => row.status === "failed") && (
        <p>Check access to failed sources before running again.</p>
      )}
      {coverage.some((row) => row.status === "limited") && (
        <p>Review the source limits and narrow the search terms.</p>
      )}
      {!coverage.length && (
        <p>Check which sources the graph uses and whether collection ran.</p>
      )}
      {noMatches && (
        <p>
          Check the SIC codes, region and exclusions before widening the search.
        </p>
      )}
    </section>
  );
}

function SourceComparison({
  review,
}: {
  review: z.infer<typeof followUpReview>;
}) {
  return (
    <div aria-label="Source comparison" role="group">
      <strong>{review.market}</strong>
      <p>{review.question}</p>
      <p>
        {review.mode === "test" ? "Simulation only" : "Workspace models"} ·
        Model cap ${(review.budgetCents / 100).toFixed(2)}
      </p>
      {[review.before, review.after].map((source, index) => (
        <p key={source.review}>
          {index === 0 ? "Before" : "After"} ·{" "}
          <a href={"?run=" + source.run} target="_blank" rel="noreferrer">
            Run {source.number} · r{source.revision}
          </a>{" "}
          · Approved {source.at.slice(0, 19).replace("T", " ")} UTC
        </p>
      ))}
    </div>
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
  const review = followUpReview.safeParse(hold.payload).data;
  const retry = hold.choices.length === 1 && hold.choices[0] === "retry";
  return (
    <section className="gs-hold" aria-label={`Decision: ${title}`}>
      <strong>{title}</strong>
      {review && <SourceComparison review={review} />}
      <p>{hold.reason}</p>
      <Identities payload={hold.payload} />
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
      {list.slice(0, 50).map((row) => {
        if (
          leadOnlyURL(row.value.scopeUrl?.value) ||
          Object.values(row.value).some((field) =>
            field.evidence.some((e) => leadOnlyURL(e.url)),
          )
        )
          return <li key={row.key}>{leadGap}</li>;
        return (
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
        );
      })}
      {list.length > 50 && <li>First 50 of {list.length}</li>}
    </ul>
  );
}

export function Trace({
  run,
  runs = [],
  revisions,
  prefix,
  node,
  decide,
  onShow,
}: {
  run: RunSnapshot;
  runs?: RunSnapshot[];
  revisions: Revisions;
  prefix: string[];
  node?: string;
  decide: (hold: Hold, choice: string, note: string) => Promise<void>;
  onShow: (path: readonly string[]) => void;
}) {
  const root = revisions[graphKey(run.graph, run.revision)];
  const at = node ? [...prefix, node] : prefix;
  // Activity covers all invocations of a card. Never submit a concrete item key.
  const activityPath = at.length
    ? at
        .slice(0, 32)
        .map((part) =>
          part.startsWith("item:")
            ? "item:*"
            : part.startsWith("pass:")
              ? "pass:*"
              : part,
        )
    : undefined;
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
      {root && (
        <HistoryPanel
          activityPath={activityPath}
          key={JSON.stringify([
            run.id,
            activityPath,
            run.state,
            run.trace.at(-1)?.sequence,
            run.holds.map((h) => h.id),
          ])}
          run={run}
          runs={runs.filter((r) => revisions[graphKey(r.graph, r.revision)])}
          title={(path, revision = run.revision) =>
            pathTitles(
              path,
              revisions[graphKey(run.graph, revision)],
              revisions,
            )
              .map((part, i) =>
                path[i] === "item:*"
                  ? "Each item"
                  : path[i] === "pass:*"
                    ? "All passes"
                    : part,
              )
              .join(" / ")
          }
          onShow={onShow}
        />
      )}
      {run.holds.map((h) => (
        <Decision
          key={h.path.join("/") + h.attempt}
          hold={h}
          closed={terminal(run)}
          title={pathTitles(h.path, root, revisions).join(" / ")}
          decide={decide}
        />
      ))}
      {run.reviewedChange && !prefix.length && !node && (
        <section className="gs-hold" aria-label="Follow-up decision">
          <strong>
            {run.reviewedChange.choice === "plan"
              ? "Planning approved"
              : "Dismissed before planning"}
          </strong>
          <SourceComparison review={run.reviewedChange.review} />
        </section>
      )}
      {run.incomplete && <IncompleteList {...run.incomplete} />}
      {run.experiments && !prefix.length && !node && (
        <section className="gs-hold" aria-label="Enrichment experiments">
          <h4>
            Enrichment experiments · {run.experiments.history.length} reviewed
          </h4>
          <p>{run.experiments.goal}</p>
          <small>
            {run.experiments.cohort || run.experiments.coverage.length > 0
              ? run.experiments.companies +
                " companies · " +
                run.experiments.held +
                " held"
              : "No measured coverage"}{" "}
            · Plans only · {run.experiments.stop ?? "Loop limit"}
          </small>
          {run.experiments.history.map(({ proposal: p, review }, i) => {
            const row = run.experiments?.coverage.find(
              (c) => c.kind === p.kind,
            );
            return (
              <details key={i} open={i === 0}>
                <summary>
                  {i + 1}. {p.question} · {words(review.verdict)}
                </summary>
                <p>{p.rationale}</p>
                {row && (
                  <p>
                    {words(row.kind)} · {row.unresolved} unresolved ·{" "}
                    {row.contrary + row.both} with contrary evidence
                  </p>
                )}
                <p>
                  <strong>Look for</strong> {p.field} · {p.source}
                </p>
                <p>
                  <strong>Match</strong> {p.identityCheck}
                </p>
                <p>
                  <strong>Alternative</strong> {p.alternative}
                </p>
                <p>
                  <strong>Disproof</strong> {p.disproof}
                </p>
                <p>
                  <strong>Test</strong> {p.experiment} · {p.metric}
                </p>
                <p>
                  <strong>Critic</strong> {review.reason}
                </p>
              </details>
            );
          })}
        </section>
      )}
      {!prefix.length && !node && root && (
        <CompanySummary run={run} graph={root} />
      )}
      {run.reviewedPackets?.map(({ choice, payload }, i) => (
        <section
          className="gs-hold"
          aria-label="Reviewed research packet"
          key={i}
        >
          <h4>Reviewed research packet · {words(choice)}</h4>
          {choice === "approved" && (
            <ResearchList
              run={run}
              payload={payload}
              question={packet.safeParse(payload).data?.market.question ?? ""}
            />
          )}
          <Packet payload={payload} reviewed />
        </section>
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
