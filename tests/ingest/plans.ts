import { newSource, type Source, type Plan } from "../../lib/ingest/plan";

// Data for offline schema and persistence checks only.
export const initialPlan = (): Plan => {
  const search = newSource("search", []) as Extract<Source, { kind: "search" }>;
  return {
    schemaVersion: 1,
    kind: "ingestion",
    revision: 1,
    name: "M&A target research",
    brief: {
      question:
        "UK M&A advisers that may spend significant analyst time finding acquisition targets",
      geography: "GB",
      clues: [
        "identify acquisition targets",
        "build target lists",
        "analysts do the research",
        "market research",
        "approach business owners",
      ],
      against: ["AI-driven market research", "automated deal sourcing"],
    },
    sources: [
      {
        ...search,
        queries: [
          "UK acquisition search advisory identify off-market targets",
          "UK M&A adviser analysts target research buy-side",
        ],
        results: 5,
        read: 8,
      },
    ],
    limits: { attempts: 2, paidCalls: 0 },
  };
};
export function marketPreset(id: "pipey" | "advisory") {
  if (id === "pipey") {
    return {
      goal: "Which London employers are hiring a permanent UK engineer to work directly with customers, write integration code and own the production rollout?",
      thesis: {
        segment: "London software employers hiring forward deployed engineers",
        alternative:
          "London teams advertising the same delivery work under solutions engineer titles",
        rationale:
          "Start with explicit deployment roles. Solutions roles may uncover more employers, but some hand off implementation after the demo.",
        icp: 'Employers requiring "work with customers", "write production code" and "own deployment"',
        buyer:
          "Verify the deployment lead or hiring engineering manager who sets the technical bar. Consider a founder only if they own the search.",
        approver:
          "Check supplier access with Talent and identify the budget holder authorised to sign agency terms for this vacancy.",
        trigger:
          "A new or materially changed vacancy on the employer’s own board names a customer integration to ship.",
        window:
          "Recheck the live requisition at review. Record the posting and observation dates separately and ignore unchanged reposts.",
        exclusions:
          "Exclude demo-only pre-sales, internal platform work, contracts and roles closed to UK applicants.",
        hold: "Stop on agency restrictions. Hold stale or conflicting listings and unclear UK employment or duties. Require two independent current sources for the owner and evidence of a permitted supplier route.",
      },
      proposal: {
        name: "London deployment engineering hires",
        source: "careers" as const,
        query:
          'London UK careers "forward deployed engineer" customer integrations production',
        clues: [
          "work with customers",
          "write production code",
          "own deployment",
        ],
        against: "pre-sales demos",
        counterQuery:
          'London UK careers "solutions engineer" customer integrations pre-sales demos',
        check:
          "Does this engineer own the customer launch through production? Verify funding and permanent UK employment separately. What evidence shows the employer’s shortlist lacks that experience?",
      },
    };
  }

  if (id === "advisory") {
    return {
      goal: "Which UK buy-side advisers build acquisition target lists for clients, and where might analysts repeat work across mandates?",
      thesis: {
        segment:
          "UK buy-side advisers building target lists for each acquisition search",
        alternative:
          "UK buy-side advisers using automated deal sourcing to generate shortlists",
        rationale:
          "A new buyer mandate lets us trace one target list from research to review. Automated sourcing may cover discovery but leave analysts reconciling records.",
        icp: "Look for a UK advisory team running repeat searches for buyers where analysts may rekey or deduplicate targets before partner review.",
        buyer:
          "Verify the research or origination lead responsible for how analysts assemble and check the target list.",
        approver:
          "Identify the advisory partner or managing director who can commit budget for research automation.",
        trigger:
          "The adviser announces a new buy-side mandate to identify acquisition targets for a client.",
        window:
          "At review, check the dated announcement against current search criteria. A completed transaction or unchanged service page cannot establish an active mandate.",
        exclusions:
          "Exclude sell-side-only brokers, investors sourcing solely for themselves and software vendors.",
        hold: "Hold if the mandate is undated, sources conflict or analyst duties are unclear. Check who owns the work and whether the firm permits a direct channel.",
      },
      proposal: {
        name: "UK buy-side acquisition search",
        source: "services" as const,
        query:
          'UK "buy-side" advisory services acquisition search "identify acquisition targets"',
        clues: [
          "identify acquisition targets",
          "build target lists",
          "screen targets",
        ],
        against: "automated deal sourcing",
        counterQuery:
          'UK "buy-side" advisory services acquisition search "automated deal sourcing"',
        check:
          "For the latest buyer mandate, which target records do analysts compile or reconcile by hand, and which steps, if any, are already automated?",
      },
    };
  }

  throw new Error("Unknown market preset.");
}
