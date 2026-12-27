import { useId, useState } from "react";
import { api } from "../../client";
import type {
  ApproachCommand,
  ApproachState,
} from "../../../lib/ingest/approaches";
import type { EmployerResult } from "../../../lib/ingest/employers";
import {
  nextStep,
  outcomes,
  type Outcome,
} from "../../../lib/ingest/template-outcomes";

const stamp = (at: string) => at.slice(0, 16).replace("T", " ") + " UTC";
type Submit = (command: ApproachCommand) => void;

function Approach({
  state,
  row,
  submit,
}: {
  state: ApproachState;
  row: EmployerResult;
  submit: Submit;
}) {
  const [edit, setEdit] = useState(false);
  const offerForm = useId();
  const { id, base, draft, blocked, observation } = state;
  const fixture = row.origin === "fixture";
  const today = new Date().toISOString().slice(0, 10);
  const editing = !draft || edit;
  const copy = editing ? base : draft;
  const stopped =
    observation && "suppressed" in observation && observation.suppressed;
  return (
    <>
      <div className="line wrap">
        <b>{row.employer}</b>
        <span className="pill push">
          {observation
            ? "Outcome recorded"
            : draft?.sent
              ? "Sent manually"
              : editing
                ? "Review"
                : draft.approved
                  ? "Copy approved"
                  : "Draft saved"}
        </span>
      </div>
      <small>
        Run #{row.run} · Plan v{row.revision} · Receipt #{row.document}
      </small>
      {fixture && (
        <small>
          <b>Fixture simulation</b> · No contact or template learning.
        </small>
      )}
      <p className="coverage-note">
        <b>Hiring owner unverified.</b> No agency permission established. A
        vacancy, prior agency use or copy approval is not permission to contact.
      </p>
      {blocked && (
        <p role="alert">
          Stop · Check the posting, agency restrictions and account suppression
          before any contact.
        </p>
      )}
      {(!blocked || draft) && (
        <>
          <div className="approach-copy">
            <b>{copy.subject}</b>
            {editing ? (
              <>
                <label>
                  Offer
                  <textarea
                    form={offerForm}
                    name="offer"
                    rows={3}
                    defaultValue={draft?.offer ?? base.offer}
                    required
                    minLength={3}
                    maxLength={1200}
                  />
                </label>
                <p>{base.citation}</p>
                <p>{base.question}</p>
                <p>{base.signature}</p>
              </>
            ) : (
              <p>{draft.body}</p>
            )}
          </div>
          {!fixture && !editing && (
            <small>
              {state.newRevision
                ? "Approval saves this generic offer, subject and question as a new template revision."
                : "Template v" + copy.template?.split(":").at(-1)}
            </small>
          )}
        </>
      )}
      {!blocked && editing && (
        <form
          className="form"
          id={offerForm}
          onSubmit={(e) => {
            e.preventDefault();
            submit({
              action: "draft",
              previous: id,
              reviewed: true,
              template: base.template,
              offer: String(new FormData(e.currentTarget).get("offer")),
            });
          }}
        >
          <label className="line">
            <input type="checkbox" required />I reviewed this employer, receipt
            and buyer checks.
          </label>
          <button className="primary">
            {draft?.approved ? "Save and clear approval" : "Save draft"}
          </button>
          {draft && (
            <button type="button" onClick={() => setEdit(false)}>
              Cancel edit
            </button>
          )}
        </form>
      )}
      {draft && id && !editing && (
        <>
          <small>
            Reviewed {stamp(draft.reviewed)}
            {draft.approved && (
              <>
                <br />
                Approved {stamp(draft.approved)}{" "}
                {draft.number && "· GB " + draft.number}
              </>
            )}
            {draft.sent && (
              <>
                <br />
                Sent manually · {draft.sent}
                {draft.time && " " + draft.time + " UTC"}
              </>
            )}
          </small>
          {(!blocked || state.canLogPastSend) && !draft.sent && (
            <>
              {draft.approved ? (
                <form
                  className="form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const fields = new FormData(e.currentTarget);
                    const time = fields.get("time")?.toString();
                    submit({
                      action: "recordSent",
                      previous: id,
                      manual: true,
                      checked: true,
                      sent: String(fields.get("sent")),
                      time:
                        time?.length === 5 ? time + ":00" : time || undefined,
                    });
                  }}
                >
                  {blocked && <b>Past sends only · Do not contact now.</b>}
                  <label>
                    Sent manually (UTC)
                    <input
                      type="date"
                      name="sent"
                      min={draft.approved.slice(0, 10)}
                      max={today}
                      required
                    />
                  </label>
                  {blocked && (
                    <label>
                      Send time (UTC) · needed on the expiry day
                      <input type="time" step="1" name="time" />
                    </label>
                  )}
                  <label className="line">
                    <input type="checkbox" required />I checked ownership,
                    supplier permission, suppression and a direct channel before
                    sending this approved copy myself.
                  </label>
                  <button className="primary">
                    {fixture
                      ? "Simulate manual send record"
                      : "Record that I sent this myself"}
                  </button>
                </form>
              ) : (
                <form
                  className="form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    submit({
                      action: "approve",
                      previous: id,
                      number: fixture
                        ? undefined
                        : String(new FormData(e.currentTarget).get("number")),
                    });
                  }}
                >
                  {!fixture && (
                    <label>
                      Verified GB company number
                      <input
                        name="number"
                        required
                        minLength={8}
                        maxLength={8}
                      />
                    </label>
                  )}
                  <button className="primary">Approve this draft</button>
                </form>
              )}
              {!blocked && (
                <button type="button" onClick={() => setEdit(true)}>
                  Edit offer
                </button>
              )}
            </>
          )}
          {draft.sent && (
            <>
              {observation ? (
                <p role="status">
                  <b>{outcomes[observation.outcome]}</b> ·{" "}
                  {observation.observed}
                  <br />
                  {stopped
                    ? "Account suppressed."
                    : nextStep(observation.outcome)}
                </p>
              ) : (
                <p>No outcome recorded.</p>
              )}
              {!stopped && (
                <form
                  className="form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const fields = new FormData(e.currentTarget);
                    submit({
                      action: "observe",
                      previous: id,
                      priorOutcome: observation?.id ?? null,
                      manual: true,
                      observed: String(fields.get("observed")),
                      outcome: fields.get("outcome") as Outcome,
                    });
                  }}
                >
                  <label>
                    Reply or outcome
                    <select name="outcome" required defaultValue="">
                      <option value="" disabled>
                        Choose an outcome
                      </option>
                      {Object.entries(outcomes).map(([key, label]) => (
                        <option key={key} value={key}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Observed on (UTC)
                    <input
                      type="date"
                      name="observed"
                      min={draft.sent}
                      max={today}
                      required
                    />
                  </label>
                  <label className="line">
                    <input type="checkbox" required />
                    {fixture
                      ? "This is a fixture outcome."
                      : "I checked the real send, ICP fit and outcome."}
                  </label>
                  <button className="primary">
                    {observation ? "Update outcome" : "Record outcome"}
                  </button>
                </form>
              )}
            </>
          )}
        </>
      )}
    </>
  );
}

export function EmployerApproach({ row }: { row: EmployerResult }) {
  const [state, setState] = useState<ApproachState>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(command: ApproachCommand) {
    setBusy(true);
    setError("");
    const { run, version, document, hash, employer, title } = row;
    try {
      setState(
        await api<ApproachState>(
          "approach",
          { run, version, document, hash, employer, title, command },
          "/api/ingest",
        ),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not open approach.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      className="employer-approach"
      onToggle={(e) => {
        if (e.currentTarget.open && !busy) void submit({ action: "view" });
      }}
    >
      <summary>PIPEY approach · manual only</summary>
      <small>Studio never sends messages.</small>
      {busy && <small role="status">Updating…</small>}
      {state && (
        <fieldset disabled={busy}>
          <Approach key={state.id} state={state} row={row} submit={submit} />
        </fieldset>
      )}
      {error && (
        <p role="alert">
          {error}
          <button onClick={() => submit({ action: "view" })}>
            Reload approach
          </button>
        </p>
      )}
    </details>
  );
}
