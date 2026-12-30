import { sourceReview } from "./source-review";
import { reviewMarketDraft } from "./market-review";
import {
  classificationProblems,
  industryQuery,
  industryDescription,
  lookupIndustries,
} from "./market-catalogue";
import { skillCatalogue } from "../eve-skills";
import { defineTool } from "eve/tools";
import { defineHarness } from "eve/experimental/harness";
import { applyPatch } from "./patch";
import { resultContract } from "./record-ports";
import { z } from "zod";
import { id, operationKey } from "../../workflow/contract";
import { authorable, historyOnlyGraphs } from "../../workflow/model-authority";
import { findGraph } from "../../workflow/graph";
import { digest } from "../../workflow/json";
import { graphProposal } from "./proposal";
import {
  draftGraphs,
  validateProposal,
  type BuildRequest,
  type BuildResult,
} from "./validation";

export type StudioDraft = {
  inspectedRun?: boolean;
  inspectedCapabilities?: boolean;
  inspectedPrior?: boolean;
  seenCodes?: Set<string>;
  valid?: {
    token: string;
    result: Extract<BuildResult, { status: "proposed" }>;
  };
  result?: BuildResult;
  problems?: readonly string[];
};

// A batch of tool calls can include a prewritten validation. Only count
// successful results that actually reached a subsequent model request.
export function observeInspections(request: BuildRequest, draft: StudioDraft) {
  const prior = request.previous && digest(request.previous);
  const run = request.runInspection && digest(request.runInspection);
  return defineHarness({
    async request(ctx, below) {
      const outgoing = await below();
      if (ctx.purpose === "turn") {
        for (const message of outgoing.messages) {
          if (message.role !== "tool") continue;
          for (const part of message.content) {
            if (part.type !== "tool-result" || part.isError) continue;
            if (
              part.toolName === "inspect_run" &&
              run &&
              digest(part.output) === run
            )
              draft.inspectedRun = true;
            if (
              part.toolName === "inspect_workflow" &&
              prior &&
              digest(part.output) === prior
            )
              draft.inspectedPrior = true;
            if (
              part.toolName === "list_capabilities" &&
              part.output &&
              typeof part.output === "object" &&
              "sourceAccess" in part.output &&
              request.sourceAccess &&
              digest(part.output.sourceAccess) === digest(request.sourceAccess)
            )
              draft.inspectedCapabilities = true;
            if (part.toolName === "lookup_industries") {
              const result = z
                .object({
                  matches: z.array(z.object({ code: z.string() })),
                })
                .safeParse(part.output);
              for (const match of result.data?.matches ?? [])
                (draft.seenCodes ??= new Set()).add(match.code);
            }
          }
        }
      }
      return outgoing;
    },
  });
}

function bounded<T>(value: T) {
  return Buffer.byteLength(JSON.stringify(value)) <= 64_000
    ? value
    : { problem: "Too large for one inspection. Narrow the request." };
}

// Limit discovery without changing the contracts used to inspect old pins.
export function authoringChoices({
  library,
  catalog,
}: Pick<BuildRequest, "library" | "catalog">) {
  const historyOnly = historyOnlyGraphs(library, catalog);
  return {
    operations: new Map(
      [...catalog].filter(([, operation]) => authorable(operation)),
    ),
    graphs: library.filter(
      (g) => !g.retired && !historyOnly.has(g.definition.id + "@" + g.revision),
    ),
  };
}

// No storage, provider, network, credentials, approval or execution handles.
export function studioTools(request: BuildRequest, draft: StudioDraft) {
  const { current, library, catalog, signal } = request;
  const choices = authoringChoices(request);
  const ref = z.strictObject({ graph: id, revision: z.int().positive() });
  const contract = z.strictObject({
    operation: id,
    revision: z.int().positive(),
  });
  return {
    ...(request.runInspection && {
      inspect_run: defineTool({
        description:
          "Read the operator-selected run's status, grouped routes and recorded effect counts. Item keys, source data, outputs, errors and reasons are withheld. An active run can change. No other run is available.",
        inputSchema: z.strictObject({}),
        execute() {
          signal.throwIfAborted();
          return structuredClone(request.runInspection!);
        },
      }),
    }),
    lookup_industries: defineTool({
      description: industryDescription,
      inputSchema: industryQuery,
      execute(input) {
        signal.throwIfAborted();
        return lookupIndustries(input);
      },
    }),
    inspect_workflow: defineTool({
      description:
        "Inspect the editable graph or an exact saved body. Omit saved for the current draft. Use node to read just one card. Set previous alone to inspect the prior unapplied patch on a revision.",
      inputSchema: z.strictObject({
        saved: ref.optional(),
        node: id.optional(),
        previous: z.boolean().optional(),
      }),
      execute({ saved, node, previous }) {
        signal.throwIfAborted();
        if (previous) {
          if (saved || node || !request.previous)
            return { problem: "Use previous alone when revising a proposal." };
          return structuredClone(request.previous);
        }
        const graph = saved
          ? findGraph(library, saved)
          : node && request.previous
            ? applyPatch(current.definition, request.previous.changes)
            : current.definition;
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
        "Inspect installed operations, sourceAccess (configured adapters only), specialist skills, data types and reusable workspace graph revisions. Large catalogues list schema summaries. Pass record with id and revision to inspect its exact fields. Use next as offset on the same query for more.",
      inputSchema: z.strictObject({
        offset: z.int().nonnegative().default(0),
        record: z.strictObject({ id, revision: z.int().positive() }).optional(),
      }),
      execute({ offset, record }) {
        signal.throwIfAborted();
        if (record) {
          const saved = request.data.find(
            (d) =>
              d.definition.id === record.id && d.revision === record.revision,
          );
          if (!saved) return { problem: "Unknown saved record revision." };
          // Twelve fields fit even with the maximum descriptions and JSON escaping.
          const { fields, ...schema } = saved.definition;
          const page = fields.slice(offset, offset + 12);
          const end = offset + page.length;
          return bounded({
            revision: saved.revision,
            definition: { ...schema, fields: page },
            fieldCount: fields.length,
            offset,
            next: end < fields.length ? end : null,
          });
        }
        const { graphs, operations } = choices;
        const catalogue = {
          sourceAccess: request.sourceAccess,
          skills: skillCatalogue,
          models: request.models ?? { specialists: [] },
          operations: [...operations.values()].map(
            ({ id, revision, title, effect }) => ({
              id,
              revision,
              title,
              effect,
            }),
          ),
          graphs: graphs
            .slice(offset, offset + 30)
            .map(({ definition, revision }) => ({
              graph: definition.id,
              revision,
              name: definition.name,
            })),
          next:
            Math.max(graphs.length, request.data.length) > offset + 30
              ? offset + 30
              : null,
        };
        const data = request.data.slice(offset, offset + 30);
        const full = bounded({ ...catalogue, data });
        if (!("problem" in full)) return full;
        // Preserve all IDs on the page. Incrementing offset to shrink a
        // response would make the oldest revisions unreachable.
        return bounded({
          ...catalogue,
          data: data.map(({ definition, revision }) => ({
            revision,
            definition: {
              id: definition.id,
              name: definition.name,
              fieldCount: definition.fields.length,
            },
          })),
          schemaSummaries: true,
          nextCheck:
            "Inspect a record with list_capabilities and its exact id and revision.",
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
            const o = choices.operations.get(operationKey(operation, revision));
            if (!o)
              return {
                operation,
                revision,
                problem: "Operation revision unavailable for authoring",
              };
            return {
              operation,
              revision,
              description: o.description,
              ...((operation === "agent" || operation === "function") && {
                resultContract,
              }),
              config: z.toJSONSchema(o.config, {
                io: "input",
                unrepresentable: "any",
              }),
              // Manual editor examples are not the operator's research scope.
              ...(["define-market", "define-sources", "tool"].includes(
                operation,
              )
                ? {
                    configuration:
                      "Choose from the brief, lookup_industries and list_capabilities.",
                  }
                : { defaultConfig: o.defaultConfig }),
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
      execute(candidate) {
        signal.throwIfAborted();
        draft.valid = undefined;
        if (
          !request.runInspection &&
          request.sourceAccess &&
          !draft.inspectedCapabilities
        ) {
          draft.problems = [
            "Read list_capabilities and consider the installed sources and operations before validating.",
          ];
          return { valid: false, problems: draft.problems };
        }
        if (request.runInspection && !draft.inspectedRun) {
          draft.problems = [
            "Read inspect_run and consider the recorded routes before proposing an edit.",
          ];
          return { valid: false, problems: draft.problems };
        }
        if (request.previous && !draft.inspectedPrior) {
          draft.problems = [
            "Read the prior draft with inspect_workflow and previous true before revising.",
          ];
          return { valid: false, problems: draft.problems };
        }
        const {
          proposal,
          problems,
          preview,
          graphs,
          library: combined,
        } = validateProposal(request, candidate);
        const original = draftGraphs(current.definition, library);
        const review =
          preview && !problems.length && request.sourceAccess
            ? sourceReview(graphs, request.sourceAccess, original)
            : undefined;
        if (preview && !problems.length)
          problems.push(
            ...(review?.problems ?? []),
            ...classificationProblems(
              original,
              graphs,
              proposal.assumptions,
              draft.seenCodes ?? new Set(),
            ),
          );
        draft.problems = problems.slice(0, 20);
        if (!preview || problems.length)
          return { valid: false, problems: draft.problems };
        const token = digest(proposal).slice(0, 16);
        const marketReview = reviewMarketDraft(
          preview,
          combined,
          catalog,
          review?.sources,
        );
        draft.valid = {
          token,
          result: {
            status: "proposed",
            baseRevision: current.revision,
            proposal,
            preview,
            ...(marketReview && { marketReview }),
          },
        };
        return {
          valid: true,
          draft: token,
          ...(marketReview && { marketOmissions: marketReview.omissions }),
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
