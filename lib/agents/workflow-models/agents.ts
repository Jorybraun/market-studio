import { createGateway } from "ai";
import type { AgentModel } from "../../workflow-operations";
import { researchModelRefs } from "../../workflow-operations/models";
import { send, type Connection } from "./language";
import { worstCost, type Price } from "./limits";
import { prices } from "./research";

const limits = {
  revision: 1,
  maxInputBytes: 200_000,
  maxOutputTokens: 4000,
  timeoutMs: 90_000,
};

// Every AI Gateway model with a known price. A cost limit needs one.
export function createAgentModels(options: {
  apiKey?: string;
  fetch?: typeof fetch;
  configured?: { model: string; price: Price };
}): Map<string, AgentModel> {
  const priced = new Map<string, Price>([
    [researchModelRefs.reader, prices.reader],
    [researchModelRefs.verifier, prices.verifier],
  ]);
  if (options.configured)
    priced.set(options.configured.model, options.configured.price);
  return new Map(
    Array.from(priced, ([model, price]) => {
      const connection: Connection = {
        endpoint: {
          kind: "vercel-ai-gateway",
          apiKey: options.apiKey ?? "",
          model,
          reasoning: "low",
        },
        price,
        fetch: options.fetch,
      };
      const agent: AgentModel = {
        version: { model, price, ...limits },
        languageModel: () =>
          createGateway({
            ...(options.apiKey ? { apiKey: options.apiKey } : {}),
            fetch: options.fetch,
          })(model),
        worstCost: (call) => worstCost({ ...call, ...limits, price }),
        async complete({ signal, ...call }) {
          return send(connection, {
            ...call,
            ...limits,
            strict: false,
            // An unreadable reply is corrected in the next step, at a known cost.
            raw: true,
            signal,
            maxInputBytes: limits.maxInputBytes + 20_000,
            maxCostMicros: worstCost({ ...call, ...limits, price }),
          });
        },
      };
      return [model, agent];
    }),
  );
}
