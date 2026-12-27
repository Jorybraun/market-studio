import { z } from "zod";
import { defineOperation } from "./define";
import { digest, type Cohort, type PortValue } from "./values";

export function buildPacket(cohort: Cohort, note: string): PortValue<"packet"> {
  const body = {
    cohort: cohort.id,
    market: cohort.market,
    companies: cohort.members.map((company) => ({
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
        ...Object.entries(company.decisions)
          .filter(([, d]) => !d.choice)
          .map(([name, d]) => `${name}: ${d.reason}`),
      ],
      sources: company.sources,
      decisions: company.decisions,
    })),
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
