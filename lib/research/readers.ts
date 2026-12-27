import { isDeepStrictEqual } from "node:util";
import {
  definitionRevision,
  factValues,
  readerSchema,
  verifierSchema,
  type FactKind,
  type Passage,
} from "./facts";
import {
  invoke,
  matchesVersion,
  type AgentVersion,
  type ResearchModel,
} from "./model";
import {
  locatePassage,
  provenance,
  resolvePassage,
  sha256,
  snapshotIssue,
  type EvidenceSnapshot,
} from "./passages";

export type ResearchInput = {
  claimId: string;
  accountId: string;
  accountName: string;
  cutoffAt: string;
  snapshot: EvidenceSnapshot;
  focus?: Passage;
  definition: { kind: FactKind; revision: number };
  readerVersion: AgentVersion;
  verifierVersion: AgentVersion;
};

function binding(input: ResearchInput) {
  return {
    claimId: input.claimId,
    accountId: input.accountId,
    accountName: input.accountName,
    cutoffAt: input.cutoffAt,
    definition: {
      kind: input.definition.kind,
      revision: input.definition.revision,
    },
    source: provenance(input.snapshot),
    ...(input.focus && { focus: structuredClone(input.focus) }),
    readerVersion: input.readerVersion,
    verifierVersion: input.verifierVersion,
  };
}

function gate(input: ResearchInput) {
  const { definition, snapshot, cutoffAt, readerVersion, verifierVersion } =
    input;
  if (
    !input.claimId.trim() ||
    !input.accountId.trim() ||
    !input.accountName.trim()
  )
    return "missing_subject";
  if (
    !Object.hasOwn(factValues, definition.kind) ||
    definition.revision !== definitionRevision ||
    !matchesVersion(readerVersion, "reader", definition.kind) ||
    !matchesVersion(verifierVersion, "verifier", definition.kind) ||
    readerVersion.modelRef === verifierVersion.modelRef
  )
    return "version_mismatch";
  const issue = snapshotIssue(snapshot, cutoffAt);
  if (issue) return issue;
  // Search result descriptions are not a read of the referenced document.
  if (snapshot.document.kind === "result") return "unread_result";
  if (input.focus) {
    const selected = resolvePassage(
      snapshot,
      cutoffAt,
      input.claimId,
      input.focus,
    );
    if (selected.status !== "resolved") return selected.code;
    return null;
  }
  if (
    Buffer.byteLength(snapshot.document.text) >
    readerVersion.limits.maxInputBytes
  )
    return "input_limit";
  return null;
}

export function passageWindow(points: string[], focus: Passage) {
  const offset = Math.max(0, focus.locator.start - 180);
  return {
    offset,
    text: points.slice(offset, focus.locator.end + 180).join(""),
    focus,
  };
}

function modelInput(input: ResearchInput) {
  const { kind, publisher, text } = input.snapshot.document;
  const focus = input.focus;
  return {
    accountName: input.accountName,
    definition: {
      kind: input.definition.kind,
      revision: input.definition.revision,
    },
    document: focus
      ? { kind, publisher, ...passageWindow(Array.from(text), focus) }
      : { kind, publisher, text },
  };
}

function abstain(reason: string) {
  return {
    state: reason === "source_unavailable" ? "source_unavailable" : "unknown",
    reason,
    applicability: "unknown",
    value: null,
    eventTime: null,
    passage: null,
  } as const;
}

export async function readFact(input: ResearchInput, reader: ResearchModel) {
  const context = binding(input);
  const fail = (reason: string) => ({
    context,
    createdAt: new Date().toISOString(),
    proposal: abstain(reason),
    proposalHash: null,
    evidence: null,
  });
  const issue = gate(input);
  if (issue) return fail(issue);
  const result = await invoke(
    reader,
    input.readerVersion,
    readerSchema(input.definition.kind),
    modelInput(input),
  );
  if (result.error) return fail(result.error);
  if (!isDeepStrictEqual(context, binding(input)) || !input.snapshot.permitted)
    return fail("snapshot_mismatch");

  const { text } = input.snapshot.document;
  const proposal =
    result.data.state === "observed"
      ? { ...result.data, passage: locatePassage(text, result.data.passage) }
      : result.data;
  if (proposal.eventTime && proposal.eventTime > input.cutoffAt)
    return fail("future_event");
  // This state describes only this document. Account-level absence still
  // requires exhaustion of the whole scheduled scope by enrichment.
  if (
    proposal.state === "not_observed" &&
    (input.focus || context.source.coverage !== "complete")
  )
    return fail("incomplete_coverage");
  const createdAt = new Date().toISOString();
  if (proposal.state !== "observed")
    return { context, createdAt, proposal, evidence: null, proposalHash: null };
  if (input.focus && !isDeepStrictEqual(input.focus, proposal.passage))
    return fail("wrong_citation");
  const resolved = resolvePassage(
    input.snapshot,
    input.cutoffAt,
    input.claimId,
    proposal.passage,
  );
  if (resolved.status !== "resolved") return fail(resolved.code);
  return {
    context,
    createdAt,
    proposal,
    evidence: resolved.ref,
    proposalHash: sha256(JSON.stringify(proposal)),
  };
}

export type FactObservation = Awaited<ReturnType<typeof readFact>>;

export async function verifyFact(
  input: ResearchInput,
  fact: FactObservation,
  verifier: ResearchModel,
) {
  const context = binding(input);
  const fail = (reason: string) => ({
    context,
    proposalHash: null,
    checkedAt: new Date().toISOString(),
    verdict: "unknown" as const,
    reason,
    probabilities: null,
    passage: null,
  });
  const issue = gate(input);
  if (issue) return fail(issue);
  if (!isDeepStrictEqual(context, fact.context))
    return fail("snapshot_mismatch");
  const parsed = readerSchema(input.definition.kind).safeParse(fact.proposal);
  if (!parsed.success || parsed.data.state !== "observed")
    return fail("no_claim");
  const claim = parsed.data;
  if (input.focus && !isDeepStrictEqual(input.focus, claim.passage))
    return fail("wrong_citation");
  // Use the schema's field order on both sides of a storage round trip.
  const proposalHash = sha256(JSON.stringify(claim));
  if (proposalHash !== fact.proposalHash) return fail("proposal_mismatch");
  const original = resolvePassage(
    input.snapshot,
    input.cutoffAt,
    input.claimId,
    claim.passage,
  );
  if (original.status !== "resolved") return fail(original.code);
  if (!isDeepStrictEqual(original.ref, fact.evidence))
    return fail("snapshot_mismatch");

  const result = await invoke(verifier, input.verifierVersion, verifierSchema, {
    ...modelInput(input),
    claim,
  });
  if (result.error) return fail(result.error);
  if (
    !isDeepStrictEqual(claim, fact.proposal) ||
    fact.proposalHash !== proposalHash
  )
    return fail("proposal_mismatch");
  if (!isDeepStrictEqual(context, binding(input)) || !input.snapshot.permitted)
    return fail("snapshot_mismatch");
  const check = result.data;
  const checkedAt = new Date().toISOString();
  if (!check.passage)
    return { context, proposalHash, checkedAt, ...check, passage: null };
  const resolved = resolvePassage(
    input.snapshot,
    input.cutoffAt,
    input.claimId,
    locatePassage(input.snapshot.document.text, check.passage),
  );
  if (resolved.status !== "resolved") return fail(resolved.code);
  if (
    check.verdict === "supported" &&
    !isDeepStrictEqual(resolved.ref, original.ref)
  )
    return fail("wrong_citation");
  return { context, proposalHash, checkedAt, ...check, passage: resolved.ref };
}

export type ClaimCheck = Awaited<ReturnType<typeof verifyFact>>;
