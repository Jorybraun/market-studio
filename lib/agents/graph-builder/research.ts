import { z } from "zod";
import { keywords, plan } from "../../ingest/plan";
import { factValues, type FactKind } from "../../research";
import {
  checkGraph,
  graphDefinition,
  id,
  operationKey,
  type GraphDefinition,
  type OperationCatalog,
} from "../../workflow";
import { requiredGrants } from "../../workflow/manifest";
import { studyGoal } from "../../workflow/enrichment-study";
import { market } from "../../workflow-operations/values";
import { starterGraphs } from "../../workflow-templates";
import { graphProposal } from "./proposal";
import { applyPatch } from "./patch";

// Compile the same editable cards as the canvas. No saved graph, model call,
// connector, automatic qualification or grant is involved in a proposal.
export const researchBrief = z.strictObject({
  prefix: id.max(48).describe("Unused graph ID prefix for this plan"),
  name: market.shape.name,
  question: market.shape.question.describe(
    "A falsifiable question about one operating process",
  ),
  industries: market.shape.industries,
  region: market.shape.region,
  clues: plan.shape.brief.shape.clues,
  against: plan.shape.brief.shape.against.min(1),
  supportingQuery: z.string().trim().min(3).max(200),
  contraryQuery: z.string().trim().min(3).max(200),
  kind: z
    .enum(Object.keys(factValues) as [FactKind, ...FactKind[]])
    .default("workflow_step"),
  maxPerIndustry: z.int().min(1).max(100).default(25),
  passagesPerCompany: z.int().min(1).max(3).default(1),
  enrichment: studyGoal.optional(),
});
export type ResearchBrief = z.infer<typeof researchBrief>;

export function researchProposal(
  current: GraphDefinition,
  request: unknown,
  catalog: OperationCatalog,
  existing: readonly string[],
) {
  if (
    current.nodes.length ||
    current.edges.length ||
    Object.keys(current.inputs).length ||
    Object.keys(current.outputs).length
  )
    throw Error("Start a new empty graph to build a research plan.");
  const parsed = researchBrief.safeParse(request);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw Error(issue.path.join(" ") + " — " + issue.message);
  }
  const plan = planResearch(parsed.data, catalog, existing);
  const root = plan.definitions.at(-1)!;
  const subgraphs = plan.definitions.slice(0, -1);
  if (subgraphs.some((g) => g.id === current.id))
    throw Error("Use a new graph prefix.");
  const proposal = graphProposal.parse({
    summary: parsed.data.question,
    assumptions: [
      "Search " +
        parsed.data.name +
        " in " +
        (parsed.data.region ?? "GB") +
        " under SIC " +
        parsed.data.industries.join(", ") +
        ".",
      ...plan.assumptions,
      "Check labels for " +
        plan.evaluation.kind.replaceAll("_", " ") +
        " against an independently reviewed list. Measure process outcomes separately.",
      "Apply creates " +
        (subgraphs.length === 3 ? "three" : subgraphs.length) +
        " reusable graphs and edits this draft. Save and run are separate steps.",
    ],
    subgraphs,
    changes: [
      { type: "rename", name: root.name },
      { type: "setPorts", inputs: root.inputs, outputs: root.outputs },
      ...root.nodes.map((node) => ({ type: "addNode", node })),
      ...root.edges.map((edge) => ({ type: "connect", edge })),
    ],
  });
  return { proposal, preview: applyPatch(current, proposal.changes) };
}

function template(id: string, prefix: string, suffix: string, name: string) {
  const source = starterGraphs.find((g) => g.id === id);
  if (!source) throw Error("Missing starter graph: " + id);
  const graph = structuredClone(source);
  graph.id = prefix + "-" + suffix;
  graph.name = name;
  return graph;
}

function operation(graph: GraphDefinition, id: string) {
  const node = graph.nodes.find((n) => n.id === id);
  if (node?.kind !== "operation") throw Error("Missing operation: " + id);
  return node;
}

export function planResearch(
  request: ResearchBrief,
  catalog: OperationCatalog,
  existing: readonly string[],
) {
  const brief = researchBrief.parse(request);
  const {
    prefix,
    name,
    question,
    industries,
    region,
    clues,
    against,
    kind,
    maxPerIndustry,
    passagesPerCompany,
  } = brief;
  const fold = (value: string) =>
    value.toLowerCase().replace(/\s+/g, " ").trim();
  if (fold(brief.supportingQuery) === fold(brief.contraryQuery))
    throw Error("Use a distinct search for counterevidence");
  // Compare the terms as the actual extractor will see them. For example,
  // “not manual orders” and “manual orders” select the same sentences.
  const signature = (term: string) => keywords(term).sort().join(" ");
  const opposite = new Set(against.map(signature));
  if (clues.some((term) => opposite.has(signature(term))))
    throw Error("A clue cannot also be counterevidence");
  const sources = template(
    "find-from-signals",
    prefix,
    "sources",
    name + " · search both sides",
  );
  operation(sources, "sources").config = {
    clues,
    against,
    sources: [
      {
        id: "search1",
        kind: "search",
        queries: [brief.supportingQuery, brief.contraryQuery],
        results: 5,
        read: 6,
        exclude: ["linkedin.com", "facebook.com", "x.com", "instagram.com"],
        account: false,
      },
    ],
  };
  operation(sources, "confirm").config.maxSites = 25;
  const discovery = template(
    "find-companies",
    prefix,
    "companies",
    name + " · resolve and freeze",
  );
  operation(discovery, "register").config = { maxPerIndustry };
  const search = discovery.nodes.find((n) => n.id === "signals");
  if (search?.kind !== "subgraph") throw Error("Missing search graph");
  search.body = { graph: sources.id, revision: 1 };
  const research = template(
    "research-company",
    prefix,
    "read",
    name + " · check one company",
  );
  const reader = operation(research, "read");
  reader.revision = 2;
  const deep = passagesPerCompany > 1;
  reader.title = deep
    ? "Read up to " + passagesPerCompany + " passages"
    : "Read one " + kind.replaceAll("_", " ");
  reader.config = {
    ...reader.config,
    kind,
    passages: deep ? "balanced" : "matching",
    maxReads: passagesPerCompany,
  };
  const verifier = operation(research, "verify");
  verifier.revision = 2;
  verifier.config = { maxChecks: passagesPerCompany };
  const root = template(
    "market-plan",
    prefix,
    "review",
    name + " · review the evidence",
  );
  operation(root, "review").brief = [
    question,
    "Look for: " +
      clues.join(", ") +
      ". Check alternatives: " +
      against.join(", ") +
      ".",
    "Check legal entity, site, date and original passage. Record an unanswered question where the source is silent. A process description alone cannot establish inefficiency.",
  ].join("\n");
  operation(root, "market").config = {
    name,
    question,
    industries,
    region,
    jurisdiction: "GB",
    status: "active",
  };
  // The default qualification rule is market-specific. A new market ends at
  // human review with a count of corroborated claims, not a purchase score.
  root.nodes = root.nodes.filter(
    (n) => n.id !== "test-rule" && n.id !== "qualify",
  );
  const find = root.nodes.find((n) => n.id === "find");
  const each = root.nodes.find((n) => n.id === "research");
  if (find?.kind !== "subgraph" || each?.kind !== "foreach")
    throw Error("Missing market plan steps");
  find.body = { graph: discovery.id, revision: 1 };
  each.body = { graph: research.id, revision: 1 };
  each.concurrency = 1;
  each.maxItems = 2000;
  root.nodes.push({
    id: "coverage",
    kind: "operation",
    operation: "measure-signal",
    revision: 1,
    title: "Measure supported evidence",
    brief:
      "Among measured companies only. Inspect held accounts and gaps before interpreting the share.",
    config: {
      name: "Supported " + kind.replaceAll("_", " "),
      when: {
        count: {
          field: "claims",
          atLeast: 1,
          where: {
            all: [
              { field: "kind", op: "equals", value: kind },
              { field: "check.verdict", op: "equals", value: "supported" },
            ],
          },
        },
      },
      minKnown: 20,
    },
  });
  delete root.outputs.comparison;
  root.outputs.coverage = { type: "measurement", required: false };
  root.outputs.insufficient = { type: "measurement", required: false };
  const retained = new Set(["input", "output", ...root.nodes.map((n) => n.id)]);
  root.edges = root.edges.filter(
    (e) => retained.has(e.from.node) && retained.has(e.to.node),
  );
  for (const port of ["cohort", "unknown"])
    for (const node of ["review", "coverage"])
      root.edges.push({
        id: port + "-" + node,
        from: { node: "gather", port },
        to: { node, port: "cohort" },
      });
  for (const port of ["measured", "unknown"])
    root.edges.push({
      id: "report-" + port,
      from: { node: "coverage", port },
      to: {
        node: "output",
        port: port === "measured" ? "coverage" : "insufficient",
      },
    });
  const extras = brief.enrichment
    ? [addStudy(root, prefix, name, brief.enrichment, catalog, false)]
    : [];
  const definitions = [sources, discovery, research, ...extras, root].map((g) =>
    graphDefinition.parse(g),
  );
  return {
    ...validatePlan(definitions, catalog, existing),
    assumptions: [
      ...(brief.enrichment
        ? [
            "A researcher and an independent critic may spend up to " +
              brief.enrichment.rounds * 20 +
              " cents across " +
              brief.enrichment.rounds +
              " rounds to propose tests. No proposed test is executed.",
          ]
        : []),
      "Active GB companies. The register search is capped at " +
        maxPerIndustry +
        " per industry. Observed coverage is not total market size.",
      "Search for “" + brief.supportingQuery + "” and up to five results.",
      "Cross-check “" + brief.contraryQuery + "” and up to five results.",
      "Read up to six pages from search results. Identity checks may request six more paths per site for up to 25 listings.",
      deep
        ? "Read up to " +
          passagesPerCompany +
          " matching passages per company. Prefer a different side second. Only the first excerpt per phrase on each page is available. Independently check each proposal. Model limit $" +
          (passagesPerCompany * 0.1).toFixed(2) +
          " per company. The run budget can stop work earlier."
        : "Read the first matching passage per company from either side and independently check one claim. Further matches go unread. No match stays unknown.",
      "A supported claim can describe an alternative. Check site, date, staffing and relevance at review. This pilot cannot reach the 20 known companies needed for a rate.",
    ],
    evaluation: {
      kind,
      unit: "one company in this frozen cohort",
      question,
      counterevidence: against,
      checks: [
        "Check an exact match and an ambiguous identity.",
        "Review a supported passage, a contradiction and a missing source.",
        "Compare field labels on unseen companies separately from coverage.",
      ],
      outcome:
        "Record a confirmed operating problem separately from any public clue.",
    },
  };
}

function validatePlan(
  definitions: GraphDefinition[],
  catalog: OperationCatalog,
  existing: readonly string[],
) {
  const library = definitions.map((definition) => ({
    definition,
    revision: 1,
  }));
  for (const definition of definitions) {
    if (existing.includes(definition.id))
      throw Error("Graph ID already in use: " + definition.id);
    const problems = checkGraph(definition, library, catalog);
    if (problems.length)
      throw Error(definition.name + ": " + problems.join("\n"));
  }
  return {
    definitions,
    root: definitions.at(-1)!.id,
    requiredGrants: requiredGrants(library, catalog),
  };
}

const wire = (from: string, output: string, to: string, input: string) => ({
  id: [from, output, to, input].join("-").toLowerCase(),
  from: { node: from, port: output },
  to: { node: to, port: input },
});

function addStudy(
  root: GraphDefinition,
  prefix: string,
  market: string,
  study: z.infer<typeof studyGoal>,
  catalog: OperationCatalog,
  standalone: boolean,
) {
  const body = prefix + "-experiments";
  const type = "enrichment-study";
  const card = (id: string, operation: string) => {
    const spec =
      catalog.get(operationKey(operation, 2)) ??
      catalog.get(operationKey(operation, 1));
    if (!spec) throw Error("Missing operation: " + operation);
    return {
      id,
      kind: "operation",
      operation,
      revision: spec.revision,
      title: spec.title,
      brief: spec.description,
      config: structuredClone(spec.defaultConfig),
    };
  };
  const measure = card("gaps", "measure-research-gaps");
  root.nodes.push(
    { ...measure, kind: "operation", config: { ...study, market, standalone } },
    {
      id: "improve",
      kind: "loop",
      title: "Design better enrichment tests",
      brief: study.goal,
      maxIterations: study.rounds,
      body: { graph: body, revision: 1 },
    },
  );
  if (!standalone)
    for (const port of ["cohort", "unknown"])
      root.edges.push(wire("gather", port, "gaps", "cohort"));
  root.outputs.experiments = { type, required: standalone };
  root.edges.push(
    wire("gaps", "study", "improve", "state"),
    wire("improve", "complete", "output", "experiments"),
    wire("improve", "exhausted", "output", "experiments"),
  );
  return graphDefinition.parse({
    schemaVersion: 1,
    id: body,
    name: market + " · test and challenge",
    inputs: { state: { type, required: true } },
    outputs: {
      continue: { type, required: false },
      complete: { type, required: false },
    },
    nodes: [
      card("designer", "design-enrichment-test"),
      card("critic", "challenge-enrichment-test"),
    ],
    edges: [
      wire("input", "state", "designer", "study"),
      wire("designer", "proposal", "critic", "proposal"),
      wire("designer", "complete", "output", "complete"),
      wire("critic", "next", "output", "continue"),
      wire("critic", "complete", "output", "complete"),
    ],
  });
}

export const enrichmentBrief = studyGoal.extend({
  prefix: id.max(48),
  market: market.shape.name,
});
export function planEnrichment(
  request: z.infer<typeof enrichmentBrief>,
  catalog: OperationCatalog,
  existing: readonly string[],
) {
  const { prefix, market, ...study } = enrichmentBrief.parse(request);
  const root = graphDefinition.parse({
    schemaVersion: 1,
    id: prefix + "-study",
    name: market + " · design research",
    inputs: {},
    outputs: {},
    nodes: [],
    edges: [],
  });
  const body = addStudy(root, prefix, market, study, catalog, true);
  return validatePlan([body, graphDefinition.parse(root)], catalog, existing);
}
