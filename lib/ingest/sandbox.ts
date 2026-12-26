import { append, read, retry } from "../registry/history";
import type { Store } from "../store";
import type { Signal, OutboundCommand } from "./watch";

const examples = {
  service: {
    quote: "Our team builds a fresh target list for every acquisition search.",
    question: "How do you put together a new target list when a search starts?",
  },
  mandate: {
    quote: "We have begun a new mandate to identify acquisition targets.",
    question:
      "What goes into identifying the first targets for the new mandate?",
  },
  hiring: {
    quote:
      "Our next analyst will reconcile target lists with deal teams weekly.",
    question:
      "How will the new analyst share weekly list changes with deal teams?",
  },
};

export const lastExample = 20;
// Replay earlier evidence and a duplicate on each tick, just like a rolling export.
export function fictionalFeed(scheduled: number) {
  const rows = Array.from(
    { length: Math.min(scheduled, lastExample) + 1 },
    (_, i) => {
      const kind = (["service", "mandate", "hiring"] as const)[i % 3];
      return JSON.stringify({
        number: "0012000" + (i % 4),
        name: "Fictional " + ["Elm", "Cedar", "Oak", "Ash"][i % 4],
        date: "2025-08-" + String(i + 1).padStart(2, "0"),
        kind,
        quote: examples[kind].quote,
        url: "https://example.test/events/" + i,
      });
    },
  );
  rows.push(rows[rows.length - 1]);
  if (process.env.STUDIO_SANDBOX_DRILL === "1" && scheduled === 7)
    rows.push("{");
  return Buffer.from(rows.join("\n"));
}

type Proposal = {
  signal: string;
  evidence: string;
  accountId: string;
  message: string;
  revision: number;
};
type Review = {
  proposal: string;
  operator: string;
  choice: "approved" | "rejected";
};
type Result = { review: string; outcome: string; sent: false };

function record<T>(s: Store, kind: string, signal: string, value: T) {
  const id = kind + ":" + signal;
  return (
    retry(s, id, value) ??
    append(s, kind, { id, at: new Date().toISOString(), value }, null, null)
  );
}

export function propose(
  s: Store,
  id: string,
  { event, hash, accountId }: Signal,
) {
  record<Proposal>(s, "sandbox-proposal", id, {
    signal: id,
    evidence: hash,
    accountId,
    message: `I noticed ${event.name}’s update on ${event.date}: “${event.quote}” ${examples[event.kind].question}`,
    revision: 1,
  });
}

export function outbound(s: Store, signal: string) {
  return {
    proposal: read<Proposal>(s, "sandbox-proposal:" + signal),
    review: read<Review>(s, "sandbox-review:" + signal),
    result: read<Result>(s, "sandbox-result:" + signal),
  };
}

export function act(s: Store, cmd: OutboundCommand, operator: string) {
  const { signal } = cmd;
  const { proposal, review } = outbound(s, signal);
  if (!proposal) throw Error("No fictional proposal for this signal.");
  if (cmd.op === "reviewOutbound") {
    record<Review>(s, "sandbox-review", signal, {
      proposal: proposal.id,
      operator,
      choice: cmd.choice,
    });
    return;
  }
  if (review?.value.choice !== "approved")
    throw Error("Approve the outbound simulation separately first.");
  const outcomes = ["No reply", "Declined", "Requested details", "Referral"];
  record<Result>(s, "sandbox-result", signal, {
    review: review.id,
    outcome:
      outcomes[
        parseInt(proposal.value.evidence.slice(0, 2), 16) % outcomes.length
      ],
    sent: false,
  });
}
