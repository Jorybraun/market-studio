"use client";
import Link from "next/link";
import { ArrowUp, Bot } from "lucide-react";
import { errorText } from "./client";
import { useMemo, useRef, useState } from "react";
import type { GraphNode, TraceEvent } from "../../../lib/workflow/contract";
import { CardEdits, type Edits } from "./GraphChanges";
import type { Proposal } from "./model";
function describe({ proposal, preview }: Proposal, edits: Edits) {
  const { added: nodes, removed } = edits;
  const addedWires = edits.addedWires.size,
    lostWires = edits.removedWires.size;
  const count = (type: string) =>
    proposal.changes.filter((c) => c.type === type).length;
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  return [
    ...proposal.changes.flatMap((c) =>
      c.type === "setDashboard"
        ? [
            "Dashboard · " +
              c.view.title +
              " · " +
              c.view.metric +
              " · " +
              c.view.population,
          ]
        : [],
    ),
    edits.renamed ? "Renames graph to " + preview.name : "",
    nodes.length ? "Adds " + nodes.map((n) => n.title).join(", ") : "",
    removed.length ? "Removes " + removed.map((n) => n.title).join(", ") : "",
    proposal.subgraphs.length
      ? "Creates graph " + proposal.subgraphs.map((g) => g.name).join(", ")
      : "",
    proposal.data.length
      ? "Creates data " + proposal.data.map((d) => d.name).join(", ")
      : "",
    addedWires || lostWires || edits.changedWires.size
      ? `${plural(addedWires, "connection")} added, ${edits.changedWires.size} rewired, ${lostWires} removed`
      : "",
    count("setPorts")
      ? "Inputs · " + (Object.keys(preview.inputs).join(", ") || "None")
      : "",
    count("setPorts")
      ? "Returns · " + (Object.keys(preview.outputs).join(", ") || "None")
      : "",
  ].filter(Boolean);
}

function ResearchPreview({
  review,
}: {
  review: NonNullable<Proposal["marketReview"]>;
}) {
  const { roles, sectors, sources = [], omissions } = review;
  const cards = useRef(new Map<string, HTMLDetailsElement>());
  const keys = new Set(roles.map((role) => role.graph + "/" + role.step));
  function inspect(key: string) {
    const card = cards.current.get(key);
    if (!card) return;
    card.open = true;
    card.querySelector("summary")?.focus({ preventScroll: true });
    card.scrollIntoView({ block: "nearest" });
  }
  return (
    <>
      {sources.length > 0 && (
        <details className="gs-changes" open>
          <summary>Proposed sources</summary>
          <p>
            Review the scope before running. Access, coverage and results are
            unverified.
          </p>
          {sources.map(({ graph, step, title, why, against, selections }) => (
            <section className="gs-assignment" key={graph + "/" + step}>
              <h3>{title}</h3>
              <small>
                {graph} / {step}
              </small>
              {why && <p>{why}</p>}
              {selections.map(({ name, scope, issue }, index) => (
                <div key={index}>
                  <strong>{name}</strong>
                  {issue && <p>{issue}</p>}
                  <ul>
                    {scope.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                </div>
              ))}
              {against.length > 0 && (
                <p>Contrary terms · {against.join(", ")}</p>
              )}
            </section>
          ))}
        </details>
      )}
      {(!!roles.length || !!sectors.length || !!omissions.length) && (
        <details className="gs-changes" open={roles.length > 0}>
          <summary>
            {roles.length} {roles.length === 1 ? "specialist" : "specialists"}
            {omissions.length > 0 &&
              " · " + omissions.length + " missing research steps"}
          </summary>
          {sectors.length > 0 && (
            <>
              <h3>GB registry scope</h3>
              {sectors.map(({ code, label, uses }) => (
                <p key={code}>
                  {code} {label}
                  <br />
                  <small>{uses.join(" · ")}</small>
                </p>
              ))}
            </>
          )}
          {roles.map((role) => (
            <details
              className="gs-assignment"
              key={role.graph + "/" + role.step}
              ref={(card) => {
                const key = role.graph + "/" + role.step;
                if (card) cards.current.set(key, card);
                else cards.current.delete(key);
              }}
            >
              <summary>{role.title}</summary>
              <small>
                {role.graph} / {role.step}
              </small>
              <p>{role.goal}</p>
              {role.site && <p>Site · {role.site}</p>}
              {role.tools.includes("read-page") && (
                <p>
                  Sites ·{" "}
                  {role.sites.join(", ") ||
                    (role.pages.length
                      ? "Listed pages only"
                      : "Any public site")}
                </p>
              )}
              {role.pages.length > 0 && <p>Pages · {role.pages.join(", ")}</p>}
              {role.tools.length > 0 && <p>Tools · {role.tools.join(", ")}</p>}
              {role.lookups.map(({ name, input, description }) => (
                <p key={name}>
                  Lookup · {name} on {input} · {description}
                </p>
              ))}
              {role.skills.length > 0 && (
                <p>Skills · {role.skills.join(", ")}</p>
              )}
              {role.inputs.length > 0 && (
                <p>
                  Inputs ·{" "}
                  {role.inputs
                    .map(
                      (v) =>
                        v.name +
                        (v.type === v.name ? "" : " (" + v.type + ")") +
                        (v.required ? "" : " optional"),
                    )
                    .join(", ")}
                </p>
              )}
              {role.assumptions.map((assumption, index) => (
                <p key={"assumption-" + index}>Assumption · {assumption}</p>
              ))}
              <dl
                className="gs-handoffs"
                aria-label={"Routes from " + role.title}
              >
                {role.handoffs.map(({ port, type, meaning, targets }) => (
                  <div key={port}>
                    <dt>
                      {port} <small>{type === port ? "" : type}</small>
                    </dt>
                    {meaning && <dd>{meaning}</dd>}
                    {targets.map((to) => {
                      const key = role.graph + "/" + to.node;
                      return (
                        <dd key={to.node + "/" + to.port}>
                          <span aria-hidden="true">→ </span>
                          {keys.has(key) ? (
                            <button
                              type="button"
                              aria-label={
                                "Inspect " + to.title + " from " + port
                              }
                              onClick={() => inspect(key)}
                            >
                              {to.title}
                            </button>
                          ) : (
                            to.title
                          )}{" "}
                          · {to.port}
                        </dd>
                      );
                    })}
                  </div>
                ))}
              </dl>
              {role.stopConditions.map((stop, index) => (
                <p key={index}>Stop · {stop}</p>
              ))}
              {role.spendingLimitCents !== null && (
                <p>
                  Card limit · ${(role.spendingLimitCents / 100).toFixed(2)}
                  {role.maxSteps && " · " + role.maxSteps + " steps"}
                </p>
              )}
            </details>
          ))}
          {omissions.length > 0 && (
            <>
              <h3>For a full market investigation</h3>
              <ul>
                {omissions.map((gap) => (
                  <li key={gap}>{gap}</li>
                ))}
              </ul>
            </>
          )}
          {sectors.length > 0 && (
            <small>A registry label alone cannot confirm company fit.</small>
          )}
        </details>
      )}
    </>
  );
}

export function RunReview({
  number,
  revision,
  nodes,
  trace,
  reason,
  ask,
}: {
  number: number;
  revision: number;
  nodes: GraphNode[];
  trace: TraceEvent[];
  reason?: string;
  ask: (question: string, selected?: string) => Promise<void>;
}) {
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const [focus, setFocus] = useState("");
  const observed = useMemo(() => {
    const latest = new Map<string, TraceEvent>();
    for (const event of trace) {
      if (event.path.length !== 1) continue;
      const id = event.path[0];
      if ((latest.get(id)?.sequence ?? -1) < event.sequence)
        latest.set(id, event);
    }
    return latest;
  }, [trace]);
  const current = observed.get(focus);
  const disabled = busy || question.trim().length < 3 || (!!focus && !current);
  const unavailable = reason;
  return (
    <details className="gs-eve gs-supervise">
      <summary>Review run {number} with Eve</summary>
      {unavailable ? (
        <p role="status">{unavailable}</p>
      ) : (
        <form
          aria-label="Review this run"
          onSubmit={async (e) => {
            e.preventDefault();
            if (disabled) return;
            setBusy(true);
            setIssue("");
            try {
              await ask(question.trim(), focus || undefined);
            } catch (error) {
              setIssue(errorText(error));
            } finally {
              setBusy(false);
            }
          }}
        >
          <label>
            Card Eve may edit
            <select
              value={focus}
              disabled={busy}
              onChange={(e) => {
                setFocus(e.target.value);
                setIssue("");
              }}
            >
              <option value="">Any one observed card</option>
              {nodes.map((node) => (
                <option key={node.id} value={node.id}>
                  {node.title} · {node.id}
                </option>
              ))}
            </select>
          </label>
          {focus && (
            <small role="status">
              {current
                ? [
                    current.status,
                    current.port && "Output " + current.port,
                    current.attempt > 0 && "Attempt " + current.attempt,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : "No event recorded for this card yet."}
            </small>
          )}
          <label>
            What should Eve investigate in run {number}?
            <textarea
              rows={3}
              value={question}
              disabled={busy}
              maxLength={500}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask about a failed step, a skipped path or a possible repair."
            />
          </label>
          <p>
            Eve sees the saved graph at r{revision} and a summary of paths,
            attempts and costs. The summary omits raw errors and results. Check
            suggestions against the trace. Nothing is applied or rerun.
          </p>
          <small>Planning costs up to $1 per request</small>
          {issue && <p role="alert">{issue}</p>}
          <button className="primary" disabled={disabled}>
            {busy ? "Reviewing…" : "Ask Eve about this run"}
          </button>
        </form>
      )}
    </details>
  );
}

export function EveBar({
  edits,
  proposal,
  reviewed,
  reply,
  disabled,
  empty,
  unavailable,
  addAgent,
  about,
  ask,
  apply,
  dismiss,
}: {
  edits?: Edits;
  proposal: Proposal | null;
  reviewed?: { number: number; revision: number };
  reply: string;
  disabled: boolean;
  about?: string;
  empty: boolean;
  unavailable?: string;
  addAgent?: () => void;
  ask: (goal: string, prior?: Proposal) => Promise<void>;
  apply: () => Promise<void>;
  dismiss: () => void;
}) {
  const [goal, setGoal] = useState("");
  const [editing, setEditing] = useState<Proposal | null>(null);
  const [revision, setRevision] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <section
      className="gs-eve"
      aria-label="Eve"
      data-stage={proposal ? "review" : empty ? "start" : "edit"}
    >
      {proposal ? (
        <div className="gs-proposal">
          <div
            className="gs-proposal-body"
            tabIndex={0}
            role="region"
            aria-label="Proposed changes"
          >
            <small>
              Eve · Preview
              {reviewed && ` · Run ${reviewed.number} · r${reviewed.revision}`}
            </small>
            <h2>{proposal.proposal.summary}</h2>
            {proposal.marketReview && (
              <ResearchPreview review={proposal.marketReview} />
            )}
            <details
              className="gs-changes"
              open={!proposal.proposal.subgraphs.length}
            >
              <summary>Graph changes</summary>
              {edits && <CardEdits edits={edits.edited} />}
              <ul>
                {edits &&
                  describe(proposal, edits).map((x, i) => <li key={i}>{x}</li>)}
              </ul>
            </details>
            {proposal.proposal.assumptions.length > 0 && (
              <>
                <h3>Assumptions and limits</h3>
                <ul>
                  {proposal.proposal.assumptions.map((x, i) => (
                    <li key={i}>{x}</li>
                  ))}
                </ul>
              </>
            )}
          </div>
          {editing === proposal ? (
            <form
              className="gs-proposal-actions gs-revise"
              onSubmit={async (e) => {
                e.preventDefault();
                if (busy || revision.trim().length < 3) return;
                setBusy(true);
                try {
                  await ask(revision.trim(), proposal);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <label>
                What should Eve change?
                <textarea
                  rows={3}
                  disabled={busy}
                  maxLength={500}
                  value={revision}
                  onChange={(e) => setRevision(e.target.value)}
                />
              </label>
              {reviewed && (
                <small>
                  Revisions use this preview. Eve will not inspect the run
                  again.
                </small>
              )}
              {reply && <p role="alert">{reply} The preview is unchanged.</p>}
              <small>Up to $1 for this turn · Nothing is saved.</small>
              <div className="gs-line">
                <button
                  type="submit"
                  className="primary"
                  disabled={busy || revision.trim().length < 3}
                >
                  {busy ? "Revising…" : "Update preview"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setEditing(null)}
                >
                  Back
                </button>
              </div>
            </form>
          ) : (
            <div className="gs-line gs-proposal-actions">
              <button
                className="primary"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await apply();
                    setGoal("");
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Apply
              </button>
              <button
                disabled={busy}
                onClick={() => {
                  setRevision("");
                  setEditing(proposal);
                }}
              >
                Revise
              </button>
              <button disabled={busy} onClick={dismiss}>
                Dismiss
              </button>
            </div>
          )}
        </div>
      ) : (
        <>
          {empty && (
            <>
              <h2>What do you want to achieve?</h2>
              <p className="gs-prompt-hint">
                Eve will propose an editable agent graph. For research, Eve
                chooses sources and explains why.
              </p>
            </>
          )}
          {unavailable && (
            <p className="gs-offline" role="status">
              {unavailable}
            </p>
          )}
          {reply && <p role="status">{reply}</p>}
          {busy ? (
            <p role="status">Eve is working…</p>
          ) : (
            about && <p>Changing “{about}”</p>
          )}
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (busy || disabled || unavailable || goal.trim().length < 3)
                return;
              setBusy(true);
              try {
                await ask(goal.trim());
              } finally {
                setBusy(false);
              }
            }}
          >
            {empty ? (
              <textarea
                rows={3}
                aria-label="Goal for Eve"
                placeholder="Describe the outcome you want and any constraints."
                disabled={busy}
                value={goal}
                maxLength={500}
                onChange={(e) => setGoal(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault();
                    if (!busy && !disabled && !unavailable)
                      e.currentTarget.form?.requestSubmit();
                  }
                }}
              />
            ) : (
              <>
                <span>Eve</span>
                <input
                  aria-label="Ask Eve to change this graph"
                  placeholder={
                    about
                      ? "Say what this step should do"
                      : "Describe a change to this graph"
                  }
                  value={goal}
                  maxLength={500}
                  onChange={(e) => setGoal(e.target.value)}
                />
              </>
            )}
            <button
              className="gs-icon"
              aria-label="Ask Eve"
              disabled={
                busy || disabled || !!unavailable || goal.trim().length < 3
              }
            >
              <ArrowUp size={14} />
            </button>
          </form>
          {empty && (
            <div className="gs-manual">
              {addAgent && (
                <button
                  type="button"
                  disabled={busy || disabled}
                  onClick={addAgent}
                >
                  <Bot size={16} aria-hidden /> Add agent
                </button>
              )}
              <Link prefetch={false} href="/ingest?new&manual">
                Set up sources manually
              </Link>
            </div>
          )}
          <p>
            {unavailable
              ? "No request sent. You can still edit the graph by hand."
              : "Planning costs up to $1 per request. Review the proposal before applying. Nothing runs automatically."}
          </p>
        </>
      )}
    </section>
  );
}
