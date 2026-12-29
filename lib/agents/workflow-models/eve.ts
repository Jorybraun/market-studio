import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  createGateway,
  simulateStreamingMiddleware,
  wrapLanguageModel,
} from "ai";
import { digest } from "../../workflow/json";
import { reserveSpend, settleSpend } from "../../spend";
import type { GraphBuilderModel } from "../graph-builder";
import type { CallLog, Connection } from "./language";
import { gatewayReceipt, requireWithinLimits } from "./limits";

const limits = {
  maxInputBytes: 250_000,
  maxOutputTokens: 16_000,
  maxCostMicros: 1_000_000,
  timeoutMs: 180_000,
};

export function requireCompleteResponse(reason: string) {
  if (reason !== "stop" && reason !== "tool-calls")
    throw Error("Incomplete model response");
}

/** Give Eve a native tool-calling model. Count provider dispatches, including
 * any framework retry, against the same turn. Never retry an uncertain bill. */
export function createGraphBuilderModel(
  { endpoint, price, fetch: request = fetch }: Connection,
  log?: CallLog,
): GraphBuilderModel {
  const { model } = endpoint;
  const gateway = endpoint.kind === "vercel-ai-gateway";
  const provider = gateway
    ? createGateway({
        ...(endpoint.apiKey ? { apiKey: endpoint.apiKey } : {}),
        fetch: request,
      })(model)
    : createOpenAICompatible({
        name: "studio",
        baseURL: endpoint.baseUrl,
        apiKey: endpoint.apiKey,
        fetch: (url, init) => request(url, { ...init, redirect: "error" }),
        transformRequestBody: ({ max_tokens, ...body }) => ({
          ...body,
          reasoning_effort: endpoint.reasoning,
          max_completion_tokens: max_tokens,
        }),
      }).chatModel(model);
  return (signal) => {
    let remaining = limits.maxCostMicros;
    let uncertain = false;
    return wrapLanguageModel({
      model: provider,
      middleware: [
        // Each response is settled before tools run. Eve still owns tool
        // dispatch, tool results, follow-up model calls and turn termination.
        simulateStreamingMiddleware(),
        {
          specificationVersion: "v4",
          async transformParams({ params }) {
            signal.throwIfAborted();
            if (uncertain) throw Error("Previous model receipt is unresolved");
            return {
              ...params,
              maxOutputTokens: limits.maxOutputTokens,
              abortSignal: AbortSignal.any([
                signal,
                AbortSignal.timeout(limits.timeoutMs),
                ...(params.abortSignal ? [params.abortSignal] : []),
              ]),
              ...(gateway && {
                providerOptions: {
                  ...params.providerOptions,
                  gateway: {
                    only: [model.split("/")[0]],
                    sessionAffinity: false,
                  },
                },
              }),
            };
          },
          async wrapGenerate({ doGenerate, params }) {
            const input = JSON.stringify({
              prompt: params.prompt,
              tools: params.tools,
            });
            const reserve = requireWithinLimits({
              ...limits,
              maxCostMicros: remaining,
              input,
              price,
            });
            const version = digest({
              model,
              limits,
              tools: params.tools ?? [],
              instructions: params.prompt.filter((p) => p.role === "system"),
            });
            // Two calls may have passed transformParams before either reserved.
            if (uncertain) throw Error("Previous model receipt is unresolved");
            uncertain = true;
            let reservation: number | undefined;
            let cost = 0;
            let receipt = "not dispatched";
            let unresolved = false;
            try {
              reservation = await reserveSpend(reserve);
              params.abortSignal?.throwIfAborted();
              const record = log?.({ model, version, maxCostMicros: reserve });
              params.abortSignal?.throwIfAborted();
              unresolved = true;
              cost = reserve;
              receipt = "unknown";
              const result = await doGenerate();
              const bill = gateway
                ? gatewayReceipt(result.providerMetadata)
                : {
                    costMicros: null,
                    receipt: result.response?.id ?? "not reported",
                  };
              receipt = bill.receipt;
              cost = bill.costMicros ?? reserve;
              record?.({ model, ...bill });
              if (cost > remaining)
                throw Error("Model exceeded the planning budget");
              remaining -= cost;
              unresolved = false;
              // A complete JSON object can still belong to a truncated reply.
              // Account for the receipt before exposing any content to Eve.
              requireCompleteResponse(result.finishReason.unified);
              return result;
            } finally {
              if (reservation !== undefined)
                await settleSpend(reservation, cost, model, receipt);
              // A failed settlement must keep the turn locked.
              uncertain = unresolved;
            }
          },
        },
      ],
    });
  };
}
