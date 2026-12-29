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
  const outputs = generic ? c.outputs : c.choices;
  const routes = Array.isArray(outputs)
    ? outputs.flatMap((output) => {
        if (!output || typeof output !== "object" || Array.isArray(output))
          return [];
        if (
          generic &&
          typeof output.name === "string" &&
          typeof output.type === "string"
        )
          return [output.name + " (" + output.type + ")"];
        return typeof output.route === "string" ? [output.route] : [];
      })
    : [];
  return {
    graph,
    step: node.id,
    title: node.title,
    goal: typeof c.goal === "string" ? c.goal : node.brief,
    site: typeof c.site === "string" ? c.site : "",
    sites: strings(c.sites),
    pages: strings(c.allowedPages),
    tools: strings(c.tools),
    skills: strings(c.skills),
    routes: [...routes, generic ? "unanswered" : "unknown"],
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
) {
  const seen = new Set<string>();
  const operations = new Set<string>();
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
      if (
        (n.operation === "define-sources" || n.operation === "plan-sources") &&
        strings(n.config.against).some((s) => s.trim())
      )
        contrary = true;
      if (
        n.operation === "company-specialist" ||
        (n.operation === "agent" && n.revision >= 3)
      )
        roles.push(assignment(ref, n, catalog));
    }
  }
  visit(root, root.id);
  const market = [
    "define-market",
    "discover-companies",
    "companies-from-sources",
    "freeze-cohort",
  ].some((id) => operations.has(id));
  if (!market && !roles.length && !sectors.length) return;
  const omissions: string[] = [];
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
    sectors,
    roles,
    omissions,
  };
}
export type MarketReview = NonNullable<ReturnType<typeof reviewMarketDraft>>;
