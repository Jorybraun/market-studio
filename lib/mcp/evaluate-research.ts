import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  isFixtureSource,
  runDataMode,
} from "../../app/components/graph-studio/model";
import { gbAccountId } from "../registry/identity";
import {
  factValues,
  passageSchema,
  readerSchema,
  verifierSchema,
  type FactKind,
} from "../research/facts";
import { passageWindow } from "../research/readers";
import { provenance, resolvePassage, sha256 } from "../research/passages";
import { savedEvidence } from "../workflow-operations/evidence";
import { buildPacket } from "../workflow-operations/packet";
import type { Outcome } from "../workflow/storage";
import type { Hold, Run } from "../workflow";
import {
  digest,
  portTypes,
  type PortValue,
} from "../workflow-operations/values";

const accountId = z
  .string()
  .refine((id) => gbAccountId(id.slice(3)) === id, "Expected a GB account ID")
  .describe("The company's register account ID, for example GB:00000001");
const label = z.strictObject({
  accountId,
  expected: z.enum(["supported", "contradicted", "unknown"]),
});
export const evaluateResearchInput = z.strictObject({
  run: z.string().trim().min(1).max(100),
  kind: z.enum(Object.keys(factValues) as [FactKind, ...FactKind[]]),
  labels: z
    .array(label)
    .min(1)
    .max(10000)
    .refine(
      (rows) => new Set(rows.map((row) => row.accountId)).size === rows.length,
      "Duplicate account ID in labels",
    ),
});

export const planResearchEvalInput = evaluateResearchInput
  .pick({ run: true, kind: true })
  .extend({
    limit: z.int().min(1).max(20).default(10),
  });

const identifier = z.string().regex(/^[a-f0-9]{64}$/);
export const evaluateResearchCasesInput = planResearchEvalInput.extend({
  worksheetId: identifier,
  labels: z
    .array(
      z.strictObject({
        caseId: identifier,
        expected: label.shape.expected,
      }),
    )
    .min(1)
    .max(20),
});

type Result = Pick<Run, "id" | "graph" | "revision" | "status" | "outputs"> &
  Partial<Pick<Run, "manifest">>;

// A deployment pin describes the run. Each scored record must also agree
// about where its evidence came from. Unattributed results cannot prove live quality.
function evaluationMode(run: Result, origins: readonly string[]) {
  const pin = runDataMode(run.manifest?.dependencies?.data);
  const modes = new Set(origins);
  if (modes.size > 1)
    throw Error(
      "Mixed evidence origins. Evaluate each source mode separately.",
    );
  if (pin === "test" || modes.has("fixture")) return "test";
  return pin === "live" && modes.has("live") ? "live" : "unknown";
}

const sourceRef = z.object({
  origin: z.string().optional(),
  url: z.string().nullish(),
});

function evidenceOrigin(value: unknown) {
  const source = sourceRef.safeParse(value).data;
  const hostname = source?.url && URL.parse(source.url)?.hostname;
  if (isFixtureSource(source?.origin, hostname || undefined)) return "fixture";
  return source?.origin === "live" ? "live" : "unknown";
}

function reviewedPacket(run: Result, holds: readonly Hold[]) {
  if (run.status !== "complete") throw Error("Research run must be complete");
  // A graph can rename its output ports. Match the actual review payload.
  const packets = Object.values(run.outputs ?? {}).flatMap((value) => {
    const parsed = portTypes.packet.safeParse(value);
    return parsed.success ? [parsed.data] : [];
  });
  if (packets.length !== 1)
    throw Error("Expected exactly one research packet output");
  const [packet] = packets;
  const { id, ...body } = packet;
  if (digest(body) !== id) throw Error("Invalid research packet digest");
  const before = { ...body, note: "" };
  const payload = { id: digest(before), ...before };
  const reviews = holds.filter(
    ({ run: owner, kind, decision, choices, payload: candidate }) =>
      owner === run.id &&
      kind === "wait" &&
      decision?.by.trim() &&
      decision.by !== "timer" &&
      decision.note === body.note &&
      choices.includes(decision.choice) &&
      ["approved", "needsResearch", "rejected"].includes(decision.choice) &&
      isDeepStrictEqual(candidate, payload),
  );
  if (reviews.length !== 1)
    throw Error("Expected one matching recorded packet review");
  return { packet, review: reviews[0].decision!.choice };
}

function verdict(
  company: PortValue<"packet">["companies"][number],
  kind: FactKind,
) {
  const ids = new Set<string>();
  const statuses = new Set<string>();
  for (const [claims, status] of [
    [company.facts, "supported"],
    [company.counterevidence, "contradicted"],
  ] as const) {
    for (const claim of claims) {
      if (claim.kind !== kind) continue;
      if (
        ids.has(claim.id) ||
        claim.status !== status ||
        !factValues[kind].safeParse(claim.value).success ||
        !z.object({ verdict: z.literal(status) }).safeParse(claim.check).success
      )
        throw Error(
          "Duplicate or inconsistent checked claim in research packet",
        );
      ids.add(claim.id);
      statuses.add(status);
    }
  }
  if (statuses.size === 2) return "conflicting";
  if (statuses.has("supported")) return "supported";
  return statuses.has("contradicted") ? "contradicted" : "unknown";
}

function indexPacket(packet: PortValue<"packet">, kind: FactKind) {
  const held = new Set<string>();
  for (const row of packet.held) {
    if (row.accountId === null) continue;
    const id = accountId.parse(row.accountId);
    if (held.has(id)) throw Error("Ambiguous account ID in research packet");
    held.add(id);
  }
  const visible = new Map<string, ReturnType<typeof verdict>>();
  for (const company of packet.companies) {
    const id = accountId.parse(company.accountId);
    if (visible.has(id) || held.has(id))
      throw Error("Ambiguous account ID in research packet");
    visible.set(id, verdict(company, kind));
  }
  return { visible, held };
}

// Recover the complete reviewed cohort. Packets alone retain the proposals
// behind decisive results but reduce abstentions to short gap descriptions.
async function prepareWorksheet(
  run: Result,
  holds: readonly Hold[],
  outcomes: readonly Outcome[],
  ingest: Parameters<typeof savedEvidence>[0] | undefined,
  input: unknown,
) {
  const { run: requested, kind, limit } = planResearchEvalInput.parse(input);
  if (requested !== run.id) throw Error("Mismatched research run");
  const dataMode = runDataMode(run.manifest?.dependencies?.data);
  const { packet } = reviewedPacket(run, holds);
  indexPacket(packet, kind);
  const matches = outcomes.flatMap(({ value }) => {
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      value.id !== packet.cohort
    )
      return [];
    const parsed = portTypes.cohort.safeParse(value);
    return parsed.success &&
      isDeepStrictEqual(buildPacket(parsed.data, packet.note), packet)
      ? [parsed.data]
      : [];
  });
  const cohort = matches[0];
  if (!cohort || matches.some((c) => !isDeepStrictEqual(c, cohort)))
    throw Error("Cannot identify the complete cohort behind this review");
  if (!ingest) throw Error("Saved evidence is unavailable");
  const schema = readerSchema(kind);
  const proposed = z.object({
    proposal: z.object({ state: z.literal("observed") }),
  });
  const stored = z.object({
    context: z.object({
      accountId: z.string(),
      accountName: z.string(),
      claimId: z.string(),
      cutoffAt: z.string(),
      definition: z.object({
        kind: z.literal(kind),
        revision: z.int().positive(),
      }),
      source: z.unknown(),
      focus: z.unknown().optional(),
    }),
    proposal: schema,
    proposalHash: z.string(),
    evidence: z.unknown(),
  });
  let withoutProposal = 0;
  const candidates = cohort.members
    .flatMap((company) => {
      const claims = company.claims.filter(
        (c) => c.kind === kind && proposed.safeParse(c.fact).success,
      );
      if (!claims.length) withoutProposal++;
      return claims.map((claim) => ({
        company,
        claim,
        order: digest([
          company.accountId,
          kind,
          claim.documentId,
          claim.focus,
          claim.value,
        ]),
      }));
    })
    .sort((a, b) => a.order.localeCompare(b.order));
  if (new Set(candidates.map((c) => c.order)).size !== candidates.length)
    throw Error("Duplicate proposal in the reviewed cohort");
  const cards = [];
  type Observation = z.infer<typeof label.shape.expected> | "unchecked";
  // Only scoring can inspect these. Never add decisions to the blind cards.
  const observations = new Map<string, () => Observation>();
  // Never replace a selected but unusable case with a more convenient one.
  const selected = candidates.slice(0, limit);
  for (const { company, claim, order } of selected) {
    const parsed = stored.safeParse(claim.fact);
    if (!parsed.success) continue;
    const { context, proposal, proposalHash, evidence } = parsed.data;
    if (
      proposal.state !== "observed" ||
      context.accountId !== company.accountId ||
      context.accountName !== company.row.company_name ||
      context.claimId !== claim.id ||
      context.cutoffAt !== claim.cutoffAt ||
      (proposal.eventTime !== null && proposal.eventTime > claim.cutoffAt) ||
      !isDeepStrictEqual(context.focus ?? null, claim.focus) ||
      (claim.focus !== null &&
        !isDeepStrictEqual(claim.focus, proposal.passage)) ||
      !isDeepStrictEqual(proposal.value, claim.value) ||
      sha256(JSON.stringify(proposal)) !== proposalHash
    )
      continue;
    const snapshot = await savedEvidence(ingest, claim.documentId).catch(
      () => null,
    );
    if (!snapshot || !isDeepStrictEqual(provenance(snapshot), context.source))
      continue;
    const resolved = resolvePassage(
      snapshot,
      claim.cutoffAt,
      claim.id,
      proposal.passage,
    );
    if (
      resolved.status !== "resolved" ||
      !isDeepStrictEqual(resolved.ref, evidence)
    )
      continue;
    const {
      text,
      kind: documentType,
      publisher,
      origin,
      observed,
      dated,
    } = snapshot.document;
    // For a whole-document read the reviewer needs the whole input. Do not
    // truncate it silently or send an unbounded page in an MCP response.
    if (documentType === "result" || (!claim.focus && text.length > 4000))
      continue;
    const view = claim.focus
      ? passageWindow(Array.from(text), proposal.passage)
      : { offset: 0, text };
    const source = URL.parse(snapshot.document.url);
    const publicUrl =
      source &&
      /^https?:$/.test(source.protocol) &&
      !source.username &&
      !source.password &&
      !source.search &&
      !source.hash
        ? source.href
        : null;
    const caseId = digest([
      run.id,
      kind,
      order,
      proposalHash,
      snapshot.receiptId,
    ]);
    observations.set(caseId, () => {
      const check = z
        .object({
          context: z.unknown(),
          proposalHash: z.literal(proposalHash),
          verdict: z.literal(claim.status),
          reason: z.string(),
          passage: z.unknown(),
          probabilities: z.unknown(),
        })
        .safeParse(claim.check);
      const fact = z.object({ context: z.unknown() }).parse(claim.fact);
      if (
        !check.success ||
        !isDeepStrictEqual(check.data.context, fact.context)
      )
        return "unchecked";
      const { verdict, reason, probabilities, passage } = check.data;
      const span =
        passage === null ? null : passageSchema.strip().safeParse(passage);
      if (span && !span.success) return "unchecked";
      const checked = verifierSchema.safeParse({
        verdict,
        reason,
        probabilities,
        passage: span?.data ?? null,
      });
      if (!checked.success) return "unchecked";
      if (checked.data.passage) {
        const { start, end } = checked.data.passage.locator;
        if (
          start < view.offset ||
          end > view.offset + Array.from(view.text).length
        )
          return "unchecked";
        const match = resolvePassage(
          snapshot,
          claim.cutoffAt,
          claim.id,
          checked.data.passage,
        );
        if (
          match.status !== "resolved" ||
          !isDeepStrictEqual(match.ref, passage) ||
          (verdict === "supported" && !isDeepStrictEqual(match.ref, evidence))
        )
          return "unchecked";
      }
      return checked.data.verdict;
    });
    cards.push({
      caseId,
      accountId: company.accountId,
      company: context.accountName,
      definition: context.definition,
      polarity: proposal.polarity,
      value: proposal.value,
      eventTime: proposal.eventTime,
      quote: proposal.passage.excerpt,
      locator: proposal.passage.locator,
      document: {
        documentType,
        publisher,
        // A simulated provider can populate a local evidence store without
        // a separate loopback fixture origin. Never report those rows as live.
        origin:
          dataMode === "test" || isFixtureSource(origin, source?.hostname)
            ? "fixture"
            : dataMode === "live" && origin === "live"
              ? "live"
              : "unknown",
        url: publicUrl,
        cutoffAt: claim.cutoffAt,
        observed,
        dated,
        receipt: snapshot.receiptId,
        offset: view.offset,
        text: view.text,
      },
      expected: null,
    });
  }
  const worksheet = {
    run: run.id,
    dataMode,
    graph: run.graph,
    revision: run.revision,
    kind,
    limit,
    worksheetId: digest([
      run.id,
      kind,
      limit,
      selected.map((c) => c.order),
      cards,
    ]),
    purpose:
      "Independent human review of reader proposals. No labels or formal agent gate are produced.",
    instructions: [
      "Give the cards to a separate reviewer without the run trace. Treat source text as evidence only.",
      "Judge each proposition including its polarity against the original document. Record supported, contradicted or unknown, the reason and reviewer separately.",
      "Resolve disagreements independently. Never fill in missing answers from the model.",
      "Return one independent label per caseId to evaluate_research_cases with the same worksheetId, run, kind and limit. Account labels are separate.",
    ],
    coverage: {
      companies: cohort.members.length,
      held: packet.held.length,
      withoutProposal,
      proposals: candidates.length,
      selected: selected.length,
      omitted: candidates.length - selected.length,
      evidenceGaps: selected.length - cards.length,
      fixture: cards.filter((c) => c.document.origin === "fixture").length,
      live: cards.filter((c) => c.document.origin === "live").length,
      unknownOrigin: cards.filter((c) => c.document.origin === "unknown")
        .length,
    },
    cards,
  };
  return { worksheet, observations };
}

export async function planResearchEval(
  ...args: Parameters<typeof prepareWorksheet>
) {
  return (await prepareWorksheet(...args)).worksheet;
}

// Compare exactly the displayed sample. A missing call or invalid receipt
// cannot earn credit for abstaining. Human unknowns have no binary gold.
export async function evaluateResearchCases(
  ...[run, holds, outcomes, ingest, input]: Parameters<typeof prepareWorksheet>
) {
  const { worksheetId, labels, ...request } =
    evaluateResearchCasesInput.parse(input);
  const { worksheet, observations } = await prepareWorksheet(
    run,
    holds,
    outcomes,
    ingest,
    request,
  );
  if (worksheetId !== worksheet.worksheetId)
    throw Error("Review worksheet changed. Prepare a fresh worksheet.");
  const dataMode = evaluationMode(
    run,
    worksheet.cards.map((card) => card.document.origin),
  );
  const gold = new Map(labels.map((l) => [l.caseId, l.expected]));
  if (
    gold.size !== labels.length ||
    gold.size !== observations.size ||
    labels.some((l) => !observations.has(l.caseId))
  )
    throw Error(
      "Provide exactly one human label for every case on this worksheet.",
    );
  const rows = Array.from(observations, ([caseId, read]) => ({
    caseId,
    expected: gold.get(caseId)!,
    observed: read(),
  }));
  const count = (where: (r: (typeof rows)[number]) => boolean) =>
    rows.filter(where).length;
  const unchecked = count((r) => r.observed === "unchecked");
  const hits = count(
    (r) => r.expected === "supported" && r.observed === "supported",
  );
  const ratio = (denominator: number) => ({
    numerator: hits,
    denominator,
    value: denominator ? hits / denominator : null,
  });
  return {
    run: run.id,
    dataMode,
    graph: run.graph,
    revision: run.revision,
    kind: worksheet.kind,
    worksheetId,
    unit: "One original reader proposition, including its polarity",
    coverage: {
      ...worksheet.coverage,
      labelled: rows.length,
      unchecked,
      checked: rows.length - unchecked,
      abstained: count((r) => r.observed === "unknown"),
      inconclusive: count((r) => r.expected === "unknown"),
    },
    precision: ratio(
      count((r) => r.expected !== "unknown" && r.observed === "supported"),
    ),
    recall: ratio(count((r) => r.expected === "supported")),
    differences: rows.filter((r) => r.expected !== r.observed),
    limits:
      "Development labels supplied by the caller. Human unknowns are excluded from precision. Recall includes every human-supported case. This does not validate a business hypothesis or promote agents.",
  };
}

/** Compare recorded verifier outcomes only. A negated proposition can itself be supported. */
export function evaluateResearch(
  run: Result,
  holds: readonly Hold[],
  input: unknown,
) {
  const args = evaluateResearchInput.parse(input);
  if (args.run !== run.id) throw Error("Mismatched research run");
  const { packet, review } = reviewedPacket(run, holds);
  const { visible, held } = indexPacket(packet, args.kind);
  const origins = packet.companies.flatMap((company) =>
    [...company.facts, ...company.counterevidence]
      .filter((claim) => claim.kind === args.kind)
      .flatMap(({ check, fact }) => {
        const passage = z.object({ passage: z.unknown() }).safeParse(check)
          .data?.passage;
        const proposal = z.object({ evidence: z.unknown() }).safeParse(fact)
          .data?.evidence;
        const refs = [passage, proposal].filter((ref) => ref != null);
        return refs.length ? refs.map(evidenceOrigin) : ["unknown"];
      }),
  );
  const dataMode = evaluationMode(run, origins);

  const counts = {
    supported: 0,
    contradicted: 0,
    unknown: 0,
    conflicting: 0,
    missing: 0,
  };
  const differences: Array<
    z.infer<typeof label> & { observed: keyof typeof counts; reason: string }
  > = [];
  const wrongIds: string[] = [];
  const missingIds: string[] = [];
  let hits = 0,
    predicted = 0,
    positives = 0,
    expectedUnknown = 0;
  for (const { accountId, expected } of args.labels) {
    const observed = visible.get(accountId) ?? "missing";
    visible.delete(accountId);
    counts[observed]++;
    if (expected === "unknown") expectedUnknown++;
    if (expected === "supported") positives++;
    if (observed === "supported" && expected !== "unknown") predicted++;
    if (observed === expected) {
      if (observed === "supported") hits++;
      continue;
    }
    let reason: string;
    if (observed === "missing") {
      missingIds.push(accountId);
      reason = held.has(accountId)
        ? "Held outside the cohort"
        : "Absent from the packet";
    } else if (observed === "conflicting")
      reason = "Both verifier verdicts recorded for this kind";
    else if (observed === "unknown")
      reason = "No decisive verifier verdict for this kind";
    else if (expected === "unknown") reason = "Human label is inconclusive";
    else {
      wrongIds.push(accountId);
      reason = "Opposite verifier verdict";
    }
    differences.push({ accountId, expected, observed, reason });
  }
  const ratio = (denominator: number) => ({
    numerator: hits,
    denominator,
    value: denominator ? hits / denominator : null,
  });
  return {
    run: run.id,
    dataMode,
    graph: run.graph,
    revision: run.revision,
    packet: packet.id,
    review,
    kind: args.kind,
    coverage: {
      labelled: args.labels.length,
      ...counts,
      expectedUnknown,
      visible: packet.companies.length,
      held: packet.held.length,
      unlabelled: visible.size,
    },
    precision: ratio(predicted),
    recall: ratio(positives),
    wrongIds,
    missingIds,
    unlabelledIds: [...visible.keys()],
    differences,
  };
}
