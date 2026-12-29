"use client";
import { ArrowUp } from "lucide-react";
import { useState } from "react";
import type { Proposal } from "./model";
import {
  ResearchBrief,
  exampleBrief,
  sampleQuestions,
  type BriefFields,
} from "./ResearchBrief";

function describe({ proposal, preview }: Proposal) {
  const nodes = proposal.changes.flatMap((c) =>
    c.type === "addNode" ? [c.node.title] : [],
  );
  const count = (type: string) =>
    proposal.changes.filter((c) => c.type === type).length;
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  return [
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
  ask: (goal: string, brief?: BriefFields) => Promise<void>;
  apply: () => Promise<void>;
  dismiss: () => void;
}) {
  const [goal, setGoal] = useState("");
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
            <small>Eve · Preview</small>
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
                  setGoal("");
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
            <p role="status">Eve is working…</p>
          ) : (
            about && <p>Changing “{about}”</p>
          )}
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (goal.trim().length < 3) return;
              setBusy(true);
              try {
                await ask(goal, empty ? exampleBrief(goal) : undefined);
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
                onChange={(e) => setGoal(e.target.value)}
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
                  onChange={(e) => setGoal(e.target.value)}
                />
              </>
            )}
            <button
              className="gs-icon"
              aria-label="Ask Eve"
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
                onClick={() => setGoal(sampleQuestions.food)}
              >
                Ice cream orders
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setGoal(sampleQuestions.service)}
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
          {empty && testData && (
            <p>
              Test data · Choose an example or set criteria. Live models are
              off.
            </p>
          )}
        </>
      )}
    </section>
  );
}
