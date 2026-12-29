import { skillCatalogue } from "../eve-skills";
import { defineTool } from "eve/tools";
import { z } from "zod";
import { id, operationKey } from "../../workflow/contract";
import { findGraph } from "../../workflow/graph";
import { digest } from "../../workflow/json";
import { graphProposal } from "./proposal";
import {
  validateProposal,
  type BuildRequest,
  type BuildResult,
} from "./validation";

export type StudioDraft = {
  valid?: {
    token: string;
    result: Extract<BuildResult, { status: "proposed" }>;
  };
  result?: BuildResult;
  problems?: readonly string[];
};

function bounded<T>(value: T) {
  return Buffer.byteLength(JSON.stringify(value)) <= 64_000
    ? value
    : { problem: "Too large for one inspection. Narrow the request." };
}

// No storage, provider, network, credentials, approval or execution handles.
export function studioTools(request: BuildRequest, draft: StudioDraft) {
  const { current, library, catalog, signal } = request;
  const ref = z.strictObject({ graph: id, revision: z.int().positive() });
  const contract = z.strictObject({
    operation: id,
    revision: z.int().positive(),
  });
  return {
    inspect_workflow: defineTool({
      description:
        "Inspect the editable graph or an exact saved body. Omit saved for the current draft. Use node to read just one card.",
      inputSchema: z.strictObject({
        saved: ref.optional(),
        node: id.optional(),
      }),
      execute({ saved, node }) {
        signal.throwIfAborted();
        const graph = saved ? findGraph(library, saved) : current.definition;
        if (!graph) return { problem: "Unknown saved graph revision" };
        if (node)
          return bounded(
            graph.nodes.find((n) => n.id === node) ?? {
              problem: "Unknown step",
            },
          );
        // Never include the operator's run selection in a tool result. Keep
        // the original for validation so harmless edits preserve the pin.
        if (graph.dashboard?.snapshot) {
          const view = structuredClone(graph);
          delete view.dashboard!.snapshot;
          return bounded(view);
        }
        return bounded(graph);
      },
    }),
    list_capabilities: defineTool({
      description:
        "List available operations, specialist skills, data types and reusable graph revisions. Only these resources and new drafts are available.",
      inputSchema: z.strictObject({ offset: z.int().nonnegative().default(0) }),
      execute({ offset }) {
        signal.throwIfAborted();
        return bounded({
          skills: skillCatalogue,
          operations: [...catalog.values()].map(
            ({ id, revision, title, effect }) => ({
              id,
              revision,
              title,
              effect,
            }),
          ),
          graphs: library
            .slice(offset, offset + 30)
            .map(({ definition, revision }) => ({
              graph: definition.id,
              revision,
              name: definition.name,
            })),
          data: request.data.slice(offset, offset + 30),
          next:
            Math.max(library.length, request.data.length) > offset + 30
              ? offset + 30
              : null,
        });
      },
    }),
    inspect_operations: defineTool({
      description:
        "Read up to six versioned operation contracts, default settings and ports. Actual ports depend on configuration.",
      inputSchema: z.strictObject({ steps: z.array(contract).min(1).max(6) }),
      execute({ steps }) {
        signal.throwIfAborted();
        return bounded(
          steps.map(({ operation, revision }) => {
            const o = catalog.get(operationKey(operation, revision));
            if (!o)
              return {
                operation,
                revision,
                problem: "Unknown operation revision",
              };
            return {
              operation,
              revision,
              description: o.description,
              config: z.toJSONSchema(o.config, {
                io: "input",
                unrepresentable: "any",
              }),
              defaultConfig: o.defaultConfig,
              ports: o.ports(o.config.parse(o.defaultConfig)),
              grants: o.grants,
            };
          }),
        );
      },
    }),
    validate_workflow: defineTool({
      description:
        "Check a complete proposal against the current graph, available types and pinned subgraphs. Revise by supplying a corrected proposal from the original base. Returns a draft ID for a valid preview.",
      inputSchema: graphProposal,
      execute(proposal) {
        signal.throwIfAborted();
        draft.valid = undefined;
        const { problems, preview } = validateProposal(request, proposal);
        draft.problems = problems.slice(0, 20);
        if (!preview || problems.length)
          return { valid: false, problems: draft.problems };
        const token = digest(proposal).slice(0, 16);
        draft.valid = {
          token,
          result: {
            status: "proposed",
            baseRevision: current.revision,
            proposal,
            preview,
          },
        };
        return {
          valid: true,
          draft: token,
          steps: preview.nodes.map((n) => n.id),
          outputs: preview.outputs,
          subgraphs: proposal.subgraphs.map((s) => s.id),
        };
      },
    }),
    propose_workflow: defineTool({
      description:
        "Present the most recent valid draft to the operator for inspection and finish. This never applies, saves or runs a workflow.",
      inputSchema: z.strictObject({ draft: z.string().min(1).max(64) }),
      execute(input) {
        signal.throwIfAborted();
        if (!draft.valid || input.draft !== draft.valid.token)
          return { presented: false, problem: "Validate this draft first" };
        if (draft.result) throw Error("A decision is already recorded");
        draft.result = draft.valid.result;
        return { presented: true };
      },
      endsTurn: (result) => result.presented,
    }),
    abstain: defineTool({
      description:
        "Finish without proposing a change. Give the missing evidence, permission or clarification and a next check.",
      inputSchema: z.strictObject({
        reason: z.string().trim().min(1).max(500),
      }),
      execute({ reason }) {
        signal.throwIfAborted();
        if (draft.result) throw Error("A decision is already recorded");
        draft.result = { status: "rejected", problems: [reason] };
        return { stopped: true };
      },
      endsTurn: true,
    }),
  };
}
