import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { applyPatch, graphChange } from "../agents/graph-builder/patch";
import {
  savedAgentTeam,
  teamChanges,
} from "../agents/graph-builder/agent-graph";
import {
  graphDefinition,
  id,
  operationKey,
  type GraphDefinition,
} from "../workflow/contract";
import {
  checkGraph,
  loadLibrary,
  nodePorts,
  type Library,
} from "../workflow/graph";
import { typeSchema } from "../workflow-operations/types";
import { compareDefinitions } from "../workflow/revision-comparison";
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

// An unconnected boundary may never be inspected by an operation. Resolve
// it just as start() resolves supplied values, including nested list types.
export function checkMcpDefinition(
  server: Server,
  definition: GraphDefinition,
  library: Library,
) {
  const issues = checkGraph(definition, library, server.catalog);
  for (const side of ["inputs", "outputs"] as const) {
    for (const [name, { type }] of Object.entries(definition[side])) {
      try {
        typeSchema(type, (id, revision) => server.storage.data(id, revision));
      } catch {
        issues.push(`Graph: unresolved type "${type}" at ${side}.${name}`);
      }
    }
  }
  return issues;
}

export async function mcpGraphProblems(
  server: Server,
  definition: GraphDefinition,
) {
  const library = await loadLibrary(definition, (ref) =>
    server.storage.graph(ref),
  );
  const validate = (body: GraphDefinition) =>
    checkMcpDefinition(server, body, library);
  return [
    ...validate(definition),
    ...library.flatMap(({ definition: body, revision }) =>
      validate(body).map((issue) => body.id + "@" + revision + ": " + issue),
    ),
  ];
}

export function registerGraphEdits(
  mcp: McpServer,
  server: Server,
  preflight: (definition: GraphDefinition) => Promise<unknown>,
) {
  const { storage, catalog } = server;
  const { drafts } = storage;
  const check = async (definition: GraphDefinition) => {
    const issues = await mcpGraphProblems(server, definition);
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
        "Open an isolated draft against the latest baseRevision. Give 0 and name to start blank. Optionally copy an older definition of this graph with restoreRevision. Existing runs and revisions stay intact. Changes expire after 24 hours without an edit. No save or execution.",
      inputSchema: z.strictObject({
        graph: id,
        baseRevision: z.int().nonnegative(),
        restoreRevision: z.int().positive().optional(),
        name: graphDefinition.shape.name.optional(),
      }),
    },
    async ({ graph, baseRevision, name, restoreRevision }) => {
      const latest =
        (await storage.graphs()).find((g) => g.graph === graph)?.revision ?? 0;
      if (latest !== baseRevision)
        throw Error("Choose the latest saved revision before editing.");
      if (
        restoreRevision &&
        (restoreRevision >= baseRevision || name !== undefined)
      )
        throw Error(
          "Restore an earlier revision of this saved graph without a new name.",
        );
      const definition = baseRevision
        ? await storage.graph({
            graph,
            revision: restoreRevision ?? baseRevision,
          })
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
        ...(restoreRevision && { restoreRevision }),
        ...(await drafts.begin(definition, baseRevision)),
      });
    },
  );
  mcp.registerTool(
    "compose_agent_graph",
    {
      description:
        "Build a team in a blank draft in one versioned edit. Choose each agent, goal, tools, evidence routes and recipients. Use exact record and recordRevision pins from list_data on every input and route. Agent handoffs default to required. Set required to false on a target for optional corroboration. Keep a required primary input and require all lookup inputs. Use edit_graph for later changes. No model call, run, schema write, permission grant or saved graph revision.",
      inputSchema: edit.extend({ team: savedAgentTeam }),
    },
    async ({ draft, version, team }) => {
      const { definition } = await drafts.read(draft, version);
      if (
        definition.nodes.length ||
        definition.edges.length ||
        Object.keys(definition.inputs).length ||
        Object.keys(definition.outputs).length ||
        definition.dashboard
      )
        throw Error(
          "Choose a blank draft or use edit_graph to modify the existing workflow.",
        );
      const changes = teamChanges(
        { ...team, data: [] },
        catalog.has(operationKey("agent", 4)) ? 4 : 3,
        (id, revision) => !!storage.data(id, revision),
      );
      const next = applyPatch(definition, changes);
      const checked = await check(next);
      if (checked.issueCount) throw Error(checked.issues.join("\n"));
      return result({
        ...checked,
        ...(await drafts.update(draft, version, next)),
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
    "compare_graph_edit",
    {
      description:
        "Compare an exact draft version against its saved base before saving. Review changed cards, ports, edges, child pins, permissions, event listeners and draft preflight. No model, connector, save or run. A stale draft must be reopened.",
      annotations: { readOnlyHint: true },
      inputSchema: edit,
    },
    async ({ draft, version }) => {
      const { definition, baseRevision } = await drafts.read(draft, version);
      const graph = definition.id;
      const base = baseRevision
        ? await storage.graph({ graph, revision: baseRevision })
        : undefined;
      if (baseRevision && !base)
        throw Error("Draft base revision unavailable.");
      const children = (root: GraphDefinition) =>
        loadLibrary(root, (ref) => storage.graph(ref));
      const changes = compareDefinitions(
        base,
        definition,
        base ? await children(base) : [],
        await children(definition),
        catalog,
      );
      const checks = await preflight(definition);
      const latest = (await storage.revisions(graph))[0]?.revision ?? 0;
      return result({
        graph,
        version,
        baseRevision,
        latestRevision: latest,
        stale: latest !== baseRevision,
        changes,
        preflight: checks,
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
      const issues = await mcpGraphProblems(server, definition);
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
