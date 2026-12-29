import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { applyPatch, graphChange } from "../agents/graph-builder/patch";
import { agentHandoffProblems } from "../agents/graph-builder/agent-graph";
import {
  graphDefinition,
  id,
  operationKey,
  type GraphDefinition,
} from "../workflow/contract";
import { checkGraph, loadLibrary, nodePorts } from "../workflow/graph";
import type { Server } from "../workflow-api";

const edit = z.strictObject({ draft: z.uuid(), version: z.int().positive() });
const change = z.discriminatedUnion("type", [
  ...graphChange.options,
  z.strictObject({
    type: z.literal("configureNode"),
    id,
    config: z
      .record(z.string(), z.json())
      .describe(
        "Top-level settings to replace. Omitted settings and all wires are preserved.",
      ),
  }),
]);

function apply(definition: GraphDefinition, changes: z.infer<typeof change>[]) {
  // Use the same editing semantics as the Eve preview, including removal
  // of incident edges. Apply the whole batch or none of it.
  let next = definition;
  for (const step of changes) {
    if (step.type !== "configureNode") {
      next = applyPatch(next, [step]);
      continue;
    }
    const node = next.nodes.find((n) => n.id === step.id);
    if (node?.kind !== "operation")
      throw Error("Choose an operation or agent card to configure.");
    next = applyPatch(next, [
      {
        type: "replaceNode",
        node: { ...node, config: { ...node.config, ...step.config } },
      },
    ]);
  }
  return next;
}

const result = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
});

export function registerGraphEdits(mcp: McpServer, server: Server) {
  const { storage, catalog } = server;
  const { drafts } = storage;
  const problems = async (definition: GraphDefinition) => {
    const library = await loadLibrary(definition, (ref) => storage.graph(ref));
    const validate = (body: GraphDefinition) => [
      ...checkGraph(body, library, catalog),
      ...agentHandoffProblems(body),
    ];
    return [
      ...validate(definition),
      ...library.flatMap(({ definition: body, revision }) =>
        validate(body).map((issue) => body.id + "@" + revision + ": " + issue),
      ),
    ];
  };
  const check = async (definition: GraphDefinition) => {
    const issues = await problems(definition);
    return {
      graph: definition.id,
      issueCount: issues.length,
      issues: issues.slice(0, 20),
    };
  };
  mcp.registerTool(
    "begin_graph_edit",
    {
      description:
        "Open an isolated working draft. Give graph and baseRevision, or 0 and name for a blank canvas. Each edit extends its 24-hour lifetime. Nothing runs or appears in saved graphs until save_graph_edit.",
      inputSchema: z.strictObject({
        graph: id,
        baseRevision: z.int().nonnegative(),
        name: graphDefinition.shape.name.optional(),
      }),
    },
    async ({ graph, baseRevision, name }) => {
      const latest =
        (await storage.graphs()).find((g) => g.graph === graph)?.revision ?? 0;
      if (latest !== baseRevision)
        throw Error("Choose the latest saved revision before editing.");
      const definition = baseRevision
        ? await storage.graph({ graph, revision: baseRevision })
        : graphDefinition.parse({
            schemaVersion: 1,
            id: graph,
            name: name ?? graph,
            inputs: {},
            outputs: {},
            nodes: [],
            edges: [],
          });
      if (!definition) throw Error("Unknown graph or revision");
      return result({
        ...(await check(definition)),
        baseRevision,
        ...(await drafts.begin(definition, baseRevision)),
      });
    },
  );
  mcp.registerTool(
    "edit_graph",
    {
      description:
        "Edit one card or edge, or make a small atomic batch. Use addNode, configureNode, replaceNode, removeNode, connect, disconnect, setPorts, rename or setDashboard. Incomplete drafts retain issues for repair. Use the returned version for the next edit. Never runs, saves a graph revision or grants access.",
      inputSchema: edit.extend({ changes: z.array(change).min(1).max(30) }),
    },
    async ({ draft, version, changes }) => {
      const { definition } = await drafts.read(draft, version);
      const next = apply(definition, changes);
      const checked = await check(next);
      return result({
        ...checked,
        ...(await drafts.update(draft, version, next)),
      });
    },
  );
  mcp.registerTool(
    "inspect_agent_graph",
    {
      description:
        "Inspect a draft by draft ID, or a saved graph by graph and revision. Read typed ports and directed edges. Optionally give node to see only its full editable settings and incident edges. Follow a body by its graph and revision. No run data or model calls.",
      annotations: { readOnlyHint: true },
      inputSchema: z.strictObject({
        draft: z.uuid().optional(),
        graph: id.optional(),
        revision: z.int().positive().optional(),
        node: id.optional(),
      }),
    },
    async ({ draft, graph, revision, node }) => {
      if (draft ? graph || revision : !graph || !revision)
        throw Error("Specify just a draft ID or a graph and revision.");
      const pending = draft ? await drafts.read(draft) : undefined;
      const definition =
        pending?.definition ??
        (graph && revision
          ? await storage.graph({ graph, revision })
          : undefined);
      if (!definition) throw Error("Unknown graph or revision");
      const library = await loadLibrary(definition, (ref) =>
        storage.graph(ref),
      );
      const nodes = definition.nodes
        .filter((n) => !node || node === n.id)
        .map((n) => {
          const operation =
            n.kind === "operation"
              ? catalog.get(operationKey(n.operation, n.revision))
              : undefined;
          const identity =
            n.kind === "operation"
              ? {
                  operation: n.operation,
                  revision: n.revision,
                  effect: operation?.effect,
                }
              : { body: n.body };
          const card = {
            id: n.id,
            title: n.title,
            kind: n.kind,
            ...identity,
            ...(node ? { settings: n } : {}),
          };
          try {
            return { ...card, ...nodePorts(n, library, catalog) };
          } catch {
            return {
              ...card,
              issue: "Unresolved ports. Check the card or its pinned body.",
            };
          }
        });
      if (node && !nodes.length) throw Error("Unknown node: " + node);
      return result({
        ...(pending
          ? {
              draft,
              version: pending.version,
              baseRevision: pending.baseRevision,
            }
          : { revision }),
        graph: definition.id,
        name: definition.name,
        inputs: definition.inputs,
        outputs: definition.outputs,
        nodes,
        edges: definition.edges.filter(
          (e) => !node || e.from.node === node || e.to.node === node,
        ),
      });
    },
  );
  mcp.registerTool(
    "save_graph_edit",
    {
      description:
        "Validate a draft and save the specified draft version to Studio as a graph revision. Refuses incomplete graphs and stale bases. Preserves positions of remaining cards. No run or grant.",
      inputSchema: edit,
    },
    async ({ draft, version }) => {
      const { definition, baseRevision } = await drafts.read(draft, version);
      const issues = await problems(definition);
      if (issues.length) throw Error(issues.slice(0, 20).join("\n"));
      const prior = baseRevision
        ? await storage.layout({ graph: definition.id, revision: baseRevision })
        : {};
      const keep = new Set([
        "input",
        "output",
        ...definition.nodes.map((n) => n.id),
      ]);
      const layout = Object.fromEntries(
        Object.entries(prior).filter(([name]) => keep.has(name)),
      );
      return result(
        await storage.saveGraph(definition, baseRevision, {
          draft,
          version,
          layout,
        }),
      );
    },
  );
}
