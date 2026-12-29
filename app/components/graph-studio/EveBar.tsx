"use client";
import { ArrowUp } from "lucide-react";
import { useState } from "react";
import type { Proposal } from "./model";
import {
  ResearchBrief,
  exampleBrief,
  sampleQuestions,
  type BriefFields,
  type Example,
} from "./ResearchBrief";

function describe({ proposal, preview }: Proposal) {
  const nodes = proposal.changes.flatMap((c) =>
    c.type === "addNode" ? [c.node.title] : [],
  );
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
    nodes.length ? "Adds " + nodes.join(", ") : "",
    ...proposal.changes.flatMap((c) =>
      c.type === "replaceNode" ? ["Changes " + c.node.title] : [],
    ),
    proposal.subgraphs.length
      ? "Creates graph " + proposal.subgraphs.map((g) => g.name).join(", ")
      : "",
    proposal.data.length
      ? "Creates data " + proposal.data.map((d) => d.name).join(", ")
      : "",
    `${plural(count("connect"), "connection")} added, ${count("disconnect")} removed`,
    count("setPorts")
      ? "Returns " + Object.keys(preview.outputs).join(", ")
      : "",
  ].filter(Boolean);
}

export function EveBar({
  proposal,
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
  proposal: Proposal | null;
  reply: string;
  disabled: boolean;
  about?: string;
  empty: boolean;
  testData: boolean;
  simulated?: boolean;
  ask: (goal: string, brief?: BriefFields) => Promise<void>;
  apply: () => Promise<void>;
  dismiss: () => void;
}) {
  const [goal, setGoal] = useState("");
  const [sample, setSample] = useState<Example>();
  const changeGoal = (text: string, example?: Example) => {
    setGoal(text);
    setSample(example);
  };
  const [busy, setBusy] = useState(false);
  const [planning, setPlanning] = useState(false);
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
            </small>
            <h2>{proposal.proposal.summary}</h2>
            <details
              className="gs-changes"
              open={!proposal.proposal.subgraphs.length}
            >
              <summary>Graph changes</summary>
              <ul>
                {describe(proposal).map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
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
            <button disabled={busy} onClick={dismiss}>
              Dismiss
            </button>
          </div>
        </div>
      ) : empty && planning ? null : (
        <>
          {empty && <h2>What should Eve build?</h2>}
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
                );
              } finally {
                setBusy(false);
              }
            }}
          >
            {empty ? (
              <textarea
                rows={2}
                aria-label="Ask Eve to change this graph"
                placeholder="Which companies should I find, and what should I check?"
                value={goal}
                maxLength={500}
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
                      : "Describe a market plan or a change"
                  }
                  value={goal}
                  maxLength={500}
                  onChange={(e) => changeGoal(e.target.value)}
                />
              </>
            )}
            <button
              className="gs-icon"
              aria-label={empty && sample ? "Preview sample" : "Ask Eve"}
              disabled={busy || disabled || goal.trim().length < 3}
            >
              <ArrowUp size={14} />
            </button>
          </form>
          {empty && (
            <section className="gs-starters" aria-label="Research examples">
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
                : "Test data · Choose an example or set criteria. Live models are off."}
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
