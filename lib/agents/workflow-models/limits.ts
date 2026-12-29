import { z } from "zod";

// The highest USD rates per million tokens that can apply to a call.
export type Price = { input: number; output: number };

// Room for provider formatting around the request.
const overheadTokens = 1000;

export const withSchema = (system: string, schema: object) =>
  system + "\nJSON Schema: " + JSON.stringify(schema);

export const worstCost = (call: {
  system: string;
  input: string;
  schema: object;
  maxOutputTokens: number;
  price: Price;
}) =>
  Math.ceil(
    (Buffer.byteLength(withSchema(call.system, call.schema) + call.input) +
      overheadTokens) *
      call.price.input +
      call.maxOutputTokens * call.price.output,
  );

// A token is at least one byte, so the byte count is an upper bound. One USD
// per million tokens is one micro-USD per token.
export function requireWithinLimits(call: {
  input: string;
  maxInputBytes: number;
  maxOutputTokens: number;
  maxCostMicros: number;
  price: Price;
}) {
  const bytes = Buffer.byteLength(call.input);
  if (bytes > call.maxInputBytes)
    throw Error("Not sent: the input exceeds this model's limit");
  const worst = Math.ceil(
    (bytes + overheadTokens) * call.price.input +
      call.maxOutputTokens * call.price.output,
  );
  if (worst > call.maxCostMicros)
    throw Error(
      `Not sent: the call could cost ${worst} micro-USD, above its ${call.maxCostMicros} limit`,
    );
  return worst;
}

const gatewayMetadata = z.object({
  gateway: z.object({
    cost: z.string().trim().min(1).optional().catch(undefined),
    generationId: z.string().min(1).max(120).optional().catch(undefined),
  }),
});

// Read the cost that AI Gateway reported. Never estimate a missing one.
export function gatewayReceipt(metadata: unknown) {
  const { cost, generationId } =
    gatewayMetadata.safeParse(metadata).data?.gateway ?? {};
  const usd = cost === undefined ? NaN : Number(cost);
  return {
    costMicros:
      Number.isFinite(usd) && usd >= 0
        ? Math.ceil(Number((usd * 1e6).toFixed(6)))
        : null,
    receipt: generationId ?? "not reported",
  };
}
