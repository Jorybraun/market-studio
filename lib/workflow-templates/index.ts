import { researchModelRefs } from "../workflow-operations/models";
import { jevVersionHash } from "../agents/workflow-models/jev";
import {
  graphDefinition,
  type GraphDefinition,
  type GraphNode,
  type Json,
  type Port,
} from "../workflow/contract";

// Starter graphs. They are saved as ordinary graphs, so an operator or Eve can
// change every step and connection. The server gives them no special treatment.

const operation = (
  id: string,
  title: string,
  name: string,
  config: Record<string, Json> = {},
  brief = "",
): GraphNode => ({
  kind: "operation",
  id,
  title,
  brief,
  operation: name,
  revision: 1,
  config,
});
const required = (type: string): Port => ({ type, required: true });
const optional = (type: string): Port => ({ type, required: false });

// Each wire is "node.port > node.port".
function graph(
  id: string,
  name: string,
  inputs: Record<string, Port>,
  outputs: Record<string, Port>,
  nodes: GraphNode[],
  wires: string[],
): GraphDefinition {
  const endpoint = (value: string) => {
    const [node, port] = value.split(".");
    return { node, port };
  };
  return graphDefinition.parse({
    schemaVersion: 1,
    id,
    name,
    inputs,
    outputs,
    nodes,
    edges: wires.map((wire, index) => {
      const [from, to] = wire.split(" > ").map(endpoint);
      return { id: "wire-" + (index + 1), from, to };
    }),
  });
}

const findFromSignals = graph(
  "find-from-signals",
  "Find companies from web signals",
  { market: required("market") },
  { companies: required("company-list") },
  [
    operation("sources", "Choose signal sources", "define-sources", {
      clues: ["acquisition search", "identify acquisition targets"],
      against: ["automated deal sourcing"],
      sources: [
        {
          id: "search1",
          kind: "search",
          queries: ["UK acquisition search advisory identify targets"],
          results: 5,
          read: 8,
          exclude: ["linkedin.com", "facebook.com", "instagram.com", "x.com"],
          account: false,
        },
      ],
    }),
    operation("collect", "Read the sources", "collect-sources"),
    operation("list", "List companies found", "companies-from-sources"),
    operation(
      "confirm",
      "Confirm websites on the register",
      "confirm-companies",
      {
        pages: [
          "/",
          "/contact",
          "/privacy-policy",
          "/privacy",
          "/terms",
          "/legal",
        ],
      },
    ),
  ],
  [
    "input.market > sources.market",
    "sources.sources > collect.sources",
    "collect.collected > list.run",
    "collect.partial > list.run",
    "collect.unknown > list.run",
    "list.companies > confirm.companies",
    "list.unknown > confirm.companies",
    "confirm.companies > output.companies",
  ],
);

const findCompanies = graph(
  "find-companies",
  "Find companies in a market",
  { market: required("market") },
  { cohort: optional("cohort"), incomplete: optional("cohort") },
  [
    operation("register", "Search Companies House", "discover-companies"),
    {
      kind: "subgraph",
      id: "signals",
      title: "Search web signals",
      brief: "",
      body: { graph: "find-from-signals", revision: 1 },
    },
    operation("combine", "Combine both lists", "merge-companies"),
    operation("identity", "Match legal companies", "resolve-identity"),
    operation("check", "Check unclear matches", "review-identity"),
    operation("freeze", "Freeze the company list", "freeze-cohort"),
  ],
  [
    "input.market > register.market",
    "input.market > signals.market",
    "register.companies > combine.first",
    "register.unknown > combine.first",
    "signals.companies > combine.second",
    "combine.companies > identity.companies",
    "identity.resolved > freeze.identities",
    "identity.unknown > check.identities",
    "check.reviewed > freeze.identities",
    "freeze.cohort > output.cohort",
    "freeze.empty > output.incomplete",
    "freeze.unknown > output.incomplete",
  ],
);

const researchCompany = graph(
  "research-company",
  "Research one company",
  { item: required("company") },
  { result: required("company") },
  [
    operation("enrich", "Add saved evidence", "enrich-company", {
      sources: [
        {
          schedule: {
            sourceId: "search1",
            kind: "search",
            family: "web",
            sourceRevision: 1,
            connectorRevision: 1,
            maxPages: 5,
            pageSize: 20,
            attempts: 1,
            timeoutMs: 15000,
          },
          purpose: "Company research",
          query: "Saved public pages",
          termsRef: "operator-approved",
          retentionDays: 90,
        },
      ],
    }),
    operation("read", "Read what the company does", "read-facts", {
      kind: "service_offering",
      ...researchModelRefs,
    }),
    operation("verify", "Check each fact independently", "verify-facts"),
  ],
  [
    "input.item > enrich.company",
    "enrich.enriched > read.company",
    "enrich.unknown > read.company",
    "read.read > verify.company",
    "read.unknown > output.result",
    "verify.supported > output.result",
    "verify.contradicted > output.result",
    "verify.unknown > output.result",
  ],
);

const compareRule = graph(
  "compare-one-rule",
  "Test one rule change",
  { cohort: required("cohort") },
  { comparison: required("comparison") },
  [
    operation("before", "Current rule", "filter-cohort", {
      rules: [
        {
          name: "Service evidence",
          when: {
            count: {
              field: "claims",
              where: { field: "status", op: "equals", value: "supported" },
              atLeast: 1,
            },
          },
        },
      ],
    }),
    operation("after", "Changed rule", "filter-cohort", {
      rules: [
        {
          name: "Service evidence",
          when: {
            count: {
              field: "claims",
              where: { field: "status", op: "equals", value: "supported" },
              atLeast: 2,
            },
          },
        },
      ],
    }),
    operation("compare", "Show who joined or left", "compare-cohorts", {
      mode: "oneRule",
    }),
  ],
  [
    "input.cohort > before.cohort",
    "input.cohort > after.cohort",
    ...["before", "after"].flatMap((side) =>
      ["matched", "none", "unknown"].map(
        (route) => `${side}.${route} > compare.${side}`,
      ),
    ),
    "compare.changed > output.comparison",
    "compare.unchanged > output.comparison",
  ],
);

const qualifyCompany = graph(
  "qualify-company",
  "Qualify one company",
  { item: required("company") },
  { result: required("company") },
  [
    operation("rules", "Apply fixed rules", "route-company", {
      name: "qualification",
      cases: [
        {
          route: "notQualified",
          when: {
            not: { field: "company.status", op: "equals", value: "active" },
          },
        },
      ],
      otherwise: "askJev",
    }),
    operation("jev", "Ask Jev", "decide-company", {
      name: "qualification",
      agent: "jev",
      versionHash: jevVersionHash,
      prompt:
        "Decide whether this company performs buy-side acquisition search for clients. Use verified service evidence only.",
      question:
        "Does the evidence show that this company finds acquisition targets for clients?",
      choices: [
        {
          route: "qualified",
          meaning: "The evidence states that it offers this service",
        },
        {
          route: "notQualified",
          meaning: "The evidence shows that it offers something else",
        },
      ],
      minProbability: 0.8,
    }),
  ],
  [
    "input.item > rules.company",
    "rules.askJev > jev.company",
    "rules.notQualified > output.result",
    "rules.unknown > output.result",
    "jev.qualified > output.result",
    "jev.notQualified > output.result",
    "jev.unknown > output.result",
  ],
);

const qualifyCompanies = graph(
  "qualify-companies",
  "Qualify companies",
  { cohort: required("cohort") },
  { cohort: required("cohort") },
  [
    operation("split", "Take each company", "split-cohort"),
    {
      kind: "foreach",
      id: "each",
      title: "Qualify each company",
      brief: "",
      body: { graph: "qualify-company", revision: 1 },
      maxItems: 1000,
      concurrency: 4,
      onItemFailure: "collect",
    },
    operation("gather", "Gather the decisions", "collect-companies"),
  ],
  [
    "input.cohort > split.cohort",
    "input.cohort > gather.cohort",
    "split.items > each.items",
    "each.results > gather.results",
    "gather.cohort > output.cohort",
    "gather.unknown > output.cohort",
  ],
);

const marketPlan = graph(
  "market-plan",
  "Market plan",
  {},
  {
    approved: optional("packet"),
    needsResearch: optional("packet"),
    rejected: optional("packet"),
    incomplete: optional("cohort"),
    comparison: optional("comparison"),
  },
  [
    operation(
      "market",
      "Define the market",
      "define-market",
      {
        name: "UK management consultancies",
        question: "Which UK advisers search for acquisition targets?",
        jurisdiction: "GB",
        industries: ["70229"],
      },
      "Set the industries, area, company attributes, exclusions and evidence rules.",
    ),
    {
      kind: "subgraph",
      id: "find",
      title: "Find companies",
      brief: "",
      body: { graph: "find-companies", revision: 1 },
    },
    operation("split", "Take each company", "split-cohort"),
    {
      kind: "foreach",
      id: "research",
      title: "Research each company",
      brief: "",
      body: { graph: "research-company", revision: 1 },
      maxItems: 1000,
      concurrency: 4,
      onItemFailure: "collect",
    },
    operation("gather", "Gather the results", "collect-companies"),
    {
      kind: "subgraph",
      id: "test-rule",
      title: "Test one rule change",
      brief: "",
      body: { graph: "compare-one-rule", revision: 1 },
    },
    {
      kind: "subgraph",
      id: "qualify",
      title: "Qualify companies",
      brief: "Sort companies into qualified, not qualified or needs evidence.",
      body: { graph: "qualify-companies", revision: 1 },
    },
    operation("review", "Review the research packet", "review-packet"),
  ],
  [
    "market.market > find.market",
    "find.cohort > split.cohort",
    "find.cohort > gather.cohort",
    "find.incomplete > output.incomplete",
    "split.items > research.items",
    "research.results > gather.results",
    "gather.cohort > qualify.cohort",
    "gather.unknown > qualify.cohort",
    "qualify.cohort > review.cohort",
    "gather.cohort > test-rule.cohort",
    "gather.unknown > test-rule.cohort",
    "test-rule.comparison > output.comparison",
    "review.approved > output.approved",
    "review.needsResearch > output.needsResearch",
    "review.rejected > output.rejected",
  ],
);

const contactOnce = graph(
  "send-and-wait",
  "Send one message and wait",
  { state: required("outreach") },
  { continue: optional("outreach"), complete: optional("outreach") },
  [
    operation("draft", "Draft the next message", "draft-message", {
      messages: [
        {
          subject: "Question for {{company}}",
          body: 'Hi {{name}},\n\nYour site says: "{{evidence}}"\n\nIs finding the right companies still slow for your team?',
        },
        {
          subject: "Following up with {{company}}",
          body: "Hi {{name}},\n\nIs this worth a short call, or should I close it off?",
        },
      ],
    }),
    operation("approve", "Approve the message", "approve-message"),
    operation("handoff", "Hand off the approved draft", "hand-off-draft", {
      doNotContact: [],
    }),
    operation("wait", "Wait for a reply", "wait-for-reply", { days: 4 }),
  ],
  [
    "input.state > draft.outreach",
    "draft.drafted > approve.outreach",
    "draft.finished > output.complete",
    "draft.unknown > output.complete",
    "approve.approved > handoff.outreach",
    "approve.rejected > output.complete",
    "handoff.sent > wait.outreach",
    "handoff.blocked > output.complete",
    "handoff.failed > output.complete",
    "wait.replied > output.complete",
    "wait.noReply > output.continue",
  ],
);

const contactCompany = graph(
  "contact-company",
  "Contact one company",
  { item: required("outreach") },
  { result: required("outreach") },
  [
    operation("contact", "Choose a contact", "choose-contact", {
      contacts: [],
      roles: ["Founder", "Managing Director"],
    }),
    operation(
      "check",
      "Check the do-not-contact list",
      "check-do-not-contact",
      { list: [] },
    ),
    {
      kind: "loop",
      id: "messages",
      title: "Message until they reply",
      brief: "Stops on a reply, a rejection or the last message.",
      body: { graph: "send-and-wait", revision: 1 },
      maxIterations: 5,
    },
  ],
  [
    "input.item > contact.outreach",
    "contact.found > check.outreach",
    "contact.missing > output.result",
    "check.clear > messages.state",
    "check.blocked > output.result",
    "messages.complete > output.result",
    "messages.exhausted > output.result",
  ],
);

const outbound = graph(
  "outbound",
  "Outbound",
  { packet: required("packet") },
  { report: required("outreach-report") },
  [
    operation("prepare", "Take qualified companies", "prepare-outreach", {
      decision: "qualification",
      route: "qualified",
    }),
    {
      kind: "foreach",
      id: "contact",
      title: "Contact each company",
      brief: "",
      body: { graph: "contact-company", revision: 1 },
      maxItems: 1000,
      concurrency: 4,
      onItemFailure: "collect",
    },
    operation("report", "Report outcomes", "report-outreach"),
  ],
  [
    "input.packet > prepare.packet",
    "prepare.items > contact.items",
    "contact.results > report.results",
    "report.report > output.report",
  ],
);

const campaign = graph(
  "campaign",
  "Full campaign",
  {},
  { report: optional("outreach-report") },
  [
    {
      kind: "subgraph",
      id: "plan",
      title: "Market plan",
      brief: "Find, research and qualify companies, then review them.",
      body: { graph: "market-plan", revision: 1 },
    },
    {
      kind: "subgraph",
      id: "outbound",
      title: "Outbound",
      brief: "Contact only approved, qualified companies.",
      body: { graph: "outbound", revision: 1 },
    },
  ],
  ["plan.approved > outbound.packet", "outbound.report > output.report"],
);

// Children come before the graphs that use them. Each is saved as revision 1.
export const starterGraphs: readonly GraphDefinition[] = [
  findFromSignals,
  findCompanies,
  researchCompany,
  compareRule,
  qualifyCompany,
  qualifyCompanies,
  marketPlan,
  contactOnce,
  contactCompany,
  outbound,
  campaign,
];
