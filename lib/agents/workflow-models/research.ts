import {
  agentVersion,
  factValues,
  type FactKind,
  type ResearchModel,
} from "../../research";
import { researchModelKey } from "../../workflow-operations/dependencies";
import { researchModelRefs } from "../../workflow-operations/models";
import { send } from "./language";

// List prices in USD per million tokens, from the AI Gateway model list.
export const prices = {
  reader: { input: 0.75, output: 3.75 },
  verifier: { input: 1, output: 5 },
};

export function createResearchModels(options: {
  apiKey?: string;
  fetch?: typeof fetch;
}): Map<string, ResearchModel> {
  const models = new Map<string, ResearchModel>();
  for (const role of ["reader", "verifier"] as const)
    for (const kind of Object.keys(factValues) as FactKind[]) {
      const model = researchModelRefs[role];
      const version = agentVersion(role, model, kind);
      const { limits } = version;
      models.set(researchModelKey(model, kind), {
        version,
        async complete({ system, input, schema, signal }) {
          const { text, costMicros, receipt } = await send(
            {
              endpoint: {
                kind: "vercel-ai-gateway",
                apiKey: options.apiKey ?? "",
                model,
                reasoning: "low",
              },
              price: prices[role],
              fetch: options.fetch,
            },
            {
              system,
              input,
              schema,
              strict: false,
              // An unreadable answer becomes an unknown fact, at a known cost.
              raw: true,
              signal,
              maxInputBytes: limits.maxInputBytes,
              maxOutputTokens: limits.maxOutputTokens,
              maxCostMicros: limits.maxUsd * 1e6,
              timeoutMs: limits.timeoutMs,
            },
          );
          const [, fenced] =
            /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/.exec(text) ?? [];
          return { text: fenced ?? text, costMicros, receipt };
        },
      });
    }
  return models;
}
