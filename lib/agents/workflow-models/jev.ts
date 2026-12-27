import {
  createGateway,
  experimental_decide,
  Experimental_DecisionRefusalError as DecisionRefusalError,
} from "ai";
import {
  decisionInstructions,
  decisionVersionHash,
  type DecisionModel,
  type DecisionVersion,
} from "../../workflow-operations";
import { digest } from "../source-planner/contracts";
import { gatewayReceipt, requireWithinLimits } from "./limits";

// Fixed release, listed at vercel.com/ai-gateway/models/typesafe-ai/jev-1.16.0.
// A new release can change probabilities, so recheck thresholds before moving.
export const jevModel = "typesafe-ai/jev-1.16.0";
// List price from 2027-01-01. Output is free.
const price = { input: 0.042, output: 0 };

export const jevVersion: DecisionVersion = {
  agent: "jev",
  model: jevModel,
  revision: 1,
  instructionsHash: digest(JSON.stringify(decisionInstructions)),
  tools: [],
  // The model accepts 32K tokens.
  maxInputBytes: 30_000,
  maxCostMicros: 2000,
  timeoutMs: 20_000,
};
export const jevVersionHash = decisionVersionHash(jevVersion);

export function createJev(options: {
  apiKey?: string;
  fetch?: typeof fetch;
}): DecisionModel {
  const gateway = createGateway({
    ...(options.apiKey ? { apiKey: options.apiKey } : {}),
    fetch: options.fetch,
  });
  return {
    version: jevVersion,
    async complete(request) {
      if (decisionVersionHash(request.version) !== jevVersionHash)
        throw Error("Not sent: the request is not for this Jev version");
      const state = JSON.stringify({ evidence: request.evidence });
      const questions = {
        decision: {
          type: "choice" as const,
          instructions: request.question + "\n" + request.instructions,
          criteria: request.options,
        },
      };
      requireWithinLimits({
        input: state + JSON.stringify(questions),
        maxInputBytes: jevVersion.maxInputBytes,
        maxOutputTokens: 0,
        maxCostMicros: jevVersion.maxCostMicros,
        price,
      });
      request.signal.throwIfAborted();
      const { reserveSpend, settleSpend } = await import("../../spend");
      const reservation = await reserveSpend(jevVersion.maxCostMicros);
      try {
        const { answers, providerMetadata } = await experimental_decide({
          model: gateway.decisionModel(jevModel),
          state,
          questions,
          maxRetries: 0,
          abortSignal: AbortSignal.any([
            request.signal,
            AbortSignal.timeout(jevVersion.timeoutMs),
          ]),
          providerOptions: { gateway: { only: ["typesafe-ai"] } },
        });
        const { choice, probabilities } = answers.decision;
        const receipt = gatewayReceipt(providerMetadata);
        await settleSpend(
          reservation,
          receipt.costMicros ?? jevVersion.maxCostMicros,
          jevModel,
          receipt.receipt,
        );
        return {
          choice,
          probabilities: probabilities ?? null,
          ...receipt,
        };
      } catch (error) {
        await settleSpend(
          reservation,
          jevVersion.maxCostMicros,
          jevModel,
          "unknown",
        );
        // A refusal is an answer. The SDK does not pass on its cost.
        if (!DecisionRefusalError.isInstance(error)) throw error;
        return {
          choice: null,
          probabilities: null,
          costMicros: null,
          receipt: "refused",
        };
      }
    },
  };
}
