import { z } from "zod";
import { grantsOf, operationKey, type OperationCatalog } from "./contract";
import { graphKey, nodePorts, type Library } from "./graph";
import { digest } from "./json";

/** Everything a run depends on, so a restart can prove nothing changed. */
export type Manifest = {
  graphs: Record<string, string>;
  operations: Record<string, string>;
  // Connector, model and agent versions declared by the deployment.
  dependencies: Record<string, string>;
};

export function buildManifest(
  library: Library,
  catalog: OperationCatalog,
  dependencies: Record<string, string>,
): Manifest {
  const graphs: Record<string, string> = {};
  const operations: Record<string, string> = {};
  for (const { revision, definition } of library) {
    const key = graphKey({ graph: definition.id, revision });
    graphs[key] = digest(definition);
    for (const node of definition.nodes) {
      if (node.kind !== "operation") continue;
      const name = operationKey(node.operation, node.revision);
      const operation = catalog.get(name);
      if (!operation) throw Error("Pinned operation is unavailable: " + name);
      operations[key + "/" + node.id] = digest({
        operation: name,
        effect: operation.effect,
        grants: grantsOf(operation, node.config),
        config: z.toJSONSchema(operation.config, { unrepresentable: "any" }),
        ports: nodePorts(node, library, catalog),
        ...(operation.pin && { pin: operation.pin(node.config) }),
      });
    }
  }
  return { graphs, operations, dependencies: { ...dependencies } };
}

/** The grants a graph may ask for, including those of its nested graphs. */
export function requiredGrants(library: Library, catalog: OperationCatalog) {
  const grants = new Set<string>();
  for (const { definition } of library)
    for (const node of definition.nodes)
      if (node.kind === "operation") {
        const operation = catalog.get(
          operationKey(node.operation, node.revision),
        );
        if (operation)
          for (const grant of grantsOf(operation, node.config))
            grants.add(grant);
      }
  return [...grants].sort();
}
