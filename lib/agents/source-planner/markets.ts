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
        icp: "Look for a funded permanent UK hire tied to a customer launch. Check whether the employer’s own shortlist lacks someone who can code and run the rollout.",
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
          "Does the employer’s current posting say this hire works with users, writes the integration and owns it in production, or does another team take over after the demo?",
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
