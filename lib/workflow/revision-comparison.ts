import { isDeepStrictEqual } from "node:util";
import {
  listeners,
  type GraphDefinition,
  type OperationCatalog,
} from "./contract";
import { graphKey, type Library } from "./graph";
import { requiredGrants } from "./manifest";

function difference(a: string[], b: string[]) {
  const before = new Set(a),
    after = new Set(b);
  return {
    added: b.filter((id) => !before.has(id)).sort(),
    removed: a.filter((id) => !after.has(id)).sort(),
  };
}

function records<T>(a: Record<string, T>, b: Record<string, T>) {
  return {
    ...difference(Object.keys(a), Object.keys(b)),
    changed: Object.keys(b)
      .filter((id) => Object.hasOwn(a, id) && !isDeepStrictEqual(a[id], b[id]))
      .sort(),
  };
}

const byId = <T extends { id: string }>(items: T[]) =>
  Object.fromEntries(items.map((item) => [item.id, item]));
const pins = (children: Library) =>
  children.map(({ definition, revision }) =>
    graphKey({ graph: definition.id, revision }),
  );

// Summarize structure without repeating prompts, values, URLs, function code
// or operator-selected run IDs. Full settings are an explicit node inspection.
export function compareDefinitions(
  before: GraphDefinition | undefined,
  next: GraphDefinition,
  beforeBodies: Library,
  nextBodies: Library,
  catalog: OperationCatalog,
) {
  const prior = byId(before?.nodes ?? []);
  const after = byId(next.nodes);
  const nodes = records(prior, after);
  const grants = (root: GraphDefinition | undefined, children: Library) =>
    root
      ? requiredGrants(
          [{ definition: root, revision: 0 }, ...children],
          catalog,
        )
      : [];
  const triggersBefore = before ? listeners(before, catalog) : [];
  const triggersAfter = listeners(next, catalog);
  return {
    nameChanged: before?.name !== next.name,
    dashboardChanged: !isDeepStrictEqual(before?.dashboard, next.dashboard),
    inputs: records(before?.inputs ?? {}, next.inputs),
    outputs: records(before?.outputs ?? {}, next.outputs),
    nodes,
    settings: nodes.changed.map((id) => {
      const old = prior[id],
        card = after[id];
      const config = records(
        old.kind === "operation" ? old.config : {},
        card.kind === "operation" ? card.config : {},
      );
      return {
        id,
        fields: [...config.added, ...config.removed, ...config.changed].sort(),
        before:
          old.kind === "operation"
            ? { operation: old.operation, revision: old.revision }
            : old.body,
        after:
          card.kind === "operation"
            ? { operation: card.operation, revision: card.revision }
            : card.body,
      };
    }),
    edges: records(byId(before?.edges ?? []), byId(next.edges)),
    dependencies: difference(pins(beforeBodies), pins(nextBodies)),
    grants: difference(grants(before, beforeBodies), grants(next, nextBodies)),
    events: {
      before: triggersBefore,
      after: triggersAfter,
      changed: !isDeepStrictEqual(triggersBefore, triggersAfter),
    },
  };
}
