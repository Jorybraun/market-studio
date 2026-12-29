import { createHash } from "node:crypto";
import { z } from "zod";
import { industries } from "../contracts";
import { followUpReview } from "../workflow/follow-up";
import { studyPitch, studyState } from "../workflow/enrichment-study";
import { plan } from "../ingest/plan";
import { condition } from "./rules";

export function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

const text = (max: number) => z.string().trim().min(1).max(max);
const instant = z.iso.datetime({ precision: 3 });
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const namedRule = z.strictObject({
  name: text(120),
  when: condition,
  // The population this rule is about. Others are inapplicable, not failures.
  appliesWhen: condition.optional(),
  // What a proven failure, or a proven exclusion, means.
  action: z.enum(["exclude", "review"]).default("exclude"),
});
export type NamedRule = z.infer<typeof namedRule>;

const marketFields = {
  name: text(80),
  question: text(500),
  // The connected register covers Great Britain only.
  jurisdiction: z.literal("GB"),
  industries: z
    .array(
      z
        .string()
        .refine((v) => Object.hasOwn(industries, v), "Unknown SIC code"),
    )
    .min(1)
    .max(12)
    .refine((v) => new Set(v).size === v.length, "Duplicate industry"),
  status: z.enum(["active", "dissolved", "liquidation"]).default("active"),
  region: text(80).nullable().default(null),
  attributes: z.array(namedRule).max(20).default([]),
  exclusions: z.array(namedRule).max(20).default([]),
  evidenceRules: z.array(namedRule).max(20).default([]),
};
export const market = z.strictObject(marketFields);
export type Market = z.infer<typeof market>;

const row = z.record(z.string(), z.string());
const listing = z.strictObject({
  row,
  // Only a register response proves a number belongs to a name.
  basis: z.enum(["register", "asserted"]),
  source: text(80),
  document: z.int().positive().nullable(),
});
export type Listing = z.infer<typeof listing>;
const coverage = z.strictObject({
  source: z.string(),
  query: z.string(),
  status: z.enum(["complete", "limited", "failed"]),
  returned: z.int().nonnegative(),
  total: z.int().nonnegative().nullable(),
  issue: z.string().nullable(),
});
export type Coverage = z.infer<typeof coverage>;

const companyList = z.strictObject({
  market,
  listings: z.array(listing),
  coverage: z.array(coverage),
});
export type CompanyList = z.infer<typeof companyList>;

const account = z.strictObject({
  accountId: z.string(),
  row,
  identity: z.enum(["register", "operator"]),
  documents: z.array(z.int().positive()),
});
const unresolved = z.strictObject({
  id: z.string(),
  revision: z.int().positive(),
  reason: z.string(),
  row,
  candidates: z.array(
    z.strictObject({ accountId: z.string(), basis: z.array(z.string()) }),
  ),
});
const identities = z.strictObject({
  market,
  listings: z.array(listing),
  coverage: z.array(coverage),
  accounts: z.array(account),
  unresolved: z.array(unresolved),
});
export type Identities = z.infer<typeof identities>;

const observation = z.strictObject({
  id: hash,
  family: z.string(),
  source: z.string(),
  value: z.record(z.string(), z.json()),
  documentId: z.int().positive(),
  url: z.string().nullable(),
  eventAt: z.string().nullable(),
  observed: z.string(),
  receiptId: z.string(),
});
const claim = z.strictObject({
  id: hash,
  kind: z.string(),
  documentId: z.int().positive(),
  cutoffAt: instant,
  focus: z.json(),
  reader: z.string(),
  verifier: z.string(),
  status: z.enum([
    "proposed",
    "supported",
    "contradicted",
    "unknown",
    "not observed",
    "not applicable",
    "source unavailable",
  ]),
  value: z.json(),
  fact: z.json(),
  check: z.json(),
});
export type Claim = z.infer<typeof claim>;
const company = z.strictObject({
  accountId: z.string(),
  row,
  identity: account.shape.identity,
  documents: z.array(z.int().positive()),
  reason: z.string(),
  observations: z.array(observation),
  sources: z.array(
    z.strictObject({
      source: z.string(),
      family: z.string(),
      coverage: z.string(),
      state: z.string(),
    }),
  ),
  claims: z.array(claim),
  decisions: z.record(
    z.string(),
    z.strictObject({
      choice: z.string().nullable(),
      reason: z.string(),
      unknown: z.string().min(1).max(500).optional(),
      nextCheck: z.string().min(1).max(500).optional(),
      evidence: z.array(z.string()),
      evidenceDigests: z.record(hash, hash).optional(),
      agent: z.string(),
    }),
  ),
});
export type Company = z.infer<typeof company>;
const outside = z.strictObject({
  accountId: z.string().nullable(),
  name: z.string(),
  verdict: z.enum(["exclude", "review", "unknown", "inapplicable"]),
  rule: z.string().nullable(),
  reason: z.string(),
  evidence: hash,
});
const cohort = z.strictObject({
  id: hash,
  // The frozen companies and evidence before any rule in this list applied.
  input: hash,
  market,
  // Every rule that shaped membership, in order.
  rules: z.array(z.strictObject({ name: z.string(), hash })),
  members: z.array(company),
  excluded: z.array(outside),
  held: z.array(outside),
  coverage: z.array(coverage),
});
export type Cohort = z.infer<typeof cohort>;

const standing = z.strictObject({
  verdict: z.enum(["include", ...outside.shape.verdict.options, "not found"]),
  rule: z.string().nullable(),
  reason: z.string(),
  evidence: hash.nullable(),
});

const contact = z.strictObject({
  name: text(120),
  role: z.string().max(120),
  email: z.email().max(254),
});
const message = z.strictObject({
  to: z.email(),
  subject: text(200),
  body: text(5000),
});
export const outreach = z.strictObject({
  accountId: z.string(),
  company: z.string(),
  // Verified quotes a message may use.
  evidence: z.array(z.string()),
  contact: contact.nullable(),
  draft: message.nullable(),
  // The digest of the exact message a person approved.
  approved: hash.nullable(),
  sent: z.array(
    z.strictObject({ draft: hash, message: hash, receipt: z.string() }),
  ),
  status: z.enum([
    "ready",
    "noContact",
    "doNotContact",
    "rejected",
    "sendFailed",
    "waiting",
    "noReply",
    "replied",
  ]),
  reply: z.string().nullable(),
});
export type Outreach = z.infer<typeof outreach>;

// What a tool returned. `text` is the source's own words, so an exact part of it
// can be quoted as evidence.
export const document = z.strictObject({
  source: text(200),
  url: z.string().max(4000).nullable(),
  observedAt: z.string().min(1).max(40),
  text: z.string().max(60_000),
});
export type SourceDocument = z.infer<typeof document>;
export const documents = z.strictObject({
  tool: z.string(),
  request: z.record(z.string(), z.string()),
  documents: z.array(document).max(100),
  // How many matches the source reported, or null when it does not say.
  total: z.int().nonnegative().nullable(),
  // Why the source could not be read, or null.
  problem: z.string().max(300).nullable(),
});
export type Documents = z.infer<typeof documents>;

export const portTypes = {
  "coverage-change": z.strictObject({
    review: followUpReview,
    study: studyState,
  }),
  "enrichment-study": studyState,
  "enrichment-proposal": studyPitch,
  documents,
  // An agent that could not answer within its limits says why.
  unanswered: z.strictObject({ reason: z.string().max(1000) }),
  outreach,
  "Item<outreach>[]": z.array(
    z.strictObject({ key: z.string(), value: outreach }),
  ),
  "ItemResult<outreach>[]": z.array(
    z.discriminatedUnion("status", [
      z.strictObject({
        key: z.string(),
        status: z.literal("complete"),
        value: outreach,
      }),
      z.strictObject({
        key: z.string(),
        status: z.enum(["failed", "skipped", "cancelled"]),
        error: z.json(),
      }),
    ]),
  ),
  "outreach-report": z.strictObject({
    counts: z.record(z.string(), z.int()),
    companies: z.array(outreach),
    failed: z.array(z.string()),
  }),
  event: z.strictObject({
    id: text(200),
    type: text(120),
    source: text(120),
    occurredAt: z.iso.datetime({ offset: true }),
    observedAt: z.iso.datetime({ offset: true }),
    payload: z.record(z.string(), z.json()),
  }),
  market,
  "company-list": companyList,
  identities,
  cohort,
  company,
  // The items and results ports of a foreach node.
  "Item<company>[]": z.array(
    z.strictObject({ key: z.string(), value: company }),
  ),
  "ItemResult<company>[]": z.array(
    z.discriminatedUnion("status", [
      z.strictObject({
        key: z.string(),
        status: z.literal("complete"),
        value: company,
      }),
      z.strictObject({
        key: z.string(),
        status: z.enum(["failed", "skipped", "cancelled"]),
        error: z.json(),
      }),
    ]),
  ),
  comparison: z.strictObject({
    before: hash,
    after: hash,
    sameInput: z.boolean(),
    rulesRemoved: z.array(z.string()),
    rulesAdded: z.array(z.string()),
    counts: z.strictObject({
      old: z.int(),
      entries: z.int(),
      exits: z.int(),
      new: z.int(),
    }),
    // Companies by "old verdict > new verdict". The cells sum to every company.
    transitions: z.record(z.string(), z.int()),
    companies: z.array(
      z.strictObject({
        accountId: z.string(),
        name: z.string(),
        change: z.enum(["entered", "left", "stayed in", "stayed out"]),
        cause: z
          .enum(["rule", "evidence", "rule and evidence", "coverage"])
          .nullable(),
        old: standing,
        new: standing,
      }),
    ),
  }),
  measurement: z.strictObject({
    name: z.string(),
    cohort: hash,
    rules: z.array(hash),
    population: z.string(),
    denominator: z.string(),
    missing: z.string(),
    method: z.string(),
    seed: z.string().nullable(),
    companies: z.int(),
    known: z.int(),
    unknown: z.int(),
    results: z.record(z.string(), z.number().nullable()),
    interval: z.tuple([z.number(), z.number()]).nullable(),
    limits: z.string(),
  }),
  "source-plan": z.strictObject({
    market,
    snapshot: z.record(z.string(), z.json()),
    proposal: z.record(z.string(), z.json()),
  }),
  "approved-sources": z.strictObject({
    market,
    plan,
    proposalHash: hash.nullable(),
  }),
  "source-run": z.strictObject({
    market,
    run: z.int().positive(),
    version: z.int().positive(),
    status: z.string(),
    coverage: z.array(coverage),
  }),
  packet: z.strictObject({
    id: hash,
    cohort: hash,
    market,
    companies: z.array(
      z.strictObject({
        accountId: z.string(),
        name: z.string(),
        reason: z.string(),
        facts: z.array(claim),
        counterevidence: z.array(claim),
        unknowns: z.array(z.string()),
        sources: company.shape.sources,
        decisions: company.shape.decisions,
      }),
    ),
    held: z.array(outside),
    coverage: z.array(coverage),
    note: z.string(),
  }),
};
export type PortType = keyof typeof portTypes;
export type PortValue<T extends PortType> = z.infer<(typeof portTypes)[T]>;

// The evidence a rule reads, without observation times that change every read.
export function evidenceHash(
  company: Pick<Company, "row"> & Partial<Company>,
): string {
  const { observed_at, source_ref, ...fields } = company.row;
  return digest([
    Object.entries(fields).sort(([a], [b]) => (a < b ? -1 : 1)),
    (company.observations ?? []).map((o) => [o.family, o.source, o.value]),
    (company.claims ?? []).map((c) => [c.kind, c.status, c.value]),
    Object.entries(company.decisions ?? {}).map(([k, d]) => [k, d.choice]),
  ]);
}

export function sealCohort(value: Omit<Cohort, "id">): Cohort {
  return { id: digest(value), ...value };
}
