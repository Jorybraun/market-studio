import { z } from "zod";
import {
  operationKey,
  type Json,
  type Operation,
  type OperationCatalog,
} from "../workflow/contract";
import { cohortOperations } from "./cohorts";
import { toJson, type CatalogOperation, type OperationPolicy } from "./define";
import type { OperationDependencies } from "./dependencies";
import { marketOperations } from "./markets";
import { portTypes } from "./values";

export type { OperationDependencies } from "./dependencies";
export type { OperationPolicy } from "./define";
export { portTypes } from "./values";

export function createOperationCatalog(
  dependencies: OperationDependencies = {},
): OperationCatalog {
  const operations: CatalogOperation[] = [
    ...marketOperations(dependencies),
    ...cohortOperations,
  ];
  const catalog = new Map<string, Operation>();
  for (const operation of operations) {
    const key = operationKey(operation.id, operation.revision);
    if (catalog.has(key)) throw Error("Duplicate operation: " + key);
    catalog.set(key, operation);
  }
  return catalog;
}

const schema = (type: z.ZodType) =>
  toJson(z.toJSONSchema(type, { io: "input" }));

// Serializable for the canvas and Eve. Ports depend on config, so ask the
// operation for an edited card's ports.
export function describeOperations(catalog: OperationCatalog) {
  return [...catalog.values()].map((operation) => ({
    id: operation.id,
    revision: operation.revision,
    title: operation.title,
    description: operation.description,
    configSchema: schema(operation.config),
    defaultConfig: operation.defaultConfig,
    ports: operation.ports(operation.defaultConfig),
    effect: operation.effect,
    grants: [...operation.grants],
    policy: (operation as CatalogOperation).policy as OperationPolicy,
  }));
}

export const describePortTypes = (): Record<string, Json> =>
  Object.fromEntries(
    Object.entries(portTypes).map(([name, type]) => [name, schema(type)]),
  );
