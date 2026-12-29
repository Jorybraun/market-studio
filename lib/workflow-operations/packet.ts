import { z } from "zod";
import { defineOperation } from "./define";
import { checkedPassage } from "../agents/specialist-evidence";
import { digest as claimDigest } from "../workflow/json";
import { digest, type Cohort, type Company, type PortValue } from "./values";

// A reread can replace the passage or verdict while keeping a claim's ID.
// Resolve citations against the exact snapshot seen by the specialist.
export function currentDecisions(company: Company): Company["decisions"] {
  const entries = Object.entries(company.decisions);
  if (!entries.some(([, d]) => d.agent.startsWith("eve:") && d.choice))
    return company.decisions;
  const current = new Map<string, string | null>();
  for (const c of company.claims) {
    const valid =
      !current.has(c.id) &&
      company.documents.includes(c.documentId) &&
      checkedPassage(company.accountId, c);
    current.set(c.id, valid ? claimDigest(c) : null);
  }
  return Object.fromEntries(
    entries.map(([name, d]) => {
      if (!d.agent.startsWith("eve:") || !d.choice) return [name, d];
      const ids = new Set(d.evidence);
      if (
        ids.size > 0 &&
        ids.size === d.evidence.length &&
        ids.size === Object.keys(d.evidenceDigests ?? {}).length &&
        d.evidence.every(
          (id) =>
            current.get(id) && current.get(id) === d.evidenceDigests?.[id],
        )
      )
        return [name, d];
      return [
        name,
        {
          agent: d.agent,
          choice: null,
          evidence: [],
          reason: "The original evidence changed or is unavailable.",
          unknown: "The earlier recommendation needs review.",
          nextCheck: "Run the specialist again on the current evidence.",
        },
      ];
    }),
  );
}

export function buildPacket(cohort: Cohort, note: string): PortValue<"packet"> {
  const body = {
    cohort: cohort.id,
    market: cohort.market,
    companies: cohort.members.map((company) => {
      const decisions = currentDecisions(company);
      return {
        accountId: company.accountId,
        name: company.row.company_name,
        reason: company.reason,
        facts: company.claims.filter((c) => c.status === "supported"),
        counterevidence: company.claims.filter(
          (c) => c.status === "contradicted",
        ),
        unknowns: [
          ...company.claims
            .filter((c) => !["supported", "contradicted"].includes(c.status))
            .map((c) => `${c.kind}: ${c.status}`),
          ...company.sources
            .filter((s) => !["observed", "not applicable"].includes(s.state))
            .map((s) => `${s.source} ${s.family}: ${s.state}`),
          ...Object.entries(decisions)
            .filter(([, d]) => !d.choice)
            .map(([name, d]) => `${name}: ${d.reason}`),
        ],
        sources: company.sources,
        decisions,
      };
    }),
    held: cohort.held,
    coverage: cohort.coverage,
    note,
  };
  return { id: digest(body), ...body };
}

const routes = ["approved", "needsResearch", "rejected"] as const;
export const packetOperations = [
  defineOperation({
    id: "review-packet",
    title: "Review the research packet",
    description:
      "Hold for a person to review facts, contrary evidence, unknowns and source gaps for each company.",
    config: z.strictObject({}),
    defaultConfig: {},
    inputs: { cohort: { type: "cohort" } },
    outputs: {
      approved: "packet",
      needsResearch: "packet",
      rejected: "packet",
    },
    effect: "pure",
    choices: () => [...routes],
    policy: {
      authority: "person",
      budget: "No calls.",
      retry: { automatic: true, reason: "The recorded decision is reused." },
      sideEffect: "None. Nothing is sent or published.",
      trace: "The choice, packet hash and company count.",
    },
    run({ inputs: { cohort }, decision }) {
      if (!decision)
        return {
          reason: "Review this research packet",
          choices: [...routes],
          payload: buildPacket(cohort, ""),
        };
      const port = z.enum(routes).parse(decision.choice);
      const value = buildPacket(cohort, decision.note);
      return {
        port,
        value,
        summary: `${port}: ${value.companies.length} companies, packet ${value.id.slice(0, 12)}`,
      };
    },
  }),
];
