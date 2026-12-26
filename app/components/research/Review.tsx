import { useState } from "react";
import { Check } from "lucide-react";
import type { Packet } from "../../research/packet";
import type { Journal } from "./journal";
import styles from "./research.module.css";

function name(fact: Packet["facts"][number]) {
  const value = fact.proposal.value;
  return (
    fact.definition.kind.replaceAll("_", " ") +
    (value?.kind === "existing_solution" ? " · " + value.use : "")
  );
}

export function Review({
  packet,
  journal,
}: {
  packet: Packet;
  journal: Journal;
}) {
  const [reason, setReason] = useState("");
  const [claim, setClaim] = useState(packet.facts[0].claimId);
  const [result, setResult] = useState<
    "supported" | "contradicted" | "unknown"
  >("unknown");
  const { reviewed, events, replay, writable, error } = journal;
  const gaps = packet.coverage.filter((c) => c.gap).map((c) => c.source);
  return (
    <>
      <div className={styles.row}>
        <h3>{packet.member.legalName}</h3>
        <strong role="status">
          {reviewed ? "Reviewed" : "Awaiting review"}
        </strong>
      </div>
      <p>
        Work volume and internal impact remain unknown. Coverage gaps ·{" "}
        {gaps.join(", ")}.
      </p>
      <p>
        <b>Next question</b> · {packet.hypothesis.question}
      </p>
      <div className={styles.item}>
        <h3>Human corrections</h3>
        <p>
          Eval destination · Local quarantine, pending eval registry review.
        </p>
        {!replay && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (
                reason.trim() &&
                (await journal.correct(claim, result, reason.trim()))
              )
                setReason("");
            }}
          >
            <div className={styles.pair}>
              <label>
                Claim
                <select
                  value={claim}
                  onChange={(e) => setClaim(e.target.value)}
                >
                  {packet.facts.map((f) => (
                    <option key={f.claimId} value={f.claimId}>
                      {name(f)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Proposed verdict
                <select
                  value={result}
                  onChange={(e) => setResult(e.target.value as typeof result)}
                >
                  <option value="unknown">Unknown</option>
                  <option value="supported">Supported</option>
                  <option value="contradicted">Contradicted</option>
                </select>
              </label>
            </div>
            <label>
              Reason
              <textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={2}
                required
                maxLength={500}
              />
            </label>
            <button disabled={!writable || !reason.trim()}>
              Save correction
            </button>
          </form>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      <div aria-live="polite" aria-label="Review history" role="log">
        {events.map(({ id, at, operator, action }, i) => (
          <div className={styles.item} key={id}>
            <small>
              #{i + 1} · {operator} · {at}
            </small>
            {action.kind === "review" ? (
              <b>Reviewed packet</b>
            ) : (
              <>
                <b>
                  {name(
                    packet.facts.find((f) => f.claimId === action.claimId)!,
                  )}{" "}
                  → {action.result}
                </b>
                {action.supersedes &&
                  " · Supersedes #" +
                    (events.findIndex((e) => e.id === action.supersedes) + 1)}
                <p>{action.reason}</p>
                <small>Local eval quarantine · Pending</small>
              </>
            )}
          </div>
        ))}
      </div>
      {!replay && (
        <div className={styles.actions}>
          <button
            className={styles.primary}
            disabled={!writable || reviewed || !!reason.trim()}
            onClick={() => journal.review()}
          >
            <Check size={16} />
            Mark reviewed
          </button>
          <small>Saved in this browser · Local operator</small>
        </div>
      )}
    </>
  );
}
