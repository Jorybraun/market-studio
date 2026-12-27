import { useState } from "react";
import { api } from "../../client";
import type {
  TemplateCommand,
  TemplateState,
} from "../../../lib/ingest/templates";
import {
  latestThreads,
  nextStep,
  outcomes,
  type Outcome,
} from "../../../lib/ingest/template-outcomes";

type Submit = (command: TemplateCommand) => void;
type Row = TemplateState["evidence"][number];
type Change = NonNullable<TemplateState["proposal"]>;

function Baseline({ submit }: { submit: Submit }) {
  return (
    <form
      className="form"
      onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        submit({
          action: "create",
          subject: String(fields.get("subject")),
          body: String(fields.get("body")),
          question: String(fields.get("question")),
        });
      }}
    >
      <small>
        Save reusable copy for this ICP only. Leave out names, addresses and
        prospect details.
      </small>
      <label>
        Subject
        <input name="subject" required minLength={3} maxLength={120} />
      </label>
      <label>
        Body
        <textarea
          rows={3}
          name="body"
          required
          minLength={3}
          maxLength={1200}
        />
      </label>
      <label>
        Closing question
        <textarea name="question" required minLength={3} maxLength={240} />
      </label>
      <button>Save template v1</button>
    </form>
  );
}

function Observation({
  state,
  submit,
}: {
  state: TemplateState;
  submit: Submit;
}) {
  const [previous, setPrevious] = useState("");
  const latest = latestThreads(state.evidence);
  const prior = latest.get(previous);
  const today = new Date().toISOString().slice(0, 10);
  return (
    <details>
      <summary>Record manual outcome</summary>
      <form
        key={previous}
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          submit({
            action: "record",
            template: String(fields.get("template")),
            number: String(fields.get("number")),
            correction: fields.get("correction")?.toString() || undefined,
            reference: prior?.reference ?? String(fields.get("reference")),
            sent: prior?.sent ?? String(fields.get("sent")),
            observed: String(fields.get("observed")),
            outcome: fields.get("outcome") as Outcome,
            manual: true,
            previous: prior?.id,
          });
        }}
      >
        <small>
          One matched company per template version. Use a private, non-personal
          reference to the actual email thread. Dates in UTC.
        </small>
        {!!latest.size && (
          <label>
            Thread
            <select
              value={previous}
              onChange={(e) => setPrevious(e.target.value)}
            >
              <option value="">New manual send record</option>
              {[...latest.values()].map((row) => (
                <option key={row.id} value={row.reference}>
                  {row.reference} · {row.account} · v
                  {row.template.split(":").at(-1)}
                  {row.suppressed && " · suppressed"}
                </option>
              ))}
            </select>
          </label>
        )}
        {prior?.suppressed && (
          <small>
            Corrections only. Stops stay in place on the original account and
            follow a corrected stop to the new account.
          </small>
        )}
        <label>
          Template used
          <select
            name="template"
            defaultValue={prior?.template ?? state.templates.at(-1)?.id}
          >
            {state.templates.map((t) => (
              <option key={t.id} value={t.id}>
                v{t.revision} · {t.question}
              </option>
            ))}
          </select>
        </label>
        <label>
          GB company number
          <input
            name="number"
            defaultValue={prior?.number}
            required
            minLength={8}
            maxLength={8}
          />
        </label>
        {prior ? (
          <label>
            Reason if correcting company or template
            <input name="correction" minLength={3} maxLength={300} />
          </label>
        ) : (
          <>
            <label>
              Thread reference
              <input name="reference" required minLength={3} maxLength={64} />
            </label>
            <label>
              Sent manually
              <input name="sent" type="date" required max={today} />
            </label>
          </>
        )}
        <label>
          Observed on
          <input
            name="observed"
            type="date"
            defaultValue={prior?.suppressed ? prior.observed : ""}
            readOnly={prior?.suppressed}
            required
            min={prior?.sent}
            max={today}
          />
        </label>
        <label>
          Outcome
          <select
            name="outcome"
            defaultValue={prior?.suppressed ? prior.outcome : ""}
            required
          >
            <option value="" disabled>
              Choose an outcome
            </option>
            {Object.entries(outcomes).map(([id, label]) => (
              <option
                key={id}
                value={id}
                disabled={prior?.suppressed && prior.outcome !== id}
              >
                {label}
              </option>
            ))}
          </select>
        </label>
        <small>
          Opt-outs and agency restrictions override interest and stop the
          account across workflows.
        </small>
        <label className="line">
          <input type="checkbox" required />I checked the real manual send, ICP
          fit and result. No simulations.
        </label>
        <button>Save observation</button>
      </form>
    </details>
  );
}

function Difference({ change, evidence }: { change: Change; evidence: Row[] }) {
  return (
    <>
      <p>
        <b>Before</b> · {change.before}
        <br />
        <b>Proposed</b> · {change.after}
      </p>
      <small>
        {change.why} Threads:{" "}
        {evidence
          .filter((row) => change.supporting.includes(row.id))
          .map((row) => row.reference)
          .join(", ")}
        .
      </small>
    </>
  );
}

function Review({
  state,
  change,
  submit,
}: {
  state: TemplateState;
  change: Change;
  submit: Submit;
}) {
  const [reason, setReason] = useState("");
  return (
    <div className="form">
      <Difference change={change} evidence={state.evidence} />
      <label>
        Decision reason
        <textarea
          value={reason}
          maxLength={300}
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      <div className="line wrap">
        {(["reject", "accept"] as const).map((choice) => (
          <button
            key={choice}
            disabled={reason.trim().length < 3}
            onClick={() =>
              submit({ action: "review", proposal: change.id, choice, reason })
            }
          >
            {choice === "accept"
              ? "Adopt as v" + (state.templates.length + 1)
              : "Reject"}
          </button>
        ))}
      </div>
    </div>
  );
}

function History({ state }: { state: TemplateState }) {
  return (
    <details>
      <summary>Evidence & decisions</summary>
      {state.templates.map((t) => (
        <section key={t.id}>
          <h3>
            v{t.revision} · {t.at.slice(0, 10)}
          </h3>
          <p>{t.question}</p>
          {state.evidence
            .filter((row) => row.template === t.id)
            .map((row) => (
              <p key={row.id}>
                {row.reference} · {row.account}
                <small>
                  Sent {row.sent} · {row.observed}: {outcomes[row.outcome]}
                  {row.previous && " (update)"}
                </small>
                {row.correction && <small>Correction: {row.correction}</small>}
                <small>
                  {row.suppressed
                    ? "Account suppressed"
                    : nextStep(row.outcome)}
                </small>
              </p>
            ))}
          {state.reviews
            .filter((r) => r.change.template === t.id)
            .map((r) => (
              <div key={r.id}>
                <Difference change={r.change} evidence={state.evidence} />
                <p>
                  <b>{r.choice === "accept" ? "Adopted" : "Rejected"}</b> ·{" "}
                  {r.reason}
                </p>
                <small>
                  {r.operator} · {r.at}
                </small>
              </div>
            ))}
        </section>
      ))}
    </details>
  );
}

export function TemplateLearning({ version }: { version: number }) {
  const [state, setState] = useState<TemplateState>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const current = state?.templates.at(-1);
  const last = state?.evidence.at(-1);
  async function submit(command: TemplateCommand) {
    setBusy(true);
    setError("");
    try {
      setState(
        await api<TemplateState>(
          "templates",
          { version, command },
          "/api/ingest",
        ),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not open templates.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      className="surface"
      style={{ overflowWrap: "anywhere" }}
      onToggle={(event) => {
        if (event.currentTarget.open && !busy) void submit({ action: "view" });
      }}
    >
      <summary>Email template · manual review</summary>
      <p>0 verified commercial outcomes. Nothing sends from Studio.</p>
      {error && (
        <p role="alert">
          {error}{" "}
          <button onClick={() => submit({ action: "view" })}>Reload</button>
        </p>
      )}
      {busy && <small role="status">Updating…</small>}
      {state && (
        <fieldset className="form" disabled={busy}>
          {current && (
            <div>
              <b>
                v{current.revision} · {current.subject}
              </b>
              <p style={{ whiteSpace: "pre-wrap" }}>{current.body}</p>
              <p>{current.question}</p>
              <small>
                v{current.revision} · {state.qualified} qualified replies ·{" "}
                {state.attempts} accounts recorded
              </small>
            </div>
          )}
          <small role="status">{state.message}</small>
          {last && (
            <small>
              Last recorded · {last.reference} · {outcomes[last.outcome]}.{" "}
              {last.suppressed ? "Account suppressed." : nextStep(last.outcome)}
            </small>
          )}
          {state.proposal && (
            <Review
              key={state.proposal.id}
              change={state.proposal}
              state={state}
              submit={submit}
            />
          )}
          {current ? (
            <>
              <Observation
                key={state.evidence.length + ":" + current.id}
                state={state}
                submit={submit}
              />
              <History state={state} />
            </>
          ) : (
            <Baseline submit={submit} />
          )}
        </fieldset>
      )}
    </details>
  );
}
