import type { IngestVersion } from "../../../lib/ingest/plan";
import type { BoardPacket } from "../../../lib/ingest/board-store";
import type { RoleRecord } from "../../../lib/ingest/boards";
import type { Screening } from "../../../lib/research/duties";
import {
  boardChecks,
  researchFor,
  savedHypothesis,
  type SavedEmployer,
} from "../../../lib/research/buyer-checks";

type Props =
  | { result: SavedEmployer; version?: IngestVersion }
  | { data: BoardPacket; post: RoleRecord; check: Screening["roles"][number] };

export function BuyerChecks(props: Props) {
  const workflow = "result" in props;
  const thesis = workflow && savedHypothesis(props.result, props.version);
  const board = !workflow && boardChecks(props.data, props.check);
  const notes = workflow
    ? props.result.kind === "posting" &&
      props.result.origin === "live" &&
      researchFor(props.result.url, props.result.observed)
    : !props.data.hold &&
      props.data.basis &&
      researchFor(props.post.url, props.data.basis.observed);
  const next = workflow
    ? props.result.decision === "exclude"
      ? "Excluded. Stop on every channel."
      : props.result.decision === "hold"
        ? "Resolve the saved hold first: " + props.result.reason
        : "Verify who owns this hire and who can engage an agency."
    : board && board.next;
  return (
    <>
      {workflow && (
        <p>
          <b>Buyer hypothesis · </b>
          {thesis ? (
            <>
              {thesis.buyer} · possible approver: {thesis.approver} (saved v
              {props.result.revision}).
            </>
          ) : (
            "No matching saved hypothesis."
          )}
        </p>
      )}
      {board && board.prior && (
        <p>
          <b>
            {board.changed ? "Board evidence changed" : "Earlier review"} ·{" "}
          </b>
          {board.prior.decision} on #{board.prior.poll}. This receipt has not
          been reviewed.
        </p>
      )}
      <p>
        <b>Hiring owner unverified. </b>
        {!workflow && props.check.reporting && (
          <>
            “{props.check.reporting.excerpt}” is a reporting line, not hiring
            responsibility.{" "}
          </>
        )}
        {notes && notes.refusal
          ? "Stop all channels unless this vacancy is explicitly opened to agencies."
          : "No current agency permission verified for this hire."}
      </p>
      {notes && (
        <>
          <p>{notes.summary}</p>
          <details>
            <summary>
              Separate research · 27 Dec 2026 · {notes.citations.length} sources
            </summary>
            {notes.citations.map((c) => (
              <p key={c.url}>
                <a href={c.url} target="_blank" rel="noreferrer">
                  {c.label} ↗
                </a>
                {" · "}
                {c.context}
                {c.observed && <small>Read {c.observed}</small>}
              </p>
            ))}
          </details>
        </>
      )}
      <p>
        <b>Next check · </b>
        {next}
      </p>
      <details>
        <summary>No outbound proposal · channel unverified</summary>
        <p>
          Check holds, exclusions, prior contact, suppression, bounces and
          opt-outs first. Stop on any block or agency restriction. Never switch
          channels to bypass one.
        </p>
        <p>
          Require two independent, current sources linking the same person to
          hiring for this team. A title alone is not enough.
        </p>
        <p>
          Verify the employing entity, explicit permission for a new supplier on
          this vacancy, terms and submission route. An application form is not
          permission.
        </p>
        <p>
          Require a permitted, verified direct work email or separately verified
          LinkedIn profile. No generic inboxes. Research is not approval to
          send.
        </p>
      </details>
    </>
  );
}
