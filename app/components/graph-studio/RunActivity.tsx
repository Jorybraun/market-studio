"use client";
import { useState } from "react";
import type { RunHistory } from "../../../lib/workflow/run-inspection";

type Activity = RunHistory["activity"];
type Counts = Activity["omitted"];
const attempts = (counts: Counts) =>
  counts.done + counts.started + counts.unknown;
const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 6,
});

function Counts({
  value,
  compact = false,
  detail = false,
}: {
  value: Counts;
  compact?: boolean;
  detail?: boolean;
}) {
  const total = attempts(value);
  if (!total) return <span className="gs-note">No recorded attempts</span>;
  return (
    <>
      {!detail && (
        <span>
          {value.modelCalls} model · {value.sourceReads} source · {value.other}{" "}
          other
        </span>
      )}
      {(detail
        ? !value.started && !value.unknown
        : !compact || !!value.started || !!value.unknown) && (
        <span>
          {value.done} finished · {value.started} started ·{" "}
          <b>{value.unknown} unknown</b>
        </span>
      )}
      {!compact && (
        <span className="gs-note">
          {value.unpriced < total
            ? dollars.format(value.reportedCostMicros / 1e6) + " reported"
            : "No reported cost"}{" "}
          · {value.unpriced} unpriced
        </span>
      )}
    </>
  );
}

export function RunActivity({
  history,
  title,
  focus,
  onShow,
}: {
  history: RunHistory;
  title: (path: string[]) => string;
  focus?: string[];
  onShow: (path: string[]) => void;
}) {
  const [filter, setFilter] = useState("all");
  const { cards, omitted, unattributed, omittedCards, ambiguousInvocations } =
    history.activity;
  const visible = cards.filter((card) =>
    filter === "calls"
      ? attempts(card.effects) > 0
      : filter === "skipped"
        ? card.skipped > 0
        : filter === "unresolved"
          ? card.effects.unknown + card.effects.started > 0
          : true,
  );
  return (
    <section className="gs-activity" aria-label="Recorded activity">
      <strong>Whole run · recorded attempts</strong>
      <Counts value={history.effects} />
      <details>
        <summary>
          Activity by card ({cards.length}
          {omittedCards ? " shown" : ""})
        </summary>
        <div className="gs-activity-cards">
          <label>
            Show
            <select
              value={filter}
              aria-label="Filter card activity"
              onChange={(event) => setFilter(event.target.value)}
            >
              <option value="all">All recorded cards</option>
              <option value="calls">With attempts</option>
              <option value="skipped">With skips</option>
              <option value="unresolved">With unresolved attempts</option>
            </select>
          </label>
          {!!omittedCards && (
            <div className="gs-activity-row">
              <strong>{omittedCards} more cards omitted</strong>
              <Counts value={omitted} />
              <span>Select a card and reopen history to prioritize it.</span>
            </div>
          )}
          {(attempts(unattributed) > 0 || ambiguousInvocations > 0) && (
            <div className="gs-activity-row">
              <strong>Unassigned attempts</strong>
              <Counts value={unattributed} />
              {!!ambiguousInvocations && (
                <span>{ambiguousInvocations} tied trace paths</span>
              )}
            </div>
          )}
          {!visible.length && <span>No matching cards in this view.</span>}
          {visible.map((card) => {
            const { path, effects, skipped, invocations } = card;
            const grouped = path.some((p) => p === "item:*" || p === "pass:*");
            const selected =
              !!focus?.length && focus.every((p, i) => p === path[i]);
            return (
              <details
                key={JSON.stringify(path)}
                className="gs-activity-row"
                open={selected}
              >
                <summary>
                  {title(path)}
                  <span>
                    {invocations} {invocations === 1 ? "step" : "steps"} ·{" "}
                    {skipped} skipped
                  </span>
                  <Counts value={effects} compact />
                </summary>
                <div>
                  <span>
                    {card.graph} r{card.revision} · {card.operation} r
                    {card.operationRevision}
                  </span>
                  <span className="gs-note">{path.join(" / ")}</span>
                  <span>
                    {skipped === invocations ? (
                      "Never started"
                    ) : (
                      <>
                        Highest card attempt {card.maxAttempt} · {card.retries}{" "}
                        call {card.retries === 1 ? "retry" : "retries"}
                      </>
                    )}
                  </span>
                  {!!attempts(effects) && <Counts value={effects} detail />}
                  {(card.incoming.length > 0 || card.omittedIncoming > 0) && (
                    <>
                      <strong>Incoming routes</strong>
                      {card.incoming.map((edge, i) => (
                        <div key={i}>
                          <span>
                            {edge.from}.{edge.port} → {edge.input}
                          </span>
                          <br />
                          <span>
                            {edge.emitted} emitted · {edge.otherExit} other exit
                            · {edge.sourceSkipped} upstream skipped ·{" "}
                            {edge.unresolved} unresolved
                          </span>
                          {!grouped && (
                            <div>
                              <button
                                type="button"
                                className="gs-quiet"
                                onClick={() =>
                                  onShow([...path.slice(0, -1), edge.from])
                                }
                              >
                                Open upstream card · {edge.from}
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                      {!!card.omittedIncoming && (
                        <span>{card.omittedIncoming} more routes omitted</span>
                      )}
                      <span className="gs-note">
                        Direct card connections only. The source can emit a
                        result even if this card skips it.
                      </span>
                    </>
                  )}
                  {!grouped && (
                    <button type="button" onClick={() => onShow(path)}>
                      Open recorded card
                    </button>
                  )}
                </div>
              </details>
            );
          })}
          <span className="gs-note">
            Each operation is counted once per item or pass. A limit can stop a
            card before any attempt is recorded. Started and unknown attempts
            have no confirmed outcome. Local lookups have no separate entry.
            Check dispatch, delivery and evidence separately.
          </span>
        </div>
      </details>
    </section>
  );
}
