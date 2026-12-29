import { mockModel } from "eve/evals";
import { expect, it } from "vitest";
import type { OperationContext } from "../../lib/workflow/contract";
import { digest, toJson } from "../../lib/workflow/json";
import {
  createOperationCatalog,
  type AgentModel,
} from "../../lib/workflow-operations";
import { portTypes } from "../../lib/workflow-operations/values";

const accountId = "GB:07220000";
const cutoffAt = "2026-01-10T00:00:00.000Z";
function claim(n: number, site: string) {
  const id = String(n).repeat(64);
  const url = "https://kilns.example/lines/" + n;
  return {
    id,
    documentId: n,
    kind: "workflow_step",
    status: "supported",
    reader: "one",
    verifier: "two",
    focus: null,
    cutoffAt,
    fact: { proposal: { polarity: "affirmed" } },
    value: { action: "record firing time" },
    check: {
      verdict: "supported",
      context: {
        claimId: id,
        accountId,
        cutoffAt,
        readerVersion: { modelRef: "one" },
        verifierVersion: { modelRef: "two" },
        source: { url, receiptId: "sample" },
      },
      passage: {
        claimId: id,
        documentId: String(n),
        receiptId: "sample",
        origin: "fixture",
        url,
        excerpt: site + " staff record firing time.",
        observedAt: cutoffAt,
        dated: "2026-01-01",
      },
    },
  };
}
const onsite = claim(1, "West workshop");
const elsewhere = claim(2, "East workshop");
const prior = {
  choice: "review",
  agent: "eve:synthetic/reader@" + "a".repeat(64),
  reason: "Review the firing log.",
  evidence: [onsite.id],
  evidenceDigests: { [onsite.id]: digest(onsite) },
};
const signal = new AbortController().signal;
const ctx: OperationContext = {
  runId: "synthetic",
  path: ["critic"],
  asOf: cutoffAt,
  seed: "fixed",
  event: { type: "test", payload: null },
  signal,
  hasModelEvidence: async () => true,
  async effect(_req, fn) {
    return (await fn(signal)).value;
  },
};
const call = (name: string, input: Record<string, unknown> = {}) => ({
  toolCalls: [{ name, input }],
});
async function challenge(decision: unknown, revision = 2) {
  let shown: unknown;
  const model = "synthetic/critic";
  const adapter: AgentModel = {
    version: {
      model,
      revision: 1,
      maxInputBytes: 120000,
      maxOutputTokens: 1024,
      timeoutMs: 10000,
      price: { input: 0, output: 0 },
    },
    worstCost: () => 0,
    complete: async () => {
      throw Error("Unexpected legacy call");
    },
    languageModel: () =>
      mockModel(({ toolResults }) => {
        const seen = (name: string) => toolResults.find((t) => t.name === name);
        if (revision === 2 && !seen("eve__skill"))
          return call("eve__skill", { name: "challenge-v1" });
        if (!seen("inspect_handoff")) return call("inspect_handoff");
        shown = seen("inspect_handoff")!.output;
        if (!seen("inspect_evidence")) return call("inspect_evidence");
        if (!seen("inspect_contrary")) return call("inspect_contrary");
        return call("handoff", {
          route: "investigate",
          evidence: ["S1"],
          reason: "Check delays.",
          unknown: "Firing time is unclear.",
          nextCheck: "Compare against shift notes.",
        });
      }),
  };
  const op = createOperationCatalog({
    agentModels: new Map([[model, adapter]]),
  }).get("company-specialist@" + revision)!;
  const value = await op.run(ctx, {
    config: {
      ...op.defaultConfig,
      model,
      site: "West workshop",
      tools: ["inspect_evidence", "inspect_contrary", "inspect_handoff"],
      ...(revision === 2 && { skills: ["challenge-v1"] }),
    },
    inputs: {
      company: toJson(
        portTypes.company.parse({
          accountId,
          row: { company_name: "Fictional Kilns" },
          identity: "register",
          reason: "Fixture",
          documents: [1, 2],
          observations: [],
          sources: [],
          claims: [onsite, elsewhere],
          decisions: { first: decision },
        }),
      ),
    },
  });
  if (value.type !== "emit") throw Error("Expected a decision");
  return { shown, port: value.port };
}
const rules = {
  choice: "matched",
  agent: "rules",
  reason: "Rule",
  evidence: [],
};
it.each([
  ["a rules-only route", rules],
  [
    "a different site",
    {
      ...prior,
      evidence: [elsewhere.id],
      evidenceDigests: { [elsewhere.id]: digest(elsewhere) },
    },
  ],
  [
    "mixed sites",
    {
      ...prior,
      evidence: [onsite.id, elsewhere.id],
      evidenceDigests: {
        ...prior.evidenceDigests,
        [elsewhere.id]: digest(elsewhere),
      },
    },
  ],
  [
    "a stale claim",
    { ...prior, evidenceDigests: { [onsite.id]: "b".repeat(64) } },
  ],
  ["an empty choice", { ...prior, choice: " " }],
] as const)(
  "challenge-v1 excludes %s despite an available local citation",
  async (_, decision) => {
    expect(await challenge(decision)).toEqual({ shown: [], port: "unknown" });
  },
);
it("the critic may inspect an in-scope specialist choice and legacy pins still see rules", async () => {
  expect(await challenge(prior)).toMatchObject({
    shown: [{ name: "first", choice: "review" }],
    port: "investigate",
  });
  expect(await challenge(rules, 1)).toMatchObject({
    shown: [{ choice: "matched" }],
    port: "investigate",
  });
});
