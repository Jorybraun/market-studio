import type { LanguageModel } from "ai";
import { studioAgent } from "./agent";
import type { StudioDraft } from "./tools";
import type { BuildRequest, BuildResult } from "./validation";

export { graphProposal, type GraphProposal } from "./proposal";
export type { BuildRequest, BuildResult, SavedGraph } from "./validation";

// A fresh budget and an isolated in-memory framework session per proposal.
// The editable graph and its pinned library carry the context across edits.
export type GraphBuilderModel = (
  signal: AbortSignal,
) => Exclude<LanguageModel, string>;

export async function buildGraph(
  request: BuildRequest,
  model: GraphBuilderModel,
): Promise<BuildResult> {
  request.signal.throwIfAborted();
  const draft: StudioDraft = {};
  const agent = studioAgent(request, model(request.signal), draft);
  try {
    const result = await agent.run(
      JSON.stringify({
        goal: request.goal,
        graph: request.current.definition.id,
        selected: request.selected ?? null,
        ...(request.runInspection && { reviewingRun: true }),
        ...(request.previous && { revising: true }),
      }),
      { signal: request.signal },
    );
    request.signal.throwIfAborted();
    if (result.status === "completed" && draft.result) return draft.result;
    return {
      status: "rejected",
      problems: draft.problems?.length
        ? draft.problems
        : [
            "No validated proposal was presented. Check the scope, connection and planning budget.",
          ],
    };
  } finally {
    await agent.close();
  }
}
