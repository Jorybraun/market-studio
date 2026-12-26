import { z } from "zod";
import type { DocumentDetail, Source, SourceStatus } from "../ingest/plan";

export const id = z.string().trim().min(1).max(128);
export const instant = z.iso.datetime();
export const positive = z.int().positive();
const member = z.strictObject({
  accountId: id,
  namespace: id,
  number: z.string().regex(/^[A-Z0-9-]{1,32}$/),
});
const families = {
  registry: ["profile", "filing"],
  website: ["website", "role"],
  search: ["web", "news", "jobs", "role"],
  monid: ["company", "post", "jobs", "role"],
} satisfies Record<Source["kind"], string[]>;

const schedule = z
  .strictObject({
    sourceId: id,
    kind: z.enum(["registry", "website", "search", "monid"]),
    family: z.enum([
      "profile",
      "filing",
      "website",
      "web",
      "news",
      "jobs",
      "company",
      "post",
      "role",
    ]),
    sourceRevision: positive,
    connectorRevision: positive,
    maxPages: positive.max(50),
    pageSize: positive.max(100),
    attempts: positive.max(3),
    timeoutMs: positive.max(60000),
  })
  .refine(
    (s) => families[s.kind].includes(s.family),
    "Unsupported source family",
  );

const unique = (keys: string[]) => new Set(keys).size === keys.length;

export const enrichmentPlan = z.strictObject({
  runId: id,
  cohort: z.strictObject({
    id,
    frozen: z.literal(true),
    cutoff: instant,
    members: z
      .array(member)
      .max(10000)
      .refine(
        (members) =>
          unique(members.map((m) => m.accountId)) &&
          unique(members.map((m) => JSON.stringify([m.namespace, m.number]))),
        "Duplicate frozen member",
      ),
  }),
  sources: z
    .array(schedule)
    .min(1)
    .max(16)
    .refine(
      (s) => unique(s.map((x) => JSON.stringify([x.sourceId, x.family]))),
      "Duplicate schedule",
    ),
});
export type EnrichmentPlan = z.infer<typeof enrichmentPlan>;

export const scope = z.strictObject({
  runId: id,
  cohortId: id,
  member,
  source: schedule,
});
export type Scope = z.infer<typeof scope>;

// The operator grant binds one exact member, source revision, purpose and query.
export const grant = z
  .strictObject({
    scope,
    grantId: id,
    termsRef: id,
    budgetRef: id,
    approved: z.literal(true),
    access: z.literal("public"),
    purpose: z.string().trim().min(1).max(240),
    query: z.string().trim().min(1).max(500),
    retentionDays: positive.max(3650),
    expiresAt: instant,
  })
  .refine(
    (g) =>
      g.scope.source.family !== "role" || g.purpose === "buying-group research",
  );
export type Grant = z.infer<typeof grant>;

export type Evidence = {
  // Approved identity mapping from the registry. Null means unresolved.
  accountId: string | null;
  document: DocumentDetail;
  eventAt?: string | null;
  locator?: string;
};

export type Page = {
  sourceRun: string;
  status: SourceStatus;
  exhausted: boolean;
  next: string | null;
  requests: number;
  costMicros: number | null;
  items: Evidence[];
};

export type Coverage = SourceStatus | "not applicable";
export type ReadRequest = Grant & {
  requestKey: string;
  cursor: string | null;
  attempt: number;
  paidCalls: 0;
  signal: AbortSignal;
};

// Reads project permitted evidence only. Acquisition owns external dispatch,
// reservations and any paid acknowledgement reconciliation.
export type ReadSource = (request: ReadRequest) => Promise<Page>;
