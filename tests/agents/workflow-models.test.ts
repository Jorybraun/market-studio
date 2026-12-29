import {
  requireWithinLimits,
  gatewayReceipt,
} from "../../lib/agents/workflow-models/limits";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { workflowModels } from "../../lib/agents/workflow-models";
import { requireCompleteResponse } from "../../lib/agents/workflow-models/eve";
const settings = [
  "VERCEL",
  "VERCEL_OIDC_TOKEN",
  "AI_GATEWAY_API_KEY",
  "STUDIO_AGENT_BASE_URL",
  "STUDIO_AGENT_API_KEY",
  "STUDIO_AGENT_MODEL",
  "STUDIO_AGENT_INPUT_USD_PER_MILLION",
  "STUDIO_AGENT_OUTPUT_USD_PER_MILLION",
];
const configure = (values: Record<string, string>) => {
  for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
};
const gateway = {
  AI_GATEWAY_API_KEY: "test-key",
  STUDIO_AGENT_INPUT_USD_PER_MILLION: "3",
  STUDIO_AGENT_OUTPUT_USD_PER_MILLION: "15",
};
beforeEach(() => {
  for (const name of settings) vi.stubEnv(name, undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
});
test("incomplete finish reasons cannot authorize tool invocation", () => {
  for (const state of ["length", "content-filter", "error", "other", "unknown"])
    expect(() => requireCompleteResponse(state)).toThrow(
      "Incomplete model response",
    );
  for (const state of ["stop", "tool-calls"])
    expect(() => requireCompleteResponse(state)).not.toThrow();
});
test("Eve does not register a non-Gateway endpoint", () => {
  configure({
    ...gateway,
    AI_GATEWAY_API_KEY: "",
    STUDIO_AGENT_BASE_URL: "https://agent.example/v1",
    STUDIO_AGENT_API_KEY: "k",
    STUDIO_AGENT_MODEL: "m",
  });
  expect(workflowModels().graphBuilderModel).toBeUndefined();
});

test("only_configured_models_are_returned", async () => {
  expect(workflowModels()).toEqual({
    missing: [expect.stringContaining("Jev"), expect.stringContaining("Eve")],
  });
  configure({ AI_GATEWAY_API_KEY: "secret-key" });
  const unpriced = workflowModels();
  expect(unpriced.decisionModels?.size).toBe(1);
  expect(unpriced.graphBuilderModel).toBeUndefined();
  expect(unpriced.plannerModel).toBeUndefined();
  expect(JSON.stringify(unpriced.missing)).not.toContain("secret-key");
  configure({ STUDIO_AGENT_BASE_URL: "https://agent.example" });
  expect(workflowModels().missing).toEqual([
    expect.stringContaining("invalid agent settings"),
  ]);
});

test("input byte and cost ceilings are enforced before dispatch", () => {
  const limit = {
    input: "🔎",
    maxInputBytes: 4,
    maxOutputTokens: 1,
    maxCostMicros: 1005,
    price: { input: 1, output: 1 },
  };
  expect(requireWithinLimits(limit)).toBe(1005);
  expect(() => requireWithinLimits({ ...limit, maxInputBytes: 3 })).toThrow(
    /input exceeds/,
  );
  expect(() => requireWithinLimits({ ...limit, maxCostMicros: 1004 })).toThrow(
    /above/,
  );
  expect(gatewayReceipt(undefined)).toEqual({
    costMicros: null,
    receipt: "not reported",
  });
});
