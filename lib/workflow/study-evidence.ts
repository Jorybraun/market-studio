import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  definitionRevision,
  instant,
  passageSchema,
  readerSchema,
  verifierSchema,
  type FactKind,
} from "../research/facts";
import {
  digest,
  type Claim,
  type Company,
} from "../workflow-operations/values";
import { dimensions } from "./enrichment-study";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const sourceRef = z.looseObject({
  documentId: z.string(),
  source: z.string().min(1),
  kind: z.enum(["page", "record"]),
  url: z.httpUrl(),
  observedAt: instant,
  origin: z.enum(["live", "fixture"]),
  coverage: z.enum(["complete", "limited", "open"]),
  rawHash: hash,
  textHash: hash,
  receiptId: z.string().regex(/\S/),
});
const version = z.looseObject({
  modelRef: z.string().regex(/\S/),
  kind: z.string(),
});
const factRecord = z.object({
  context: z.looseObject({
    accountId: z.string(),
    accountName: z.string(),
    claimId: hash,
    cutoffAt: instant,
    definition: z.looseObject({
      kind: z.string(),
      revision: z.literal(definitionRevision),
    }),
    readerVersion: version.extend({ role: z.literal("reader") }),
    verifierVersion: version.extend({ role: z.literal("verifier") }),
    source: sourceRef,
  }),
  proposal: z.unknown(),
  proposalHash: hash,
  evidence: z.unknown(),
});
const checkRecord = z.object({
  context: z.unknown(),
  proposalHash: hash,
  verdict: z.string(),
  reason: z.string(),
  probabilities: z.unknown(),
  passage: z.unknown(),
});
const span = passageSchema
  .strip()
  .refine(
    ({ excerpt, locator }) =>
      locator.end - locator.start === Array.from(excerpt).length,
  );

// The study only has the frozen references. Reconcile both citations with
// the same reader proposal and company before counting a decisive verdict.
function checkedSource(company: Company, claim: Claim, kind: FactKind) {
  const fact = factRecord.safeParse(claim.fact).data;
  const check = checkRecord.safeParse(claim.check).data;
  if (!fact || !check) return;
  const { context, proposalHash, evidence } = fact;
  const { source, readerVersion, verifierVersion } = context;
  const proposal = readerSchema(kind).safeParse(fact.proposal).data;
  const passage = span.safeParse(check.passage).data;
  if (
    proposal?.state !== "observed" ||
    context.claimId !== claim.id ||
    context.accountId !== company.accountId ||
    context.accountName !== company.row.company_name ||
    context.cutoffAt !== claim.cutoffAt ||
    context.definition.kind !== kind ||
    readerVersion.kind !== kind ||
    verifierVersion.kind !== kind ||
    readerVersion.modelRef === verifierVersion.modelRef ||
    claim.reader === claim.verifier ||
    source.documentId !== String(claim.documentId) ||
    source.observedAt > claim.cutoffAt ||
    (proposal.eventTime && proposal.eventTime > claim.cutoffAt) ||
    !company.observations.some(
      (o) =>
        o.documentId === claim.documentId &&
        o.source === source.source &&
        o.observed === source.observedAt &&
        (o.url === null || o.url === source.url),
    ) ||
    !isDeepStrictEqual(context.focus ?? null, claim.focus) ||
    (claim.focus !== null &&
      !isDeepStrictEqual(claim.focus, proposal.passage)) ||
    !isDeepStrictEqual(proposal.value, claim.value) ||
    digest(proposal) !== proposalHash ||
    !span.safeParse(proposal.passage).success ||
    !isDeepStrictEqual(evidence, {
      ...source,
      claimId: claim.id,
      ...proposal.passage,
    }) ||
    !isDeepStrictEqual(check.context, context) ||
    check.proposalHash !== proposalHash ||
    check.verdict !== claim.status ||
    !passage ||
    !isDeepStrictEqual(check.passage, {
      ...source,
      claimId: claim.id,
      ...passage,
    }) ||
    (claim.status === "supported" &&
      !isDeepStrictEqual(check.passage, evidence)) ||
    !verifierSchema.safeParse({
      verdict: check.verdict,
      reason: check.reason,
      probabilities: check.probabilities,
      passage,
    }).success
  )
    return;
  return source;
}

export function studyEvidence(members: Company[]) {
  const sources: ReturnType<typeof checkedSource>[] = [];
  const cells = dimensions.map((kind) =>
    members.map((company) => {
      let yes = false;
      let no = false;
      for (const claim of company.claims) {
        if (
          claim.kind !== kind ||
          (claim.status !== "supported" && claim.status !== "contradicted")
        )
          continue;
        const source = checkedSource(company, claim, kind);
        sources.push(source);
        if (!source) continue;
        if (claim.status === "supported") yes = true;
        else no = true;
      }
      if (yes) return no ? "both" : "supported";
      return no ? "contrary" : "unresolved";
    }),
  );
  const coverage = dimensions.map((kind, i) => {
    const counts = { kind, supported: 0, contrary: 0, both: 0, unresolved: 0 };
    for (const state of cells[i]) counts[state]++;
    return counts;
  });
  return { cells, coverage, sources };
}
