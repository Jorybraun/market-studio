import { z } from "zod";
import type { OperationDependencies } from "../../workflow-operations";
import type { GraphBuilderModel } from "../graph-builder";
import { provider } from "../source-planner/workflow";
import { createGraphBuilderModel } from "./eve";
import { createAgentModels } from "./agents";
import { createResearchModels } from "./research";
import { createJev, jevVersionHash } from "./jev";
import { createPlannerModel, type CallLog, type Endpoint } from "./language";

export { jevModel, jevVersion, jevVersionHash } from "./jev";
export type { CallLog } from "./language";

export type WorkflowModels = Pick<
  OperationDependencies,
  "agentModels" | "decisionModels" | "plannerModel" | "researchModels"
> & {
  graphBuilderModel?: GraphBuilderModel;
  // Why a model is absent, for the operator. Never contains a key.
  missing: string[];
};

const rate = z.coerce.number().positive().max(10_000);

// Build the models that the server environment configures. Jev always uses AI
// Gateway. The planner and Eve use the existing agent settings.
export function workflowModels(
  options: {
    fetch?: typeof fetch;
    logBuilderCall?: CallLog;
  } = {},
): WorkflowModels {
  const { env } = process;
  const models: WorkflowModels = { missing: [] };
  if (env.AI_GATEWAY_API_KEY || env.VERCEL === "1" || env.VERCEL_OIDC_TOKEN) {
    const connection = {
      apiKey: env.AI_GATEWAY_API_KEY ?? "",
      fetch: options.fetch,
    };
    models.decisionModels = new Map([[jevVersionHash, createJev(connection)]]);
    models.researchModels = createResearchModels(connection);
    models.agentModels = createAgentModels(connection);
  } else
    models.missing.push(
      "Jev, agents, fact reader and fact checker: set AI_GATEWAY_API_KEY",
    );

  let endpoint: Endpoint | undefined;
  try {
    endpoint = provider();
  } catch {
    models.missing.push("Source planner and Eve: invalid agent settings");
    return models;
  }
  if (!endpoint) {
    models.missing.push("Source planner and Eve: configure an agent provider");
    return models;
  }
  const price = z.object({ input: rate, output: rate }).safeParse({
    input: env.STUDIO_AGENT_INPUT_USD_PER_MILLION,
    output: env.STUDIO_AGENT_OUTPUT_USD_PER_MILLION,
  });
  if (!price.success) {
    models.missing.push(
      "Source planner and Eve: set STUDIO_AGENT_INPUT_USD_PER_MILLION and STUDIO_AGENT_OUTPUT_USD_PER_MILLION",
    );
    return models;
  }
  const connection = { endpoint, price: price.data, fetch: options.fetch };
  models.graphBuilderModel = createGraphBuilderModel(
    connection,
    options.logBuilderCall,
  );
  if (endpoint.kind === "vercel-ai-gateway") {
    models.plannerModel = createPlannerModel(connection);
    models.agentModels = createAgentModels({
      apiKey: endpoint.apiKey,
      fetch: options.fetch,
      configured: { model: endpoint.model, price: price.data },
    });
  } else
    models.missing.push(
      "Source planner: this provider does not report the cost it requires",
    );
  return models;
}
