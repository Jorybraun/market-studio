import {
  graphDefinition,
  type GraphDefinition,
  type GraphLayout,
  type Json,
} from "../../../lib/workflow/contract";
import { place, type SavedGraph } from "../../components/graph-studio/model";
import { operations } from "./operations";

const p = (type: string, required = true) => ({ type, required });
export const step = (
  id: string,
  title: string,
  operation: string,
  config: Record<string, Json> = {},
) => {
  const found = operations.get(operation + "@1");
  if (!found) throw new Error("Unknown operation " + operation);
  return {
    id,
    title,
    brief: "",
    kind: "operation" as const,
    operation,
    revision: 1,
    config: { ...found.defaultConfig, ...config },
  };
};
export const sub = (
  id: string,
  title: string,
  graph: string,
  revision = 1,
) => ({
  id,
  title,
  brief: "",
  kind: "subgraph" as const,
  body: { graph, revision },
});
// "node.port>node.port"
export const wires = (...all: string[]) =>
  all.map((line, i) => {
    const [from, to] = line.split(">").map((x) => {
      const [node, port] = x.split(".");
      return { node, port };
    });
    return { id: "wire-" + (i + 1), from, to };
  });

function graph(
  id: string,
  name: string,
  inputs: GraphDefinition["inputs"],
  outputs: GraphDefinition["outputs"],
  nodes: GraphDefinition["nodes"],
  edges: GraphDefinition["edges"],
  layout: GraphLayout = {},
): SavedGraph {
  const definition = graphDefinition.parse({
    schemaVersion: 1,
    id,
    name,
    inputs,
    outputs,
    nodes,
    edges,
  });
  return {
    definition,
    revision: 1,
    layout: place(definition, layout),
    layoutRevision: 1,
  };
}
const at = (x: number, y: number) => ({ x: 40 + x * 285, y: 80 + y * 250 });

export const seeds = (): SavedGraph[] => [
  graph(
    "market-plan",
    "Industrial services plan",
    { request: p("campaign-request") },
    { packet: p("packet") },
    [
      step("market", "Define market", "define-market"),
      sub("discover", "Discover companies", "discover-companies"),
      step("fit", "Keep companies that fit", "filter-companies"),
      sub("evidence", "Research every company", "build-evidence"),
      sub("cohort", "Choose a cohort", "choose-cohort"),
      step("review", "Review cohort", "ask-person", {
        question: "Research these companies further?",
        choices: ["approve", "decline"],
      }),
      sub("packet", "Prepare research packet", "prepare-packet"),
    ],
    wires(
      "input.request>market.request",
      "market.market>discover.market",
      "discover.companies>fit.companies",
      "fit.matched>evidence.companies",
      "evidence.companies>cohort.companies",
      "cohort.cohort>review.value",
      "review.approve>packet.cohort",
      "packet.packet>output.packet",
    ),
    {
      input: at(0, 0),
      market: at(1, 0),
      discover: at(2, 0),
      fit: at(3, 0),
      evidence: at(0, 1),
      cohort: at(1, 1),
      review: at(2, 1),
      packet: at(3, 1),
      output: at(4, 1),
    },
  ),
  graph(
    "source-check",
    "Weekly source check",
    { request: p("campaign-request") },
    { companies: p("company-list") },
    [
      step("market", "Define market", "define-market"),
      step("news", "Read trade news", "read-trade-news"),
      step("list", "Import event list", "import-list"),
      step("customers", "Remove customers", "remove-customers"),
      step("merge", "Merge results", "merge-companies"),
    ],
    wires(
      "input.request>market.request",
      "market.market>news.market",
      "market.market>list.market",
      "list.companies>customers.companies",
      "news.companies>merge.first",
      "customers.companies>merge.second",
      "merge.companies>output.companies",
    ),
  ),
  graph(
    "discover-companies",
    "Discover companies",
    { market: p("market") },
    { companies: p("company-list") },
    [
      step("registry", "Search registry", "search-registry"),
      step("signal", "Find new sites", "find-by-signal"),
      step("merge", "Merge results", "merge-companies"),
      sub("identity", "Resolve identity", "resolve-identity"),
    ],
    wires(
      "input.market>registry.market",
      "input.market>signal.market",
      "registry.companies>merge.first",
      "signal.companies>merge.second",
      "merge.companies>identity.companies",
      "identity.companies>output.companies",
    ),
  ),
  graph(
    "resolve-identity",
    "Resolve identity",
    { companies: p("company-list") },
    { companies: p("company-list") },
    [step("match", "Match registered identity", "match-identity")],
    wires(
      "input.companies>match.companies",
      "match.companies>output.companies",
    ),
  ),
  graph(
    "build-evidence",
    "Research every company",
    { companies: p("company-list") },
    { companies: p("enriched-list") },
    [
      step("split", "Split into companies", "split-companies"),
      {
        id: "each",
        title: "For each company",
        brief: "",
        kind: "foreach",
        body: { graph: "research-company", revision: 1 },
        maxItems: 250,
        concurrency: 3,
        onItemFailure: "collect",
      },
      step("collect", "Collect results", "collect-companies"),
    ],
    wires(
      "input.companies>split.companies",
      "split.items>each.items",
      "each.results>collect.results",
      "collect.companies>output.companies",
    ),
  ),
  graph(
    "research-company",
    "Research one company",
    { item: p("company") },
    { result: p("company") },
    [
      step("enrich", "Enrich company", "enrich-company"),
      {
        id: "deepen",
        title: "Read until covered",
        brief: "",
        kind: "loop",
        body: { graph: "deepen-evidence", revision: 1 },
        maxIterations: 3,
      },
    ],
    wires(
      "input.item>enrich.company",
      "enrich.company>deepen.state",
      "deepen.complete>output.result",
      "deepen.exhausted>output.result",
    ),
  ),
  graph(
    "deepen-evidence",
    "Deepen evidence",
    { state: p("company") },
    { complete: p("company", false), continue: p("company", false) },
    [
      step("read", "Jev reads evidence", "jev-read-evidence"),
      step("coverage", "Enough evidence?", "choose-route", {
        routes: [
          { name: "enough", field: "facts", test: "at least", value: "3" },
        ],
        otherwise: "missing",
      }),
    ],
    wires(
      "input.state>read.company",
      "read.company>coverage.value",
      "coverage.enough>output.complete",
      "coverage.missing>output.continue",
    ),
  ),
  graph(
    "choose-cohort",
    "Choose a cohort",
    { companies: p("enriched-list") },
    { cohort: p("cohort") },
    [
      step("score", "Score companies", "score-companies"),
      step("freeze", "Freeze cohort", "freeze-cohort"),
    ],
    wires(
      "input.companies>score.companies",
      "score.ranked>freeze.ranked",
      "freeze.cohort>output.cohort",
    ),
  ),
  graph(
    "prepare-packet",
    "Prepare research packet",
    { cohort: p("cohort") },
    { packet: p("packet") },
    [
      step("write", "Write hypothesis", "write-hypothesis"),
      step("verify", "Verify claims", "verify-claims"),
    ],
    wires(
      "input.cohort>write.cohort",
      "write.packet>verify.packet",
      "verify.packet>output.packet",
    ),
  ),
];
