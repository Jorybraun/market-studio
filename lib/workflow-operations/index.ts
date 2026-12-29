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
import { nativeStudyOperations } from "./eve-study";
import { specialistOperation } from "./specialist";
import { configurableAgents } from "./agent";
import { agentOperations } from "./agents";
import { enrichmentOperations } from "./enrichment";
import { customOperations } from "./custom";
import { eventOperations } from "./event";
import { functionOperations } from "./function";
import { confirmOperations } from "./confirm";
import { outboundOperations } from "./outbound";
import { reviewStudy } from "./review-study";
import { packetOperations } from "./packet";
import { routingOperations } from "./routing";
import { sourceOperations } from "./sources";
import { toolOperations } from "./tools";
import { statisticsOperations } from "./statistics";
import { portTypes } from "./values";

export type { OperationDependencies } from "./dependencies";
export type { OperationPolicy } from "./define";
export type { AgentModel } from "./agent";
export { portTypes } from "./values";
export {
  decisionInstructions,
  decisionVersionHash,
  type DecisionModel,
  type DecisionVersion,
} from "./agents";

export function createOperationCatalog(
  dependencies: OperationDependencies = {},
): OperationCatalog {
  const operations: CatalogOperation[] = [
    ...marketOperations(dependencies),
    ...sourceOperations(dependencies),
    ...cohortOperations,
    ...enrichmentOperations(dependencies),
    ...agentOperations(dependencies),
    ...nativeStudyOperations(dependencies),
    ...routingOperations,
    ...statisticsOperations,
    ...eventOperations(dependencies.findData),
    specialistOperation(dependencies),
    specialistOperation(dependencies, 2),
    ...configurableAgents(dependencies),
    ...functionOperations(dependencies.findData),
    ...toolOperations(dependencies),
    ...customOperations,
    ...packetOperations,
    reviewStudy,
    ...confirmOperations(dependencies),
    ...outboundOperations,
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
