import { isIP } from "node:net";
import { z } from "zod";
import {
  DEFAULT_GATEWAY_MODEL,
  GATEWAY_MODELS,
  webUrl,
  requestLimit,
  type Plan,
  type PlannerRuntime,
} from "../../ingest/plan";
const gatewayModelId = z
  .string()
  .trim()
  .regex(/^[a-z0-9._-]+\/[a-z0-9._:-]+$/i, "Use provider/model format.");

function approvedModel(modelOverride: string | undefined, fallback: string) {
  if (!modelOverride) return fallback;
  const allowed = new Set<string>([...GATEWAY_MODELS, fallback]);
  if (!allowed.has(modelOverride))
    throw Error("Select an approved model from the workspace allowlist.");
  return modelOverride;
}

export function provider(modelOverride?: string) {
  const baseUrl = process.env.STUDIO_AGENT_BASE_URL;
  const apiKey = process.env.STUDIO_AGENT_API_KEY;
  const model = process.env.STUDIO_AGENT_MODEL;
  const gatewayKey = process.env.AI_GATEWAY_API_KEY;
  const oidc =
    process.env.VERCEL === "1" || Boolean(process.env.VERCEL_OIDC_TOKEN);
  if (baseUrl || apiKey) throw Error("Use Vercel AI Gateway for Studio.");
  if (gatewayKey || oidc) {
    const configured = gatewayModelId.parse(model || DEFAULT_GATEWAY_MODEL);
    const chosen = approvedModel(
      modelOverride ? gatewayModelId.parse(modelOverride) : undefined,
      configured,
    );
    return {
      kind: "vercel-ai-gateway" as const,
      apiKey: gatewayKey ?? "",
      model: chosen,
      reasoning: process.env.STUDIO_AGENT_REASONING || "high",
    };
  }
}

export function plannerRuntime(): PlannerRuntime {
  try {
    const active = provider();
    return active
      ? { kind: active.kind, model: active.model }
      : { kind: "unavailable" };
  } catch {
    // Invalid provider settings must not block opening saved research.
    return { kind: "unavailable" };
  }
}

const privateData =
  /@|\b(personal|private (?:data|details|address(?:es)?|contacts?|information|e[ -]?mails?)|(?:phone|mobile|cell|telephone)[ -]?(?:numbers?|nos?)|e[ -]?mails?(?!\s+(?:support|automation|triage|routing|processing|ticketing|classification)\b)|contact (?:details|info(?:rmation)?|lists?)|home address(?:es)?|passwords?|credentials?)\b/i;
const maxRequests = 45;
function checkSite(seed: string) {
  const url = webUrl(seed);
  if (
    !url ||
    url.port ||
    !url.hostname.includes(".") ||
    isIP(url.hostname) ||
    /(?:^|\.)(?:local|localhost|internal)\.?$/i.test(url.hostname)
  )
    throw Error(
      "Use a public company website without credentials or a custom port.",
    );
}

export function validateWorkflow(data: Plan) {
  const planned = data.brief.planner
    ? data.sources
    : data.sources.filter((s) => s.kind === "search" && s.agent);
  if (!planned.length) return;
  if (privateData.test(JSON.stringify({ ...data, sources: planned })))
    throw Error(
      "Use public company activities rather than personal or contact data.",
    );
  if (
    data.brief.planner &&
    (!data.brief.reviewQuestion || !data.brief.against.length)
  )
    throw Error("Include contrary evidence and a packet review question.");
  let requests = 0;
  for (const source of planned) {
    if (source.kind === "website") source.seeds.forEach(checkSite);
    else if (source.kind === "search" && !source.account) {
      if (
        new Set(source.queries.map((q) => q.toLowerCase())).size < 2 ||
        source.queries.some((q) => /https?:\/\//i.test(q))
      )
        throw Error(
          "Keep distinct primary and counterexample searches without web addresses.",
        );
    } else
      throw Error("Only keyless web search and public websites are available.");
    requests += requestLimit(data, source);
  }
  if (requests > maxRequests)
    throw Error(
      "Reduce page reads or sources to stay within the workflow request limit.",
    );
}
