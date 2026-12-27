import { createHash } from "node:crypto";
import { z } from "zod";
import { append, read, registrySchema, retry } from "../registry/history";
import { gbAccountId, localId } from "../registry/identity";
import type { Ingest } from "./store";
import { latestThreads, outcomes, type Outcome } from "./template-outcomes";

export const templateCopy = z
  .string()
  .trim()
  .min(3)
  .regex(/^[^@]+$/, "Use generic copy without addresses.");
export const companyNumber = z
  .string()
  .trim()
  .toUpperCase()
  .refine((n) => !!gbAccountId(n), "Use an exact GB company number.");
export const manualOutcome = z.enum(Object.keys(outcomes) as Outcome[]);
const templateId = z.string().regex(/^template:\d+:\d+$/);
const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("view") }),
  z.strictObject({
    action: z.literal("create"),
    subject: templateCopy.max(120),
    body: templateCopy.max(1200),
    question: templateCopy.max(240),
  }),
  z.strictObject({
    action: z.literal("record"),
    template: templateId,
    number: companyNumber,
    reference: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9_-]{3,64}$/, "Use a non-personal thread reference."),
    sent: z.iso.date(),
    observed: z.iso.date(),
    outcome: manualOutcome,
    manual: z.literal(true),
    previous: z.string().min(1).max(100).optional(),
    correction: templateCopy.max(300).optional(),
  }),
  z.strictObject({
    action: z.literal("review"),
    proposal: z.string().length(64),
    choice: z.enum(["accept", "reject"]),
    reason: templateCopy.max(300),
  }),
]);
export const templateCommand = z.strictObject({
  op: z.literal("templates"),
  version: localId,
  command,
});
export type TemplateCommand = z.infer<typeof command>;
type Manual = Extract<TemplateCommand, { action: "record" }>;
type Template = {
  id: string;
  at: string;
  revision: number;
  subject: string;
  body: string;
  question: string;
  icp: string;
  version: number;
  review?: string;
};
type Evidence = Manual & { id: string; at: string; account: string };
const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const stopId = (account: string) => "template-stop:" + account;

export function hasOtherThread(
  ingest: Ingest,
  latest: Map<string, Evidence>,
  number: string,
  template: string,
  reference?: string,
) {
  if (
    [...latest.values()].some(
      (row) =>
        row.reference !== reference &&
        row.template === template &&
        row.number === number,
    )
  )
    return true;
  // Until its first observation, a manual send exists only in the inspector.
  const sends = ingest.s.many<{ reference: string }>(
    `select payload ->> '$.reference' as reference from registry_entries
     where kind glob 'approach:*' and payload ->> '$.action' = 'recordSent'
       and payload ->> '$.template' = ? and payload ->> '$.number' = ?`,
    template,
    number,
  );
  return sends.some(
    (send) => send.reference !== reference && !latest.has(send.reference),
  );
}

function record(
  ingest: Ingest,
  version: number,
  cmd: Manual,
  templates: Template[],
  evidence: Evidence[],
) {
  const { s } = ingest;
  const template = templates.find((t) => t.id === cmd.template);
  if (!template) throw Error("Select a template from this saved workflow.");
  const at = new Date().toISOString();
  if (
    cmd.sent < template.at.slice(0, 10) ||
    cmd.observed < cmd.sent ||
    cmd.observed > at.slice(0, 10)
  )
    throw Error(
      "Check the UTC dates against the template, manual send and today.",
    );
  const account = gbAccountId(cmd.number)!;
  const first = "manual-thread:" + cmd.reference;
  const id = cmd.previous ? "manual-update:" + digest(cmd.previous) : first;
  const value = { ...cmd, account };
  if (retry(s, id, value)) return;
  const latest = latestThreads(evidence);
  const prior = latest.get(cmd.reference);
  const stop = cmd.outcome === "optOut" || cmd.outcome === "agency";
  const suppressed = !!read(s, stopId(account));
  const correcting =
    prior && (prior.account !== account || prior.template !== cmd.template);
  if (
    prior?.id !== cmd.previous ||
    (prior &&
      (prior.sent !== cmd.sent || (!stop && cmd.observed < prior.observed))) ||
    (!stop &&
      !suppressed &&
      hasOtherThread(ingest, latest, cmd.number, cmd.template, cmd.reference))
  )
    throw Error("Check the latest observation for this account and template.");
  if (correcting && !cmd.correction)
    throw Error("Explain the correction to the company or template.");
  // A correction can move an observation, never revoke or relabel a stop.
  if (
    (suppressed || (prior && read(s, stopId(prior.account)))) &&
    (!correcting ||
      prior.outcome !== cmd.outcome ||
      prior.observed !== cmd.observed)
  )
    throw Error(
      "Account suppressed across workflows. Correct attribution only, keeping the outcome and date.",
    );
  append(s, "manual:" + version, { id, at, value }, null, null);
  if (stop && !suppressed)
    append(
      s,
      "template-stop",
      { id: stopId(account), at, value: { id } },
      null,
      null,
    );
}

function history<T>(ingest: Ingest, kind: string) {
  return ingest.s
    .many<{
      id: string;
      at: string;
      payload: string;
    }>(
      "select id,at,payload from registry_entries where kind=? order by seq",
      kind,
    )
    .map(({ id, at, payload }) => ({ ...JSON.parse(payload), id, at }) as T);
}

type Proposal = {
  id: string;
  template: string;
  before: string;
  after: string;
  why: string;
  supporting: string[];
  considered: { id: string; suppressed: boolean }[];
};
type Review = Extract<TemplateCommand, { action: "review" }> & {
  id: string;
  at: string;
  change: Proposal;
  operator: string;
};
const questions = {
  example: "Would a short example help you assess whether this fits?",
  process: "Would it help to see how the process works, step by step?",
};

function assess(
  template: Template | undefined,
  evidence: (Evidence & { suppressed: boolean })[],
  reviews: Review[],
) {
  const rows = [...latestThreads(evidence).values()].filter(
    (e) => e.template === template?.id,
  );
  const eligible = rows.filter((e) => !e.suppressed);
  const qualified = eligible.filter((e) =>
    ["example", "process", "interested"].includes(e.outcome),
  );
  const accounts = (items: typeof rows) =>
    new Set(items.map((row) => row.account)).size;
  const counts = { attempts: accounts(rows), qualified: qualified.length };
  const hold = (message: string) => ({ ...counts, message, proposal: null });
  if (!template) return hold("No manual outcomes yet. No revision proposed.");
  if (!rows.length)
    return hold("No manual outcomes for this version. No revision proposed.");
  const bounces = accounts(rows.filter((e) => e.outcome === "bounce"));
  if (bounces / counts.attempts >= 0.02)
    return hold(
      "Pause for a delivery review. Hard bounces reached 2% of attempts.",
    );
  if (
    !qualified.length &&
    eligible.filter((e) => e.outcome === "silence" || e.outcome === "declined")
      .length >= 20
  )
    return hold(
      "No interest across 20 or more comparable attempts. Review the offer or cohort, not the wording.",
    );
  for (const theme of ["example", "process"] as const) {
    const supporting = qualified.filter((e) => e.outcome === theme);
    if (supporting.length < 3 || supporting.length <= qualified.length / 2)
      continue;
    const after = questions[theme];
    if (
      template.question === after ||
      reviews.some(
        (r) => r.change.template === template.id && r.change.after === after,
      )
    )
      return hold(
        "This question was already used or reviewed. Keep observing.",
      );
    const change = {
      template: template.id,
      before: template.question,
      after,
      why:
        supporting.length +
        " of " +
        qualified.length +
        " interested accounts asked " +
        (theme === "example" ? "for an example." : "how it works."),
      supporting: supporting.map((e) => e.id),
      considered: rows.map(({ id, suppressed }) => ({ id, suppressed })),
    };
    return {
      ...counts,
      message: "Proposed question only. No measured improvement.",
      proposal: {
        ...change,
        id: digest(change),
      },
    };
  }
  return hold(
    "Keep observing. A proposal needs the same request from at least 3 interested accounts and a majority of qualified replies.",
  );
}

export function templateSnapshot(ingest: Ingest, version: number) {
  const templates = history<Template>(ingest, "template:" + version);
  const reviews = history<Review>(ingest, "template-review:" + version);
  const stopped = new Set(
    ingest.s
      .many<{
        id: string;
      }>("select id from registry_entries where kind='template-stop'")
      .map((row) => row.id),
  );
  const evidence = history<Evidence>(ingest, "manual:" + version).map(
    (row) => ({
      ...row,
      suppressed: stopped.has(stopId(row.account)),
    }),
  );
  return {
    templates,
    reviews,
    evidence,
    ...assess(templates.at(-1), evidence, reviews),
  };
}

export function templateLearning(
  ingest: Ingest,
  version: number,
  cmd: TemplateCommand,
) {
  const { s } = ingest;
  s.db.exec(registrySchema);
  return s.tx(() => applyTemplate(ingest, version, cmd));
}

// Share the caller's transaction when linking a manual employer outcome.
export function applyTemplate(
  ingest: Ingest,
  version: number,
  cmd:
    | TemplateCommand
    | {
        action: "approveOffer";
        subject: string;
        body: string;
        question: string;
      },
) {
  const { s } = ingest;
  const thesis = ingest.version(version).brief.thesis;
  if (!thesis) throw Error("Save a workflow with an ICP first.");
  const state = templateSnapshot(ingest, version);
  if (cmd.action === "view") return state;
  const at = new Date().toISOString();
  const save = (
    revision: number,
    subject: string,
    body: string,
    question: string,
    review?: string,
  ) => {
    const id = "template:" + version + ":" + revision;
    const value = {
      version,
      icp: thesis.icp,
      revision,
      subject,
      body,
      question,
      review,
    };
    if (!retry(s, id, value))
      append(s, "template:" + version, { id, at, value }, null, null);
  };
  switch (cmd.action) {
    case "approveOffer":
      save(state.templates.length + 1, cmd.subject, cmd.body, cmd.question);
      break;
    case "create":
      save(1, cmd.subject, cmd.body, cmd.question);
      break;
    case "record":
      record(ingest, version, cmd, state.templates, state.evidence);
      break;
    case "review": {
      const change = state.proposal;
      const current = state.templates.at(-1);
      if (!change || !current || change.id !== cmd.proposal)
        throw Error(
          "The proposal changed. Reopen and review the latest evidence.",
        );
      const id = "template-review:" + change.id;
      append(
        s,
        "template-review:" + version,
        { id, at, value: { ...cmd, change, operator: "Local operator" } },
        null,
        null,
      );
      if (cmd.choice === "accept")
        save(
          current.revision + 1,
          current.subject,
          current.body,
          change.after,
          id,
        );
    }
  }
  return templateSnapshot(ingest, version);
}
export type TemplateState = ReturnType<typeof templateLearning>;
