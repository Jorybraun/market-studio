import { plan } from "../../ingest/plan";
import { industries } from "../../contracts";
import { industrySelections } from "./market-catalogue";
import { draftGraphs } from "./validation";
import {
  operationKey,
  type OperationCatalog,
  type GraphDefinition,
  type GraphNode,
  type Json,
} from "../../workflow/contract";
import { findGraph, graphKey, type Library } from "../../workflow/graph";

const strings = (value: Json | undefined) =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
type OperationNode = Extract<GraphNode, { kind: "operation" }>;
function assignment(
  graph: string,
  definition: GraphDefinition,
  node: OperationNode,
  catalog: OperationCatalog,
) {
  // Use the runtime schema for defaults omitted from the draft. Output data
  // types can themselves be drafts, so read their names from the parsed card.
  const operation = catalog.get(operationKey(node.operation, node.revision));
  const c = (operation?.config.parse(node.config) ?? node.config) as Record<
    string,
    Json
  >;
  const generic = node.operation === "agent";
  const fields = (value: Json | undefined) =>
    Array.isArray(value)
      ? value.filter(
          (v): v is Record<string, Json> =>
            !!v && typeof v === "object" && !Array.isArray(v),
        )
      : [];
  const inputs = generic
    ? fields(c.inputs).map((input) => ({
        name: String(input.name),
        type: String(input.type),
        required: input.required !== false,
      }))
    : [{ name: "company", type: "company", required: true }];
  const fallback = generic ? "unanswered" : "unknown";
  // Follow the actual wires, including fan-out and exits. Never infer a
  // recipient from a route label or a specialist's description of its work.
  const outputs = fields(generic ? c.outputs : c.choices).map((output) => ({
    port: String(generic ? output.name : output.route),
    type: generic ? String(output.type) : "company",
    meaning: typeof output.meaning === "string" ? output.meaning : "",
  }));
  const handoffs = [
    ...outputs,
    { port: fallback, type: generic ? "unanswered" : "company", meaning: "" },
  ].map((out) => ({
    ...out,
    targets: definition.edges.flatMap(({ from, to }) => {
      if (from.node !== node.id || from.port !== out.port) return [];
      const target = definition.nodes.find((n) => n.id === to.node);
      return [
        {
          node: to.node,
          port: to.port,
          title: target?.title ?? "Graph output",
        },
      ];
    }),
  }));
  return {
    graph,
    step: node.id,
    title: node.title,
    goal: typeof c.goal === "string" ? c.goal : node.brief,
    site: typeof c.site === "string" ? c.site : "",
    sites: strings(c.sites),
    pages: strings(c.allowedPages),
    tools: strings(c.tools),
    lookups: fields(c.lookups).map(({ name, description, input }) => ({
      name: String(name),
      description: String(description),
      input: String(input),
    })),
    skills: strings(c.skills),
    inputs,
    assumptions: strings(c.assumptions),
    handoffs,
    routes: [
      ...outputs.map((output) =>
        generic ? output.port + " (" + output.type + ")" : output.port,
      ),
      fallback,
    ],
    stopConditions: strings(c.stopConditions),
    maxSteps: typeof c.maxSteps === "number" ? c.maxSteps : null,
    spendingLimitCents:
      typeof c.spendingLimitCents === "number" ? c.spendingLimitCents : null,
  };
}

function registryScopes(root: GraphDefinition, library: Library) {
  const sectors = new Map<string, Set<string>>();
  for (const [ref, graph] of draftGraphs(root, library))
    for (const { code, step, source } of industrySelections(graph)) {
      const uses = sectors.get(code) ?? new Set<string>();
      uses.add(ref + " / " + step + " · " + source);
      sectors.set(code, uses);
    }
  return Array.from(sectors, ([code, uses]) => ({
    code,
    label: Object.hasOwn(industries, code) ? industries[code] : "Unknown code",
    uses: [...uses],
  }));
}

// A static inventory of what the graph contains, not an assessment of
// source quality. All pinned registry choices are visible, but only cards
// on a path to a result can fill gaps in the operator's plan.
export function reviewMarketDraft(
  root: GraphDefinition,
  library: Library,
  catalog: OperationCatalog,
  sources: ReturnType<
    typeof import("./source-review").sourceReview
  >["sources"] = [],
) {
  const seen = new Set<string>();
  const operations = new Set<string>();
  const omissions: string[] = [];
  const sectors = registryScopes(root, library);
  const roles: ReturnType<typeof assignment>[] = [];
  let each = false,
    contrary = false;
  function visit(g: GraphDefinition, ref: string) {
    if (seen.has(ref)) return;
    seen.add(ref);
    const incoming = new Map<string, string[]>();
    for (const edge of g.edges) {
      const links = incoming.get(edge.to.node) ?? [];
      links.push(edge.from.node);
      incoming.set(edge.to.node, links);
    }
    const linked = new Set(["output"]);
    for (const id of linked)
      for (const from of incoming.get(id) ?? []) linked.add(from);
    for (const n of g.nodes) {
      if (!linked.has(n.id)) continue;
      if (n.kind !== "operation") {
        if (n.kind === "foreach") each = true;
        const saved = findGraph(library, n.body);
        if (saved) visit(saved, graphKey(n.body));
        continue;
      }
      operations.add(n.operation);
      if (n.operation === "documents-from-sources" && n.revision === 1) {
        // Only report known exclusions for the plans actually wired to
        // this reader. A supplied plan is unknown until the graph runs.
        const parents = (id: string) =>
          g.nodes.filter((node) => incoming.get(id)?.includes(node.id));
        for (const collector of parents(n.id)) {
          if (
            collector.kind !== "operation" ||
            collector.operation !== "collect-sources"
          )
            continue;
          for (const source of parents(collector.id)) {
            if (
              source.kind !== "operation" ||
              source.operation !== "define-sources"
            )
              continue;
            const set = plan.shape.sources.safeParse(source.config.sources);
            if (!set.success) continue;
            const omitted = set.data.filter((s) => s.kind !== "website").length;
            if (omitted)
              omissions.push(
                `${ref} / ${n.id} excludes ${omitted} of ${set.data.length} sources from ${source.id}. ` +
                  (omitted === set.data.length
                    ? "This plan has no website pages to share. Review the unavailable route."
                    : "Only approved public HTTPS pages can reach this reader."),
              );
          }
        }
      }
      if (
        (n.operation === "define-sources" || n.operation === "plan-sources") &&
        strings(n.config.against).some((s) => s.trim())
      )
        contrary = true;
      if (
        n.operation === "company-specialist" ||
        (n.operation === "agent" && n.revision >= 3)
      )
        roles.push(assignment(ref, g, n, catalog));
    }
  }
  visit(root, root.id);
  const market = [
    "define-market",
    "discover-companies",
    "companies-from-sources",
    "freeze-cohort",
  ].some((id) => operations.has(id));
  if (!market && !roles.length && !sectors.length && !sources.length) return;
  if (market) {
    if (
      Object.values(root.inputs).some(
        (input) => input.required && input.type !== "market",
      )
    )
      omissions.push(
        "Check required inputs. A new market should start without a supplied company list.",
      );
    if (
      !operations.has("discover-companies") &&
      !operations.has("companies-from-sources")
    )
      omissions.push("Find companies from the market.");
    if (
      !operations.has("resolve-identity") ||
      !operations.has("review-identity")
    )
      omissions.push(
        "Resolve company identities and hold ambiguous matches for review.",
      );
    if (!each)
      omissions.push("Show the investigation for each eligible company.");
    if (!contrary)
      omissions.push("Specify a competing explanation to search for.");
    if (!operations.has("read-facts") || !operations.has("verify-facts"))
      omissions.push(
        "Read source passages and check proposed facts independently.",
      );
    if (!roles.length)
      omissions.push(
        "Assign a specialist to choose the next check or abstain.",
      );
    if (!operations.has("review-packet"))
      omissions.push("Return the findings for human review.");
  }
  return {
    market,
    sources,
    sectors,
    roles,
    omissions,
  };
}
export type MarketReview = NonNullable<ReturnType<typeof reviewMarketDraft>>;
