import { simulateStreamingMiddleware, wrapLanguageModel } from "ai";
import { defineAgent } from "eve";
import { createAgent, type AgentConfig } from "eve/experimental/agent";
import type { mountSkills } from "../eve-skills";
import { defineHarness, createMaxStepsHarness } from "eve/experimental/harness";
import type { OperationContext } from "../../workflow/contract";
import { digest, toJson } from "../../workflow/json";
import type { AgentModel } from "../../workflow-operations/agent";
import { reserveSpend, settleSpend, SpendExceeded } from "../../spend";
import { requireCompleteResponse } from "./eve";
import { gatewayReceipt, requireWithinLimits } from "./limits";

type Turn = {
  context: OperationContext;
  adapter: AgentModel;
  instructions: string;
  input: unknown;
  tools: NonNullable<AgentConfig["tools"]>;
  // Tool reads and answers must be separate turns. Stops a simultaneous
  // answer from citing an unread document, and bounds requests by maxSteps.
  // Binds the tool views without sending them in the initial model prompt.
  viewDigest?: string;
  // Study auditors consume the normalized action beside the native receipt.
  studyAction?: (name: string, args: unknown) => unknown;
  toolSignal?: AbortSignal;
  procedures?: ReturnType<typeof mountSkills>;
  maxSteps: number;
  spendingLimitCents: number;
};

export const eveVersion = "eve@1.30.0";

/** The workflow records model outputs, including native tool calls. Eve owns
 * tool dispatch, feedback and termination. A replay runs those same tools on
 * their bounded inputs, with no provider calls or new spend reservations. */
export async function runJournaledEve(turn: Turn) {
  const { context, adapter, instructions, tools, maxSteps } = turn;
  const model = adapter.languageModel?.();
  if (!model || model.specificationVersion !== "v4")
    throw Error("No native Eve model for this specialist");
  const { version } = adapter;
  const limit = turn.spendingLimitCents * 10_000;
  let spent = 0;
  let steps = 0;
  let stopped: string | undefined;
  let blocked: "budget" | "input limit" | undefined;
  let failure: unknown;
  const controller = new AbortController();
  const signal = AbortSignal.any([
    context.signal,
    controller.signal,
    ...(turn.toolSignal ? [turn.toolSignal] : []),
  ]);
  const input = JSON.stringify(turn.input);
  // Session IDs, timestamps and generated call IDs are framework metadata.
  // Bind effects to the actual input, predecessor receipts and pinned contract.
  let chain = digest({
    eveVersion,
    version,
    instructions,
    input,
    tools: Object.keys(tools),
    viewDigest: turn.viewDigest,
    limit,
    maxSteps,
  });
  const agent = createAgent({
    ...defineAgent({
      defaultTools: false,
      modelContextWindowTokens: 128_000,
      experimental: {
        harness: turn.procedures
          ? defineHarness({
              use: [turn.procedures.observer, createMaxStepsHarness(maxSteps)],
            })
          : createMaxStepsHarness(maxSteps),
        eagerToolExecution: false,
      },
      limits: {
        sessionTimeoutMs: Math.min(600_000, version.timeoutMs * maxSteps),
      },
      model: wrapLanguageModel({
        model,
        middleware: [
          simulateStreamingMiddleware(),
          {
            specificationVersion: "v4",
            async transformParams({ params }) {
              signal.throwIfAborted();
              return {
                ...params,
                maxOutputTokens: version.maxOutputTokens,
                providerOptions: {
                  ...params.providerOptions,
                  gateway: {
                    only: [version.model.split("/")[0]],
                    sessionAffinity: false,
                  },
                },
              };
            },
            async wrapGenerate({ params, model }) {
              signal.throwIfAborted();
              let reserve: number;
              try {
                if (steps >= maxSteps) throw Error("Step limit");
                const request = JSON.stringify({
                  prompt: params.prompt,
                  tools: params.tools,
                });
                if (Buffer.byteLength(request) > version.maxInputBytes)
                  blocked = "input limit";
                reserve = requireWithinLimits({
                  input: request,
                  price: version.price,
                  maxInputBytes: version.maxInputBytes,
                  maxOutputTokens: version.maxOutputTokens,
                  maxCostMicros: limit - spent,
                });
              } catch {
                if (steps < maxSteps) blocked ??= "budget";
                stopped =
                  steps >= maxSteps
                    ? "Step limit reached"
                    : "Input or spending limit reached";
                controller.abort();
                throw Error(stopped);
              }
              try {
                const saved = await context.effect(
                  {
                    key: (turn.studyAction ? "study:" : "eve:model:") + ++steps,
                    grant: "model.call",
                    maxCostMicros: reserve,
                    input: {
                      chain,
                      model: version.model,
                      results: digest(
                        params.prompt.filter((m) => m.role === "tool"),
                      ),
                    },
                  },
                  async (effectSignal) => {
                    const timeout = AbortSignal.timeout(version.timeoutMs);
                    const abortSignal = AbortSignal.any([
                      effectSignal,
                      ...(params.abortSignal ? [params.abortSignal] : []),
                      signal,
                      timeout,
                    ]);
                    let reservation: number;
                    try {
                      reservation = await reserveSpend(reserve);
                    } catch (error) {
                      if (!(error instanceof SpendExceeded)) throw error;
                      return {
                        value: { response: null, cost: 0 },
                        costMicros: 0,
                        receipt: {
                          id: "spend-cap",
                          model: version.model,
                          framework: eveVersion,
                        },
                      };
                    }
                    let cost = 0;
                    let receipt = "not dispatched";
                    try {
                      abortSignal.throwIfAborted();
                      cost = reserve;
                      receipt = "unknown";
                      const result = await model.doGenerate({
                        ...params,
                        abortSignal,
                      });
                      const bill = gatewayReceipt(result.providerMetadata);
                      receipt = bill.receipt;
                      cost = bill.costMicros ?? reserve;
                      const response = toJson({
                        content: result.content.filter(
                          (p) => p.type === "text" || p.type === "tool-call",
                        ),
                        finishReason: result.finishReason,
                        usage: result.usage,
                        warnings: [],
                      });
                      let audit;
                      if (turn.studyAction) {
                        const calls = result.content.filter(
                          (p) => p.type === "tool-call",
                        );
                        let action: unknown = null;
                        // Never infer a choice from generated prose. Invalid calls
                        // remain in the journal but cannot attest a decision.
                        try {
                          requireCompleteResponse(result.finishReason.unified);
                          if (calls.length === 1)
                            action = turn.studyAction(
                              calls[0].toolName,
                              JSON.parse(calls[0].input),
                            );
                        } catch {
                          action = null;
                        }
                        audit = {
                          text: JSON.stringify(action),
                          costMicros: bill.costMicros,
                        };
                      }
                      return {
                        value: { response, cost, ...audit },
                        costMicros: bill.costMicros,
                        receipt: {
                          id: receipt,
                          model: version.model,
                          framework: eveVersion,
                        },
                      };
                    } finally {
                      await settleSpend(
                        reservation,
                        cost,
                        version.model,
                        receipt,
                      );
                    }
                  },
                );
                chain = digest([chain, saved]);
                spent += saved.cost;
                if (
                  turn.studyAction &&
                  "text" in saved &&
                  saved.text === "null"
                ) {
                  stopped = "Invalid study action";
                  throw Error(stopped);
                }
                if (saved.response === null) {
                  blocked = "budget";
                  stopped = "Workspace spending limit reached";
                  throw Error(stopped);
                }
                if (spent > limit) {
                  blocked = "budget";
                  stopped = "Spending limit reached";
                  controller.abort();
                  throw Error(stopped);
                }
                const response = saved.response as unknown as Awaited<
                  ReturnType<typeof model.doGenerate>
                >;
                try {
                  requireCompleteResponse(response.finishReason.unified);
                } catch {
                  stopped = "Incomplete model response";
                  throw Error(stopped);
                }
                if (
                  response.content.filter((p) => p.type === "tool-call")
                    .length > 1
                ) {
                  stopped = "Choose one tool at a time";
                  throw Error(stopped);
                }
                return response;
              } catch (error) {
                if (!stopped) failure = error;
                controller.abort();
                throw error;
              }
            },
          },
        ],
      }),
    }),
    instructions,
    tools,
    ...(turn.procedures && { skills: turn.procedures.skills }),
  });
  try {
    const result = await agent.run(input, { signal });
    if (result.status !== "completed" && !stopped)
      stopped = "Specialist could not complete the turn";
  } catch (error) {
    if (!stopped && !failure && !turn.toolSignal?.aborted) throw error;
  } finally {
    await agent.close();
  }
  context.signal.throwIfAborted();
  turn.toolSignal?.throwIfAborted();
  if (failure) throw failure;
  return { steps, spent, stopped, blocked };
}
