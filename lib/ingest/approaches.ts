import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { append, read, registrySchema } from "../registry/history";
import { gbAccountId, localId } from "../registry/identity";
import { researchFor } from "../research/buyer-checks";
import { employerResults, type EmployerResult } from "./employers";
import type { Ingest } from "./store";
import { latestThreads } from "./template-outcomes";
import {
  applyTemplate,
  companyNumber,
  hasOtherThread,
  manualOutcome,
  stopId,
  templateCopy,
  templateSnapshot,
} from "./templates";

const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("view") }),
  z.strictObject({
    action: z.literal("draft"),
    previous: z.uuid().nullable(),
    reviewed: z.literal(true),
    offer: templateCopy.max(1200),
    template: z.string().max(100).nullable(),
  }),
  z.strictObject({
    action: z.literal("approve"),
    previous: z.uuid(),
    number: companyNumber.optional(),
  }),
  z.strictObject({
    action: z.literal("recordSent"),
    previous: z.uuid(),
    checked: z.literal(true),
    manual: z.literal(true),
    sent: z.iso.date(),
    time: z.iso.time({ precision: 0 }).optional(),
  }),
  z.strictObject({
    action: z.literal("observe"),
    previous: z.uuid(),
    priorOutcome: z.string().max(100).nullable(),
    manual: z.literal(true),
    observed: z.iso.date(),
    outcome: manualOutcome,
  }),
]);
export const approachCommand = z.strictObject({
  op: z.literal("approach"),
  run: localId,
  version: localId,
  document: localId,
  hash: z.string().length(64),
  employer: z.string().max(300),
  title: z.string().max(300),
  command,
});
export type ApproachCommand = z.infer<typeof command>;
type Request = z.infer<typeof approachCommand>;
type Draft = {
  evidence: EmployerResult;
  reviewed: string;
  template: string | null;
  subject: string;
  offer: string;
  body: string;
  question: string;
  approved?: string;
  number?: string;
  sent?: string;
  time?: string;
  reference?: string;
  outcomeId?: string;
  simulation?: {
    id: string;
    observed: string;
    outcome: z.infer<typeof manualOutcome>;
  };
};

const initial = {
  subject: "A free placement from PIPEY",
  offer: "PIPEY is offering a free placement. There’s no fee.",
  question:
    "Are you open to working with a new recruitment partner for this hire?",
};

export function employerApproach(ingest: Ingest, request: Request) {
  const { s } = ingest;
  const {
    run,
    version,
    document,
    hash,
    employer,
    title,
    command: cmd,
  } = request;
  s.db.exec(registrySchema);
  return s.tx(() => {
    // Never take a quote, screening decision or fixture flag from the browser.
    const posting = (now?: number) =>
      employerResults(ingest, run, undefined, now).employers.find(
        (e) =>
          e.document === document &&
          e.version === version &&
          e.hash === hash &&
          e.employer === employer &&
          e.title === title &&
          e.kind === "posting",
      );
    const row = posting();
    if (!row) throw Error("Open a saved posting from the original run.");
    const fixture = row.origin === "fixture";
    const kind =
      "approach:" +
      createHash("sha256")
        .update(JSON.stringify([run, version, document, hash, employer, title]))
        .digest("hex");
    const last = s.one<{ id: string; payload: string }>(
      "select id,payload from registry_entries where kind=? and run=? order by seq desc limit 1",
      kind,
      run,
    );
    let id = last?.id ?? null;
    let draft: Draft | undefined = last && JSON.parse(last.payload);
    let learning = fixture ? undefined : templateSnapshot(ingest, version);
    const current = learning?.templates.at(-1);
    const base = {
      subject: current?.subject ?? initial.subject,
      offer: initial.offer,
      citation: "Your " + row.title + " posting says: “" + row.excerpt + "”",
      question: current?.question ?? initial.question,
      signature: "Jory · PIPEY",
      template: current?.id ?? null,
    };
    const latest = () =>
      learning?.evidence.findLast((e) => e.reference === draft?.reference);
    const suppressed = (number?: string) =>
      !!number && !!read(s, stopId(gbAccountId(number)!));
    const alreadyRecorded = (number: string, template: string | null) =>
      !!template &&
      hasOtherThread(
        ingest,
        latestThreads(learning?.evidence ?? []),
        number,
        template,
      );
    const restricted =
      !fixture &&
      (!!researchFor(row.url, row.observed)?.refusal ||
        row.excerpt.includes("@") ||
        suppressed(draft?.number));
    const blocked = restricted || (!fixture && row.decision !== "investigate");
    const at = new Date().toISOString();
    const today = at.slice(0, 10);
    if (cmd.action !== "view") {
      if (cmd.previous !== id)
        throw Error("This approach changed. Reload to review it.");
      if (
        cmd.action !== "observe" &&
        (restricted || (blocked && cmd.action !== "recordSent") || draft?.sent)
      )
        throw Error("This approach is on hold or already sent.");
      switch (cmd.action) {
        case "draft":
          if (cmd.template !== base.template)
            throw Error("Template changed. Reload to review it.");
          draft = {
            evidence: row,
            reviewed: at,
            template: base.template,
            subject: base.subject,
            offer: cmd.offer,
            question: base.question,
            body: [
              cmd.offer,
              base.citation,
              base.question,
              base.signature,
            ].join("\n\n"),
          };
          break;
        case "approve":
          if (!draft || draft.approved)
            throw Error("Save the reviewed draft before approving.");
          if (!fixture) {
            if (!cmd.number || suppressed(cmd.number))
              throw Error(
                "Check the GB company number and account suppression.",
              );
            if (draft.template !== base.template)
              throw Error(
                "The template changed. Reload, edit and review the draft again.",
              );
            if (!current || draft.offer !== current.body) {
              learning = applyTemplate(ingest, version, {
                action: "approveOffer",
                subject: draft.subject,
                body: draft.offer,
                question: draft.question,
              });
              draft.template = learning.templates.at(-1)!.id;
            }
            if (alreadyRecorded(cmd.number, draft.template))
              throw Error(
                "This company already has a thread for this template. Review its send or outcome first.",
              );
            draft.number = cmd.number;
          }
          draft.approved = at;
          break;
        case "recordSent":
          if (!draft?.approved) throw Error("Approve this exact draft first.");
          if (draft.number && alreadyRecorded(draft.number, draft.template))
            throw Error(
              "Review the existing thread for this company and template.",
            );
          if (cmd.sent < draft.approved.slice(0, 10) || cmd.sent > today)
            throw Error(
              "Check the manual send date against approval and today (UTC).",
            );
          // A date alone must be safe through the end of the day, or now.
          const sentAt = cmd.time
            ? Date.parse(cmd.sent + "T" + cmd.time + "Z")
            : Math.min(Date.parse(at), Date.parse(cmd.sent + "T23:59:59.999Z"));
          if (sentAt < Date.parse(draft.approved) || sentAt > Date.parse(at))
            throw Error("Check the send time against approval and now (UTC).");
          if (blocked && posting(sentAt)?.decision !== "investigate")
            throw Error(
              cmd.time
                ? "The posting was on hold at that time."
                : "The posting was on hold by the end of that day. Enter the actual send time (UTC) if sent before expiry.",
            );
          draft.sent = cmd.sent;
          draft.time = cmd.time;
          draft.reference = "approach-" + randomUUID();
          break;
        case "observe": {
          if (!draft?.sent || !draft.reference)
            throw Error("Record a manual send first.");
          const prior = latest() ?? draft.simulation;
          if ((prior?.id ?? null) !== cmd.priorOutcome)
            throw Error("The outcome changed. Reload to review it.");
          if (cmd.observed < draft.sent || cmd.observed > today)
            throw Error(
              "Check the observation date against the send and today (UTC).",
            );
          if (fixture) {
            draft.simulation = {
              id: randomUUID(),
              observed: cmd.observed,
              outcome: cmd.outcome,
            };
          } else {
            const corrected = latest();
            if (!draft.number || !draft.template)
              throw Error("Missing approved company or template.");
            learning = applyTemplate(ingest, version, {
              action: "record",
              manual: true,
              reference: draft.reference,
              sent: draft.sent,
              number: corrected?.number ?? draft.number,
              template: corrected?.template ?? draft.template,
              previous: prior?.id,
              outcome: cmd.outcome,
              observed: cmd.observed,
            });
            draft.outcomeId = latest()?.id;
          }
          break;
        }
      }
      id = randomUUID();
      append(
        s,
        kind,
        {
          id,
          at,
          value: { ...draft, action: cmd.action, previous: cmd.previous },
        },
        run,
        document,
      );
    }
    return {
      id,
      draft,
      base,
      newRevision:
        !fixture && !draft?.approved && current?.body !== draft?.offer,
      blocked: blocked || suppressed(draft?.number),
      canLogPastSend: !restricted && !!draft?.approved && !draft.sent,
      observation: latest() ?? draft?.simulation,
    };
  });
}
export type ApproachState = ReturnType<typeof employerApproach>;
