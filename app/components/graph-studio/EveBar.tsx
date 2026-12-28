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
    <section className="gs-eve" aria-label="Eve">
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
        <div>
          <strong>{proposal.proposal.summary}</strong>
          <ul>
            {[...describe(proposal), ...proposal.proposal.assumptions].map(
              (x) => (
                <li key={x}>{x}</li>
              ),
            )}
          </ul>
          <div className="gs-line">
            <button
              className="primary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                await apply();
                setBusy(false);
                setGoal("");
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
          {reply && <p role="status">{reply}</p>}
          {busy ? (
            <p role="status">Eve is working…</p>
          ) : (
            about && <p>Changing “{about}”</p>
          )}
          {empty && (
            <section className="gs-starters" aria-label="Research examples">
              <button
                className="gs-quiet"
                type="button"
                disabled={busy}
                onClick={() => setGoal(sampleQuestions.food)}
              >
                Ice cream orders
              </button>
              <button
                className="gs-quiet"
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
            <span>Eve</span>
            <input
              aria-label="Ask Eve to change this graph"
              placeholder={
                about
                  ? "Say what this step should do"
                  : empty
                    ? "Which companies and what should I check?"
                    : "Describe a market plan or a change"
              }
              value={goal}
              maxLength={500}
              onChange={(e) => setGoal(e.target.value)}
            />
            <button
              className="gs-icon"
              aria-label="Ask Eve"
              disabled={busy || disabled || goal.trim().length < 3}
            >
              <ArrowUp size={14} />
            </button>
          </form>
        </>
      )}
    </section>
  );
}
