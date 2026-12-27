import { hosted } from "./hosted";

/** Gateway credential: OIDC on Vercel, otherwise AI_GATEWAY_API_KEY. */
export function gatewayApiKey() {
  if (process.env.AI_GATEWAY_API_KEY) return process.env.AI_GATEWAY_API_KEY;
  if (process.env.VERCEL === "1" || process.env.VERCEL_OIDC_TOKEN || hosted())
    return undefined;
  return undefined;
}

export function gatewayConfigured() {
  return Boolean(
    process.env.AI_GATEWAY_API_KEY ||
    process.env.VERCEL_OIDC_TOKEN ||
    process.env.VERCEL === "1",
  );
}

export function gatewayConnection(request?: typeof fetch) {
  const apiKey = gatewayApiKey();
  return apiKey ? { apiKey, fetch: request } : { fetch: request };
}
