import { generateText, tool } from "ai";
import { z } from "zod";
import * as spend from "../../lib/spend";
import { researchModelKey } from "../../lib/workflow-operations/dependencies";
import { researchModelRefs } from "../../lib/workflow-operations/models";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { plannerPolicy } from "../../lib/agents/source-planner";
import {
  instructions,
  outputSchema,
} from "../../lib/agents/source-planner/contracts";
import {
  jevModel,
  jevVersion,
  jevVersionHash,
  workflowModels,
  type CallLog,
} from "../../lib/agents/workflow-models";
import {
  createOperationCatalog,
  decisionInstructions,
} from "../../lib/workflow-operations";
import { DEFAULT_GATEWAY_MODEL } from "../../lib/ingest/plan";
import { harness } from "../workflow-operations/harness";

const settings = [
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
const live = vi.fn(async () => {
  throw Error("A test tried to reach the network");
});
beforeEach(() => {
  for (const name of settings) vi.stubEnv(name, undefined);
  vi.stubGlobal("fetch", live);
});
afterEach(() => {
  expect(live).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function transport(body: object | (() => Promise<Response>), status = 200) {
  const send = vi.fn(async (_url: unknown, init?: RequestInit) => {
    init?.signal?.throwIfAborted();
    return typeof body === "function"
      ? body()
      : new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        });
  });
  return {
    send,
    fetch: send as unknown as typeof fetch,
    sent: () => JSON.parse(String(send.mock.calls[0][1]?.body)),
    header: (name: string) =>
      new Headers(send.mock.calls[0][1]?.headers).get(name),
  };
}
const signal = () => new AbortController().signal;

const metadata = { gateway: { cost: "0.0000213", generationId: "gen_1" } };
const answer = (more: object = {}) => ({
  answers: {
    decision: {
      type: "choice",
      choice: "fits",
      probabilities: { fits: 0.9, unknown: 0.1 },
    },
  },
  providerMetadata: metadata,
  ...more,
});
const ask = {
  instructions: decisionInstructions,
  question: "Does it fit?",
  options: { fits: "It fits", unknown: "Not enough evidence" },
  evidence: [{ id: "company", content: { status: "active" } }],
  version: jevVersion,
};
function jev(wire: ReturnType<typeof transport>) {
  configure({ AI_GATEWAY_API_KEY: "test-key" });
  return workflowModels(wire).decisionModels!.get(jevVersionHash)!;
}

test("jev_sends_one_choice_to_the_pinned_release", async () => {
  const wire = transport(answer());
  const result = await jev(wire).complete({ ...ask, signal: signal() });
  expect(result).toEqual({
    choice: "fits",
    probabilities: { fits: 0.9, unknown: 0.1 },
    costMicros: 22,
    receipt: "gen_1",
  });
  expect(jevModel).toMatch(/^typesafe-ai\/jev-\d+\.\d+\.\d+$/);
  expect(wire.header("ai-model-id")).toBe(jevModel);
  expect(String(wire.send.mock.calls[0][0])).toMatch(/\/decision-model$/);
  expect(wire.sent()).toMatchObject({
    questions: { decision: { type: "choice", criteria: ask.options } },
    providerOptions: { gateway: { only: ["typesafe-ai"] } },
  });
});

test("jev_reports_missing_cost_and_probabilities_as_null", async () => {
  const wire = transport({
    answers: { decision: { type: "choice", choice: "fits" } },
  });
  expect(await jev(wire).complete({ ...ask, signal: signal() })).toEqual({
    choice: "fits",
    probabilities: null,
    costMicros: null,
    receipt: "not reported",
  });
});

test("jev_treats_a_refusal_as_no_answer", async () => {
  const wire = transport(
    answer({ answers: { decision: { type: "refusal" } } }),
  );
  expect(await jev(wire).complete({ ...ask, signal: signal() })).toMatchObject({
    choice: null,
    probabilities: null,
    costMicros: null,
  });
});

test("jev_never_retries_a_failure_or_accepts_an_unlisted_choice", async () => {
  const failed = transport({ error: { message: "busy" } }, 503);
  await expect(
    jev(failed).complete({ ...ask, signal: signal() }),
  ).rejects.toThrow();
  expect(failed.send).toHaveBeenCalledTimes(1);
  const invalid = transport(
    answer({ answers: { decision: { type: "choice", choice: "sendEmail" } } }),
  );
  await expect(
    jev(invalid).complete({ ...ask, signal: signal() }),
  ).rejects.toThrow();
  expect(invalid.send).toHaveBeenCalledTimes(1);
});

test("jev_checks_version_size_and_cancellation_before_sending", async () => {
  const wire = transport(answer());
  const model = jev(wire);
  const big = "x".repeat(jevVersion.maxInputBytes);
  await expect(
    model.complete({ ...ask, evidence: big, signal: signal() }),
  ).rejects.toThrow("Not sent");
  await expect(
    model.complete({
      ...ask,
      version: { ...jevVersion, revision: 2 },
      signal: signal(),
    }),
  ).rejects.toThrow("Not sent");
  await expect(
    model.complete({ ...ask, signal: AbortSignal.abort() }),
  ).rejects.toThrow();
  expect(wire.send).not.toHaveBeenCalled();
});

const version = {
  ...plannerPolicy,
  tools: ["catalog.read"] as const,
  id: "planner-1",
  model: DEFAULT_GATEWAY_MODEL,
  maxContextBytes: 16_000,
  maxOutputTokens: 500,
  maxCostUsdCents: 10,
  deadlineMs: 1000,
};
const planning = {
  agentVersion: version,
  instructions,
  outputSchema,
  context: "{}",
};
const reply = (text: string, more: object = {}) => ({
  content: [{ type: "text", text }],
  finishReason: { unified: "stop", raw: "stop" },
  usage: {
    inputTokens: { total: 10, noCache: 10 },
    outputTokens: { total: 5, text: 5 },
  },
  warnings: [],
  providerMetadata: { gateway: { cost: "0.0123", generationId: "gen_2" } },
  ...more,
});

test("planner_uses_the_gateway_settings_and_reported_cost", async () => {
  configure(gateway);
  const wire = transport(reply('{"items":[]}'));
  const { plannerModel } = workflowModels(wire);
  expect(await plannerModel!({ ...planning, signal: signal() })).toEqual({
    model: DEFAULT_GATEWAY_MODEL,
    receiptId: "gen_2",
    costUsdCents: 2,
    json: '{"items":[]}',
  });
  expect(wire.send).toHaveBeenCalledTimes(1);
  expect(wire.sent()).toMatchObject({
    maxOutputTokens: 500,
    responseFormat: { type: "json" },
    providerOptions: { gateway: { only: ["anthropic"] } },
  });
});

test("planner_checks_model_size_and_worst_cost_before_sending", async () => {
  configure(gateway);
  const wire = transport(reply("{}"));
  const model = workflowModels(wire).plannerModel!;
  for (const change of [
    { model: "openai/gpt-6-luna" },
    { maxContextBytes: 10 },
    { maxCostUsdCents: 1 },
  ])
    await expect(
      model({
        ...planning,
        agentVersion: { ...version, ...change },
        signal: signal(),
      }),
    ).rejects.toThrow("Not sent");
  expect(wire.send).not.toHaveBeenCalled();
});

test("planner_stops_on_failure_truncation_or_unknown_cost", async () => {
  configure(gateway);
  for (const [body, status] of [
    [{ error: { message: "busy" } }, 503],
    [reply("{", { finishReason: { unified: "length", raw: "length" } }), 200],
    [reply("{}", { providerMetadata: undefined }), 200],
  ] as const) {
    const wire = transport(body, status);
    await expect(
      workflowModels(wire).plannerModel!({ ...planning, signal: signal() }),
    ).rejects.toThrow();
    expect(wire.send).toHaveBeenCalledTimes(1);
  }
});

test("Eve gateway model records a bounded native response and refuses oversized input", async () => {
  configure(gateway);
  const record = vi.fn();
  const logBuilderCall = vi.fn<CallLog>(() => record);
  const wire = transport(reply("draft"));
  const model = workflowModels({ ...wire, logBuilderCall }).graphBuilderModel!(
    signal(),
  );
  const result = await generateText({
    model,
    prompt: "Plan this market",
    maxRetries: 0,
  });
  expect(result.text).toBe("draft");
  expect(record).toHaveBeenCalledWith({
    model: DEFAULT_GATEWAY_MODEL,
    costMicros: 12_300,
    receipt: "gen_2",
  });
  expect(logBuilderCall).toHaveBeenCalledWith({
    version: expect.stringMatching(/^[a-f0-9]{64}$/),
    model: DEFAULT_GATEWAY_MODEL,
    maxCostMicros: expect.any(Number),
  });
  expect(logBuilderCall.mock.calls[0][0].maxCostMicros).toBeLessThanOrEqual(
    1_000_000,
  );
  expect(wire.sent().maxOutputTokens).toBe(16000);
  await expect(
    generateText({ model, prompt: "x".repeat(300000), maxRetries: 0 }),
  ).rejects.toThrow("Not sent");
  expect(wire.send).toHaveBeenCalledTimes(1);
});

test.each(["length", "content-filter", "error", "other"])(
  "Eve settles a %s reply without dispatching its complete-looking terminal call",
  async (unified) => {
    configure(gateway);
    const wire = transport(
      reply("", {
        finishReason: { unified, raw: unified },
        content: [
          {
            type: "tool-call",
            toolCallId: "terminal",
            toolName: "propose_workflow",
            input: JSON.stringify({ draftId: "valid" }),
          },
        ],
      }),
    );
    const record = vi.fn();
    const model = workflowModels({
      ...wire,
      logBuilderCall: () => record,
    }).graphBuilderModel!(signal());
    const execute = vi.fn(async () => ({ accepted: true }));
    const before = await spend.spentMicros();
    await expect(
      generateText({
        model,
        prompt: "Present the last validated draft",
        tools: {
          propose_workflow: tool({
            inputSchema: z.object({ draftId: z.string() }),
            execute,
          }),
        },
        maxRetries: 0,
      }),
    ).rejects.toThrow("Incomplete model response");
    expect(execute).not.toHaveBeenCalled();
    expect(wire.send).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith({
      model: DEFAULT_GATEWAY_MODEL,
      costMicros: 12_300,
      receipt: "gen_2",
    });
    expect(await spend.spentMicros()).toBe(before + 12_300);
  },
);

test.each(["caller", "turn", "log"])(
  "Eve releases the reservation when %s stops dispatch",
  async (source) => {
    configure(gateway);
    const wire = transport(reply("draft"));
    const caller = new AbortController();
    const turn = new AbortController();
    const model = workflowModels({
      ...wire,
      logBuilderCall: () => {
        if (source === "log") throw Error("No log");
        (source === "caller" ? caller : turn).abort();
        return vi.fn();
      },
    }).graphBuilderModel!(caller.signal);
    const before = await spend.spentMicros();
    await expect(
      generateText({
        model,
        prompt: "Plan",
        abortSignal: turn.signal,
        maxRetries: 0,
      }),
    ).rejects.toThrow();
    expect(wire.send).not.toHaveBeenCalled();
    expect(await spend.spentMicros()).toBe(before);
  },
);

test("Eve blocks further dispatch if recording the bill fails", async () => {
  configure(gateway);
  const wire = transport(reply("draft"));
  const model = workflowModels(wire).graphBuilderModel!(signal());
  const settle = vi
    .spyOn(spend, "settleSpend")
    .mockRejectedValueOnce(Error("Ledger unavailable"));
  const call = () => generateText({ model, prompt: "Plan", maxRetries: 0 });
  try {
    await expect(call()).rejects.toThrow("Ledger unavailable");
    await expect(call()).rejects.toThrow(/unresolved/);
    expect(wire.send).toHaveBeenCalledTimes(1);
  } finally {
    settle.mockRestore();
    spend.resetLocalSpend();
  }
});

test("Eve rejects a repeat dispatch after an unknown bill", async () => {
  configure(gateway);
  const wire = transport({ error: { message: "unknown" } }, 503);
  const model = workflowModels(wire).graphBuilderModel!(signal());
  for (let i = 0; i < 2; i++)
    await expect(
      generateText({ model, prompt: "Test", maxRetries: 0 }),
    ).rejects.toThrow();
  expect(wire.send).toHaveBeenCalledTimes(1);
});

test("eve_supports_the_managed_endpoint_with_unknown_cost", async () => {
  configure({
    ...gateway,
    AI_GATEWAY_API_KEY: "",
    STUDIO_AGENT_BASE_URL: "https://agent.example/v1",
    STUDIO_AGENT_API_KEY: "k",
    STUDIO_AGENT_MODEL: "m",
  });
  const record = vi.fn();
  const wire = transport({
    id: "c1",
    choices: [
      {
        finish_reason: "stop",
        message: { role: "assistant", content: "draft" },
      },
    ],
  });
  const models = workflowModels({ ...wire, logBuilderCall: () => record });
  const result = await generateText({
    model: models.graphBuilderModel!(signal()),
    prompt: "Plan this market",
    maxRetries: 0,
  });
  expect(result.text).toBe("draft");
  expect(record).toHaveBeenCalledWith({
    model: "m",
    costMicros: null,
    receipt: "c1",
  });
  expect(wire.sent().max_completion_tokens).toBe(16000);
  expect(wire.send.mock.calls[0][1]?.redirect).toBe("error");
  expect(models.plannerModel).toBeUndefined();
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

test("jev_routes_a_company_through_the_operation_without_a_repeat_call", async () => {
  configure({ AI_GATEWAY_API_KEY: "test-key" });
  const wire = transport({
    answers: {
      decision: {
        type: "choice",
        choice: "fits",
        probabilities: { fits: 0.7, doesNotFit: 0.2, unknown: 0.1 },
      },
    },
    providerMetadata: metadata,
  });
  const studio = harness(createOperationCatalog(workflowModels(wire)));
  const company = {
    accountId: "GB:00000001",
    identity: "register",
    reason: "Exact number",
    row: {
      company_name: "Alder Search",
      status: "active",
      region: "",
      industry_code: "64191",
    },
    documents: [],
    observations: [],
    sources: [],
    claims: [
      {
        id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        kind: "service_offering",
        documentId: 1,
        cutoffAt: "2026-01-01T00:00:00.000Z",
        focus: null,
        reader: "reader",
        verifier: "verifier",
        status: "supported",
        value: { workflow: "Finds acquisition targets" },
        fact: null,
        check: null,
      },
    ],
    decisions: {},
  };
  const run = (minProbability: number) =>
    studio.emit(
      "decide-company",
      { company },
      { versionHash: jevVersionHash, minProbability },
    );
  expect((await run(0.8)).port).toBe("unknown");
  expect((await run(0.6)).port).toBe("fits");
  expect(wire.send).toHaveBeenCalledTimes(1);
});

test("fact_reader_and_checker_use_different_vendors_and_report_cost", async () => {
  configure({ AI_GATEWAY_API_KEY: "test-key" });
  const http = transport({
    content: [{ type: "text", text: '{"state":"unk' }],
    finishReason: { unified: "length", raw: "length" },
    usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } },
    providerMetadata: metadata,
    warnings: [],
  });
  const { researchModels } = workflowModels({ fetch: http.fetch });
  const { reader, verifier } = researchModelRefs;
  expect(reader.split("/")[0]).not.toBe(verifier.split("/")[0]);
  const model = researchModels!.get(
    researchModelKey(reader, "service_offering"),
  )!;
  const request = {
    system: "s",
    input: "{}",
    schema: {} as Parameters<typeof model.complete>[0]["schema"],
    version: model.version,
    signal: signal(),
  };
  expect(await model.complete(request)).toEqual({
    text: '{"state":"unk',
    costMicros: 22,
    receipt: "gen_1",
  });
  await expect(
    model.complete({ ...request, input: "x".repeat(33_000) }),
  ).rejects.toThrow("Not sent");
  expect(http.send).toHaveBeenCalledTimes(1);
});

test("Eve invokes a registered abstention tool through the bounded Gateway adapter with scripted transport", async () => {
  const { buildGraph } = await import("../../lib/agents/graph-builder");
  configure(gateway);
  const reason = "Verify which workshop the specification refers to.";
  const wire = transport(
    reply("", {
      finishReason: { unified: "tool-calls", raw: "tool_calls" },
      content: [
        {
          type: "tool-call",
          toolCallId: "a1",
          toolName: "abstain",
          input: JSON.stringify({ reason }),
        },
      ],
    }),
  );
  const record = vi.fn();
  const model = workflowModels({
    ...wire,
    logBuilderCall: () => record,
  }).graphBuilderModel!;
  const result = await buildGraph(
    {
      goal: "Find local workshop suppliers",
      current: {
        revision: 1,
        definition: {
          id: "trial",
          schemaVersion: 1,
          name: "Trial",
          inputs: {},
          outputs: {},
          nodes: [],
          edges: [],
        },
      },
      library: [],
      catalog: new Map(),
      data: [],
      validate: () => [],
      signal: signal(),
    },
    model,
  );
  expect(result).toEqual({ status: "rejected", problems: [reason] });
  expect(wire.send).toHaveBeenCalledTimes(1);
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({ receipt: "gen_2" }),
  );
  expect(wire.sent().tools.map((t: { name: string }) => t.name)).toContain(
    "validate_workflow",
  );
  expect(wire.sent().maxOutputTokens).toBe(16000);
});
