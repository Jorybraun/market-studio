import { toJson } from "../../lib/workflow/json";
import type { OperationContext } from "../../lib/workflow/contract";
import { portTypes } from "../../lib/workflow-operations/values";
import { mockModel } from "eve/evals";
import { expect, it, vi } from "vitest";
import { dataDefinition, grantsOf } from "../../lib/workflow";
import {
  createOperationCatalog,
  type AgentModel,
} from "../../lib/workflow-operations";
import { harness } from "./harness";

const url = "https://archive.example/intake";
const page = "We rekey each condition report on receipt.";
const finding = dataDefinition.parse({
  id: "finding",
  name: "Finding",
  fields: [{ name: "process", kind: "text" }],
});
const config = {
  goal: "Determine how a loan is received.",
  assumptions: ["The sender is a lending institution."],
  stopConditions: ["Stop if a signed condition report is missing."],
  prompt: "Check condition reports at intake.",
  model: "synthetic/reader",
  tools: ["read-page"],
  allowedPages: [url],
  sites: ["archive.example"],
  inputs: [],
  outputs: [{ name: "finding", type: "data:finding@1" }],
};
const call = (name: string, input: Record<string, unknown>) => ({
  toolCalls: [{ name, input }],
});
function setup(model: ReturnType<typeof mockModel>) {
  const complete = vi.fn(async () => {
    throw Error("Old model action invoked");
  });
  const adapter: AgentModel = {
    version: {
      model: config.model,
      revision: 1,
      maxInputBytes: 120000,
      maxOutputTokens: 1000,
      timeoutMs: 10000,
      price: { input: 0.1, output: 0.1 },
    },
    languageModel: () => model,
    worstCost: () => 0,
    complete,
  };
  const readPage = vi.fn(async (url: string) => ({ url, text: page }));
  const catalog = createOperationCatalog({
    readPage,
    agentModels: new Map([[config.model, adapter]]),
    findData: (id, rev) =>
      id === finding.id && rev === 1 ? finding : undefined,
  });
  const studio = harness(catalog);
  return {
    readPage,
    complete,
    catalog,
    studio,
    execute: () => studio.emit("agent", {}, config, { revision: 3 }),
  };
}

it("a native Eve card corrects a fabricated citation, emits a typed finding and replays without repeating a read", async () => {
  let calls = 0;
  const run = setup(
    mockModel(({ toolResults, lastUserMessage }) => {
      calls++;
      expect(JSON.parse(lastUserMessage!)).toMatchObject({
        goal: config.goal,
        assumptions: config.assumptions,
        stopConditions: config.stopConditions,
      });
      if (!toolResults.length) return call("read-page", { url });
      const {
        documents: [{ source, observedAt }],
      } = toolResults[0].output as {
        documents: { source: string; observedAt: string }[];
      };
      if (toolResults.length === 2)
        expect(toolResults[1].output).toMatchObject({ accepted: false });
      return call("answer", {
        output: "finding",
        value: {
          process: {
            value: "Rekey",
            evidence: [
              {
                source,
                url,
                observedAt,
                quote: toolResults.length === 1 ? "An invented phrase" : page,
              },
            ],
          },
        },
      });
    }),
  );
  expect(grantsOf(run.catalog.get("agent@3")!, config)).toEqual([
    "model.call",
    "source.read",
  ]);
  const emitted = await run.execute();
  expect(emitted).toMatchObject({
    port: "finding",
    value: { process: { value: "Rekey", evidence: [{ quote: page, url }] } },
  });
  expect(await run.execute()).toEqual(emitted);
  expect(calls).toBe(3);
  expect(run.readPage).toHaveBeenCalledTimes(1);
  expect(run.complete).not.toHaveBeenCalled();
  expect(run.studio.calls.map((c) => c.key)).toEqual([
    "eve:model:1",
    "eve:read:1",
    "eve:model:2",
    "eve:model:3",
  ]);
});

it("Eve refuses a page outside the exact allowlist before making any connector request", async () => {
  const run = setup(
    mockModel(({ toolResults }) =>
      toolResults.length
        ? call("unanswered", { reason: "The required site is outside scope." })
        : call("read-page", { url: "https://archive.example/staff" }),
    ),
  );
  expect(await run.execute()).toMatchObject({
    port: "unanswered",
    value: { reason: "The required site is outside scope." },
  });
  expect(run.readPage).not.toHaveBeenCalled();
  expect(run.complete).not.toHaveBeenCalled();
});

it("resuming an unscoped historical card cannot dispatch a fresh page read", async () => {
  const run = setup(
    mockModel(({ toolResults }) =>
      toolResults.length
        ? call("unanswered", { reason: "No approved page." })
        : call("read-page", { url }),
    ),
  );
  const historical = { ...config, sites: [] };
  Reflect.deleteProperty(historical, "allowedPages");
  const result = await run.studio.emit("agent", {}, historical, {
    revision: 3,
  });
  expect(result.port).toBe("unanswered");
  expect(run.studio.calls.map((c) => c.key)).toContain("eve:read:1");
  expect(run.readPage).not.toHaveBeenCalled();
});

const privateText = "SYNTHETIC_REVIEW_ONLY";
const against = "The signed report is now imported.";
const observedAt = "2026-02-02T00:00:00.000Z";
const accountId = "GB:07140000";
const claimId = "c".repeat(64);
const cutoffAt = "2026-02-04T00:00:00.000Z";
const company = portTypes.company.parse({
  accountId,
  row: { company_name: "Fictional Museum", private: privateText },
  identity: "register",
  documents: [1],
  reason: privateText,
  observations: [],
  sources: [],
  decisions: {
    other: {
      choice: "manual",
      agent: "legacy",
      reason: privateText,
      evidence: [],
    },
  },
  claims: [
    {
      id: claimId,
      documentId: 1,
      kind: "workflow_step",
      status: "contradicted",
      reader: "one",
      verifier: "two",
      focus: null,
      cutoffAt,
      fact: {
        proposal: { passage: { excerpt: page } },
        context: { source: { source: "archive.example", url, observedAt } },
      },
      value: { action: privateText },
      check: {
        verdict: "contradicted",
        context: {
          claimId,
          accountId,
          cutoffAt,
          readerVersion: { modelRef: "one" },
          verifierVersion: { modelRef: "two" },
          source: { url, receiptId: "sample" },
        },
        passage: {
          claimId,
          documentId: "1",
          receiptId: "sample",
          origin: "fixture",
          url,
          excerpt: against,
          observedAt,
          dated: "2026-02-01",
        },
      },
    },
  ],
});
const cohort = portTypes.cohort.parse({
  id: "a".repeat(64),
  input: "b".repeat(64),
  market: {
    name: "Fictional",
    question: "How are reports processed?",
    jurisdiction: "GB",
    industries: ["91020"],
  },
  rules: [],
  members: [company],
  excluded: [],
  held: [],
  coverage: [],
});
const signal = new AbortController().signal;
function syntheticContext(verified: boolean): OperationContext {
  return {
    runId: "example",
    seed: "0",
    asOf: cutoffAt,
    path: ["agent"],
    event: { type: "test", payload: null },
    signal,
    hasModelEvidence: async () => verified,
    async effect(_request, call) {
      return (await call(signal)).value;
    },
  };
}

it.each([
  "company",
  "cohort",
  "Item<company>[]",
  "ItemResult<company>[]",
  "ItemResult<cohort>[]",
])(
  "Eve grounds %s only in the verified counterexample and withholds raw notes, rejected quotes and failed item details",
  async (type) => {
    const value = type.includes("cohort") ? cohort : company;
    const item = type.startsWith("ItemResult")
      ? [
          { key: "target", status: "complete", value },
          {
            key: privateText,
            status: "failed",
            error: { message: privateText },
          },
        ]
      : type.startsWith("Item")
        ? [{ key: "target", value }]
        : value;
    const prompts: string[] = [];
    const run = setup(
      mockModel(({ lastUserMessage, toolResults }) => {
        prompts.push(lastUserMessage!);
        return call("answer", {
          output: "finding",
          value: {
            process: {
              value: "Imported",
              evidence: [
                {
                  source: "archive.example",
                  url,
                  observedAt,
                  quote: toolResults.length ? against : page,
                },
              ],
            },
          },
        });
      }),
    );
    const emitted = await run.catalog
      .get("agent@3")!
      .run(syntheticContext(true), {
        inputs: { scope: toJson(item) },
        config: { ...config, inputs: [{ name: "scope", type }] },
      });
    expect(prompts).toHaveLength(2);
    for (const prompt of prompts) {
      expect(prompt).toContain(against);
      expect(prompt).not.toContain(page);
      expect(prompt).not.toContain(privateText);
    }
    expect(emitted).toMatchObject({
      port: "finding",
      value: { process: { evidence: [{ quote: against }] } },
    });
  },
);

it("unattested input-shaped verification and connector error metadata stay out of the model prompt", async () => {
  const prompts: string[] = [];
  const run = setup(
    mockModel(({ lastUserMessage }) => {
      prompts.push(lastUserMessage!);
      return call("unanswered", { reason: "No checked claim." });
    }),
  );
  await run.catalog.get("agent@3")!.run(syntheticContext(false), {
    inputs: {
      company,
      documents: {
        tool: "read-page",
        request: { note: privateText },
        documents: [],
        total: null,
        problem: privateText,
      },
    },
    config: {
      ...config,
      inputs: [
        { name: "company", type: "company" },
        { name: "documents", type: "documents" },
      ],
    },
  });
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).not.toContain(privateText);
  expect(prompts[0]).not.toContain(against);
  expect(prompts[0]).not.toContain(page);
});

it.each([
  "packet",
  "outreach",
  "outreach-report",
  "event",
  "Item<packet>[]",
  "ItemResult<outreach>[]",
])("an Eve card rejects private %s ports before a model call", async (type) => {
  const dispatch = vi.fn(() => "unexpected");
  const run = setup(mockModel(dispatch));
  await expect(
    run.studio.emit(
      "agent",
      { source: { note: privateText, draft: privateText, reply: privateText } },
      { ...config, inputs: [{ name: "source", type }] },
      { revision: 3 },
    ),
  ).rejects.toThrow("Use your own typed records");
  expect(dispatch).not.toHaveBeenCalled();
  expect(run.studio.calls).toEqual([]);
});
