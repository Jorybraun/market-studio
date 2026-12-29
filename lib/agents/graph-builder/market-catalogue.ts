import { matchesVersion } from "../../research/model";
import { factValues, type FactKind } from "../../research/facts";
import type { GraphDefinition, Json } from "../../workflow/contract";
import { researchModelKey } from "../../workflow-operations/dependencies";
import { z } from "zod";
import { industries } from "../../contracts";
import type { OperationDependencies } from "../../workflow-operations/dependencies";

// Look up the installed registry taxonomy, not an externally generated list
// of firms. Only the operator or agent chooses which matches fit the brief.
export const industryQuery = z.strictObject({
  terms: z.array(z.string().trim().min(2).max(80)).min(1).max(8),
  offset: z.int().nonnegative().default(0),
});
export const industryDescription =
  "Find candidate GB SIC codes by code prefix or label. Each search term is an alternative. Results are catalogue entries only. No company lookup, classification or grant.";
const simplify = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const catalogue = Object.entries(industries).sort(([a], [b]) =>
  a.localeCompare(b),
);
export function lookupIndustries({
  terms,
  offset,
}: z.infer<typeof industryQuery>) {
  const alternatives = terms.map(simplify).filter((term) => term.length >= 2);
  const matches = catalogue.filter(([code, label]) =>
    alternatives.some((term) =>
      /^\d+$/.test(term)
        ? code.startsWith(term)
        : term.split(" ").every((word) => simplify(label).includes(word)),
    ),
  );
  return {
    jurisdiction: "GB",
    total: matches.length,
    matches: matches
      .slice(offset, offset + 20)
      .map(([code, label]) => ({ code, label })),
    next: offset + 20 < matches.length ? offset + 20 : null,
  };
}

// Expose only names that are valid in card configuration, never model clients,
// endpoints, credentials, workflow inputs or company data.
export function planningModels({
  agentModels,
  researchModels,
}: OperationDependencies) {
  return {
    specialists: Array.from(agentModels ?? []).flatMap(([name, model]) =>
      model.languageModel ? [name] : [],
    ),
    facts: Array.from(researchModels ?? []).flatMap(([key, { version }]) => {
      const suffix = "#" + version.kind;
      if (
        !key.endsWith(suffix) ||
        key.length === suffix.length ||
        !Object.hasOwn(factValues, version.kind) ||
        !matchesVersion(version, version.role, version.kind)
      )
        return [];
      return [
        {
          name: key.slice(0, -suffix.length),
          role: version.role,
          kind: version.kind,
        },
      ];
    }),
  };
}

// Configuration names may be aliases. Resolve both bindings and compare
// the actual versioned model references before offering a new draft.
export function readerPairGaps(
  { researchModels }: OperationDependencies,
  config: Record<string, Json>,
) {
  const missing: string[] = [];
  const refs = new Set<string>();
  const kind = String(config.kind) as FactKind;
  for (const role of ["reader", "verifier"] as const) {
    const key = researchModelKey(String(config[role]), kind);
    const version = researchModels?.get(key)?.version;
    if (
      !version ||
      !Object.hasOwn(factValues, kind) ||
      !matchesVersion(version, role, kind)
    ) {
      missing.push("pinned " + role + " model");
    } else refs.add(version.modelRef);
  }
  if (!missing.length && refs.size !== 2)
    missing.push("independent reader and verifier models");
  return missing;
}

export function researchBindingProblems(
  dependencies: OperationDependencies,
  graph: GraphDefinition,
) {
  const issues: string[] = [];
  for (const node of graph.nodes)
    if (node.kind === "operation" && node.operation === "read-facts")
      for (const gap of readerPairGaps(dependencies, node.config))
        issues.push(
          node.id +
            " needs " +
            gap +
            ". Check list_capabilities for this fact type.",
        );
  return issues;
}

const records = (value: Json | undefined) =>
  Array.isArray(value)
    ? value.filter(
        (v): v is Record<string, Json> =>
          !!v && typeof v === "object" && !Array.isArray(v),
      )
    : [];

// Market cards aren't the only way to select a registry scope. Inventory the
// same literal choices for validation and for the operator's preview.
export function industrySelections(graph: GraphDefinition) {
  const choices: { step: string; source: string; code: string }[] = [];
  for (const n of graph.nodes) {
    if (n.kind !== "operation") continue;
    const add = (source: string, codes: Json | undefined) => {
      if (Array.isArray(codes))
        for (const code of codes)
          if (typeof code === "string")
            choices.push({ step: n.id, source, code });
    };
    const c = n.config;
    if (n.operation === "define-market") add("Market", c.industries);
    if (n.operation === "define-sources" || n.operation === "plan-sources") {
      const planned = n.operation === "plan-sources";
      const sources = planned
        ? records(records(c.catalog).map((entry) => entry.source))
        : records(c.sources);
      for (const source of sources)
        if (source.kind === "registry")
          add((planned ? "Catalogue " : "Registry ") + source.id, source.sic);
    }
    if (n.operation === "tool" && c.tool === "search-companies-house") {
      for (const { name, value } of records(c.settings))
        if (
          name === "industry" &&
          typeof value === "string" &&
          !/\{[a-zA-Z0-9.]+\}/.test(value)
        )
          add("Companies House", [value]);
    }
  }
  return choices;
}

export function classificationProblems(
  current: ReadonlyMap<string, GraphDefinition>,
  proposed: ReadonlyMap<string, GraphDefinition>,
  assumptions: readonly string[],
  seen: ReadonlySet<string>,
) {
  const issues: string[] = [];
  for (const [key, graph] of proposed) {
    const before = current.get(key);
    if (before === graph) continue;
    const inherited = new Set(
      before
        ? industrySelections(before).map((choice) => JSON.stringify(choice))
        : [],
    );
    for (const choice of industrySelections(graph)) {
      if (inherited.has(JSON.stringify(choice))) continue;
      const { step, source, code } = choice;
      const where = key + " / " + step + " (" + source + ")";
      if (!seen.has(code))
        issues.push(
          where +
            " needs a lookup_industries match for SIC " +
            code.slice(0, 20) +
            ". Inspect the operator’s code or search the relevant label before proposing it.",
        );
      else if (
        !assumptions.some(
          (a) =>
            a.split(/[^0-9]+/).includes(code) &&
            /[a-z]{3}/i.test(a.replace(/sic/gi, "")),
        )
      )
        issues.push(
          "State the classification assumption for SIC " +
            code +
            " in assumptions. A catalogue match does not establish business fit.",
        );
    }
  }
  return issues;
}
