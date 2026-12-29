"use client";
import { ArrowUp } from "lucide-react";
import { errorText } from "./client";
import { useRef, useState } from "react";
import type {
  GraphDefinition,
  GraphNode,
} from "../../../lib/workflow/contract";
import type { Proposal } from "./model";
import {
  ResearchBrief,
  exampleBrief,
  sampleQuestions,
  type BriefFields,
  type Example,
} from "./ResearchBrief";

// Compare the effective cards, not the model's description of its patch.
// A patch can replace the same card more than once.
function fields(node: GraphNode) {
  const entries = new Map<string, unknown>(Object.entries(node));
  if (node.kind === "operation") {
    entries.delete("config");
    for (const [name, value] of Object.entries(node.config))
      entries.set("config." + name, value);
  }
  return entries;
}

function cardEdits(previous: Map<string, GraphNode>, after: GraphNode[]) {
  const edited = new Map<
    string,
    { title: string; changes: { key: string; from: unknown; to: unknown }[] }
  >();
  for (const next of after) {
    const old = previous.get(next.id);
    if (!old) continue;
    const prior = fields(old);
    const proposed = fields(next);
    const changes = [];
    for (const key of new Set([...prior.keys(), ...proposed.keys()])) {
      const from = prior.get(key);
      const to = proposed.get(key);
      if (JSON.stringify(from) !== JSON.stringify(to))
        changes.push({ key, from, to });
    }
    if (changes.length) edited.set(next.id, { title: next.title, changes });
  }
  return edited;
}

function CardEdits({ edits }: { edits: ReturnType<typeof cardEdits> }) {
  const show = (value: unknown) =>
    value === undefined
      ? "Not set"
      : value === ""
        ? "Empty"
        : typeof value === "string"
          ? value
          : JSON.stringify(value, null, 2);
  return Array.from(edits, ([id, { title, changes }]) => (
    <details className="gs-assignment" key={id} open={edits.size === 1}>
      <summary>Changes {title}</summary>
      {changes.map(({ key, from, to }) => (
        <div className="gs-compare" key={key}>
          <h4>{key === "brief" ? "Card brief" : key}</h4>
          <div>
            <small>Current</small>
            <p>{show(from)}</p>
          </div>
          <div>
            <small>Proposed</small>
            <p>{show(to)}</p>
          </div>
        </div>
      ))}
    </details>
  ));
}

export function graphEdits(before: GraphDefinition, after: GraphDefinition) {
  const old = new Map(before.nodes.map((n) => [n.id, n]));
  const next = new Set(after.nodes.map((n) => n.id));
  const wires = (d: GraphDefinition) =>
    new Map(
      d.edges.map((e) => [
        [e.id, e.from.node, e.from.port, e.to.node, e.to.port].join("."),
        e.id,
      ]),
    );
  const from = wires(before),
    to = wires(after);
  return {
    added: after.nodes.filter((n) => !old.has(n.id)),
    removed: before.nodes.filter((n) => !next.has(n.id)),
    edited: cardEdits(old, after.nodes),
    addedWires: new Set(
      [...to].filter(([key]) => !from.has(key)).map(([, id]) => id),
    ),
    removedWires: new Set(
      [...from].filter(([key]) => !to.has(key)).map(([, id]) => id),
    ),
    renamed: before.name !== after.name,
  };
}
type Edits = ReturnType<typeof graphEdits>;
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
    addedWires || lostWires
      ? `${plural(addedWires, "connection")} added, ${lostWires} removed`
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
  const { roles, sectors, omissions } = review;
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
                (role.pages.length ? "Listed pages only" : "Any public site")}
            </p>
          )}
          {role.pages.length > 0 && <p>Pages · {role.pages.join(", ")}</p>}
          {role.tools.length > 0 && <p>Tools · {role.tools.join(", ")}</p>}
          {role.lookups.map(({ name, input, description }) => (
            <p key={name}>
              Lookup · {name} on {input} · {description}
            </p>
          ))}
          {role.skills.length > 0 && <p>Skills · {role.skills.join(", ")}</p>}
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
          <dl className="gs-handoffs" aria-label={"Routes from " + role.title}>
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
                          aria-label={"Inspect " + to.title + " from " + port}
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
  );
}

export function RunReview({
  number,
  revision,
  reason,
  simulated,
  testData,
  ask,
}: {
  number: number;
  revision: number;
  reason?: string;
  simulated?: boolean;
  testData: boolean;
  ask: (question: string) => Promise<void>;
}) {
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const unavailable =
    reason ||
    (testData && !simulated
      ? "This test workspace has no planning model connected."
      : "");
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
            if (busy || question.trim().length < 3) return;
            setBusy(true);
            setIssue("");
            try {
              await ask(question.trim());
            } catch (error) {
              setIssue(errorText(error));
            } finally {
              setBusy(false);
            }
          }}
        >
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
          <small>
            {simulated
              ? "Scripted model · Test data only"
              : "Planning costs up to $1 per request"}
          </small>
          {issue && <p role="alert">{issue}</p>}
          <button
            className="primary"
            disabled={busy || question.trim().length < 3}
          >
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
  testData,
  simulated,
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
  testData: boolean;
  simulated?: boolean;
  ask: (
    goal: string,
    brief?: BriefFields,
    prior?: Proposal,
    agents?: boolean,
  ) => Promise<void>;
  apply: () => Promise<void>;
  dismiss: () => void;
}) {
  const [goal, setGoal] = useState("");
  const [sample, setSample] = useState<Example>();
  const changeGoal = (text: string, example?: Example) => {
    setGoal(text);
    setSample(example);
  };
  const [editing, setEditing] = useState<Proposal | null>(null);
  const [revision, setRevision] = useState("");
  const [busy, setBusy] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [mode, setMode] = useState<"Workflow" | "Agent graph" | "Samples">(
    "Workflow",
  );
  const agentGraph = mode === "Agent graph";
  const samples = mode === "Samples";
  return (
    <section
      className="gs-eve"
      aria-label="Eve"
      data-stage={proposal ? "review" : empty && !planning ? "start" : "edit"}
    >
      {empty && planning && (
        <section hidden={!!proposal}>
          <ResearchBrief
            goal={goal}
            sample={sample}
            fixture={testData}
            busy={busy}
            close={() => setPlanning(false)}
            submit={async (question, brief) => {
              setBusy(true);
              try {
                await ask(question, brief);
              } finally {
                setBusy(false);
              }
            }}
          />
          {reply && <p role="alert">{reply}</p>}
        </section>
      )}
      {proposal ? (
        <div className="gs-proposal">
          <div
            className="gs-proposal-body"
            tabIndex={0}
            role="region"
            aria-label="Proposed changes"
          >
            <small>
              {proposal.source === "sample"
                ? "Research sample"
                : proposal.source === "simulation"
                  ? "Eve · Simulated model"
                  : "Eve"}{" "}
              · Preview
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
                  await ask(
                    revision.trim(),
                    undefined,
                    proposal,
                    empty && agentGraph,
                  );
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
                  maxLength={agentGraph && empty ? 465 : 500}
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
              <small>
                {proposal.source === "simulation"
                  ? "Simulated model"
                  : "Up to $1 for this turn"}{" "}
                · Nothing is saved.
              </small>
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
                    changeGoal("");
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Apply
              </button>
              {proposal.source !== "sample" && (
                <button
                  disabled={busy}
                  onClick={() => {
                    setRevision("");
                    setEditing(proposal);
                  }}
                >
                  Revise
                </button>
              )}
              <button disabled={busy} onClick={dismiss}>
                Dismiss
              </button>
            </div>
          )}
        </div>
      ) : empty && planning ? null : (
        <>
          {empty && (
            <>
              <h2>What should Eve build?</h2>
              <div className="gs-intent" role="group" aria-label="Graph type">
                {(["Workflow", "Agent graph", "Samples"] as const).map(
                  (item) => (
                    <button
                      key={item}
                      disabled={busy}
                      aria-pressed={mode === item}
                      onClick={() => {
                        if (item === mode) return;
                        dismiss();
                        setMode(item);
                        if (sample) changeGoal("");
                      }}
                    >
                      {item}
                    </button>
                  ),
                )}
              </div>
            </>
          )}
          {reply && <p role="status">{reply}</p>}
          {busy ? (
            <p role="status">
              {sample ? "Preparing sample…" : "Eve is working…"}
            </p>
          ) : (
            about && <p>Changing “{about}”</p>
          )}
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (goal.trim().length < 3) return;
              setBusy(true);
              try {
                await ask(
                  goal,
                  empty && sample ? exampleBrief(sample) : undefined,
                  undefined,
                  empty && agentGraph,
                );
              } finally {
                setBusy(false);
              }
            }}
          >
            {empty ? (
              <textarea
                rows={3}
                aria-label="Ask Eve to change this graph"
                placeholder={
                  agentGraph
                    ? "Describe the decision, the sources agents can use and what should change the handoff."
                    : samples
                      ? "Choose a research sample below, or describe a different task."
                      : "Describe a workflow or sketch an idea. What starts it, what decisions matter and what should it return?"
                }
                value={goal}
                maxLength={agentGraph && empty ? 465 : 500}
                onChange={(e) => changeGoal(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault();
                    if (!busy && !disabled)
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
                      : "Describe a change to this workflow"
                  }
                  value={goal}
                  maxLength={agentGraph && empty ? 465 : 500}
                  onChange={(e) => changeGoal(e.target.value)}
                />
              </>
            )}
            <button
              className="gs-icon"
              aria-label={empty && sample ? "Preview sample" : "Ask Eve"}
              disabled={
                busy ||
                disabled ||
                goal.trim().length < 3 ||
                (empty && agentGraph && goal.length > 465)
              }
            >
              <ArrowUp size={14} />
            </button>
          </form>
          {empty && agentGraph && simulated && (
            <div className="gs-starters">
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  changeGoal(
                    "Compare dispatch and returns for the same supplier. Check https://linen.example/dispatch and https://linen.example/returns",
                  )
                }
              >
                Load fictional brief
              </button>
            </div>
          )}
          {empty && agentGraph && (
            <p>
              Use your own records or approved sources. Edit each agent, its
              tools and its connections before running.
              {simulated &&
                " This simulation takes two or three fictional page URLs."}
            </p>
          )}
          {empty && mode === "Workflow" && (
            <p>
              Preview a graph, edit its steps and decide when to run it. You can
              also start manually with <b>Add step</b>.
            </p>
          )}
          {empty && samples && (
            <section className="gs-starters" aria-label="Research examples">
              <h4>Research samples</h4>
              <button
                type="button"
                disabled={busy}
                onClick={() => changeGoal(sampleQuestions.food, "food")}
              >
                Ice cream orders
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => changeGoal(sampleQuestions.service, "service")}
              >
                Field service billing
              </button>
              <button
                className="gs-quiet"
                type="button"
                disabled={busy || disabled}
                onClick={() => setPlanning(true)}
              >
                Search criteria
              </button>
            </section>
          )}
          {empty && sample ? (
            <p>Sample selected · Edit the question to use Eve.</p>
          ) : testData ? (
            <p>
              {simulated
                ? "Test data · Eve uses a scripted model. Live models are off."
                : "Test data · Choose Samples or add steps manually. Live models are off."}
            </p>
          ) : (
            <p>
              Planning costs up to $1 per request. Review changes before
              applying.
            </p>
          )}
        </>
      )}
    </section>
  );
}
