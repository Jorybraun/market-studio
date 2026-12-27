import { createGateway, generateText, jsonSchema, Output } from "ai";
import { z } from "zod";
import type { GraphBuilderModel } from "../graph-builder";
import type { PlannerModel } from "../source-planner";
import type { provider } from "../source-planner/workflow";
import { digest } from "../../workflow-operations/values";
import {
  gatewayReceipt,
  requireWithinLimits,
  withSchema,
  type Price,
} from "./limits";

export type Endpoint = NonNullable<ReturnType<typeof provider>>;
export type Connection = {
  endpoint: Endpoint;
  price: Price;
  fetch?: typeof fetch;
};
export type CallReceipt = {
  model: string;
  costMicros: number | null;
  receipt: string;
};
// Records a call before it is sent and returns how to record its receipt.
export type CallLog = (call: {
  version: string;
  model: string;
  maxCostMicros: number;
}) => (receipt: CallReceipt) => void;
type Call = {
  system: string;
  input: string;
  schema: object;
  // Provider schema modes reject open objects, such as step settings.
  strict: boolean;
  // Return the text and its cost even when it is cut off or not JSON.
  raw?: boolean;
  signal: AbortSignal;
  maxInputBytes: number;
  maxOutputTokens: number;
  maxCostMicros: number;
  timeoutMs: number;
};

const completion = z.object({
  id: z.string().min(1).max(120).optional(),
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullish(),
        message: z.object({ content: z.string() }),
      }),
    )
    .min(1),
});

// Send one request. The caller decides whether to make another.
export async function send(
  { endpoint, price, fetch: request = fetch }: Connection,
  call: Call,
): Promise<CallReceipt & { text: string }> {
  const { model } = endpoint;
  const described = withSchema(call.system, call.schema);
  requireWithinLimits({ ...call, input: described + call.input, price });
  call.signal.throwIfAborted();
  const signal = AbortSignal.any([
    call.signal,
    AbortSignal.timeout(call.timeoutMs),
  ]);
  if (endpoint.kind === "vercel-ai-gateway") {
    const { reserveSpend, settleSpend } = await import("../../spend");
    const reservation = await reserveSpend(call.maxCostMicros);
    const gateway = createGateway({
      ...(endpoint.apiKey ? { apiKey: endpoint.apiKey } : {}),
      fetch: request,
    });
    try {
      const result = await generateText({
        model: gateway(model),
        instructions: call.strict ? call.system : described,
        prompt: call.input,
        ...(!call.raw && {
          output: call.strict
            ? Output.object({ schema: jsonSchema(call.schema) })
            : Output.json(),
        }),
        maxOutputTokens: call.maxOutputTokens,
        maxRetries: 0,
        abortSignal: signal,
        // Do not send a failed call on to another provider.
        providerOptions: { gateway: { only: [model.split("/")[0]] } },
      });
      if (result.finishReason === "length" && !call.raw)
        throw Error("The model reached its output limit");
      const receipt = gatewayReceipt(result.providerMetadata);
      await settleSpend(
        reservation,
        receipt.costMicros ?? call.maxCostMicros,
        model,
        receipt.receipt,
      );
      return {
        model,
        text: result.text,
        ...receipt,
      };
    } catch (error) {
      await settleSpend(reservation, call.maxCostMicros, model, "unknown");
      throw error;
    }
  }
  const response = await request(endpoint.baseUrl + "/chat/completions", {
    method: "POST",
    headers: {
      authorization: "Bearer " + endpoint.apiKey,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: described },
        { role: "user", content: call.input },
      ],
      response_format: { type: "json_object" },
      reasoning_effort: endpoint.reasoning,
      max_completion_tokens: call.maxOutputTokens,
    }),
    redirect: "error",
    signal,
  });
  if (!response.ok)
    throw Error("Agent provider rejected the request: " + response.status);
  const { id, choices } = completion.parse(await response.json());
  if (choices[0].finish_reason === "length")
    throw Error("The model reached its output limit");
  return {
    model,
    text: choices[0].message.content,
    costMicros: null,
    receipt: id ?? "not reported",
  };
}

export function createPlannerModel(connection: Connection): PlannerModel {
  return async (request) => {
    const version = request.agentVersion;
    if (version.model !== connection.endpoint.model)
      throw Error("Not sent: the pinned planner model is not connected");
    const { text, model, costMicros, receipt } = await send(connection, {
      system: request.instructions,
      input: request.context,
      schema: request.outputSchema,
      strict: true,
      signal: request.signal,
      maxInputBytes: version.maxContextBytes,
      maxOutputTokens: version.maxOutputTokens,
      maxCostMicros: version.maxCostUsdCents * 10_000,
      timeoutMs: version.deadlineMs,
    });
    // The planner contract has no way to record an unknown cost.
    if (costMicros === null)
      throw Error("The provider reported no cost. Receipt: " + receipt);
    return {
      model,
      receiptId: receipt,
      costUsdCents: Math.ceil(costMicros / 10_000),
      json: text,
    };
  };
}

export const builderLimits = {
  maxInputBytes: 250_000,
  maxOutputTokens: 16_000,
  maxCostMicros: 2_000_000,
  timeoutMs: 180_000,
};

// Limits apply to each call. buildGraph makes at most three.
export function createGraphBuilderModel(
  connection: Connection,
  log?: CallLog,
  limits = builderLimits,
): GraphBuilderModel {
  return {
    async complete({ system, input, schema, signal }) {
      const { model } = connection.endpoint;
      const record = log?.({
        version: digest({ model, system, schema, limits } as never),
        model,
        maxCostMicros: limits.maxCostMicros,
      });
      const { text, ...receipt } = await send(connection, {
        system,
        input,
        schema,
        strict: false,
        signal,
        ...limits,
      });
      record?.(receipt);
      try {
        return JSON.parse(text);
      } catch {
        // buildGraph reports the problem and may ask for a correction.
        return text;
      }
    },
  };
}
