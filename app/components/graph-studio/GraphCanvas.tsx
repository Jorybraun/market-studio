"use client";
import {
  Background,
  Controls,
  Handle,
  Panel,
  Position,
  ReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from "@xyflow/react";
import {
  ArrowRight,
  Bot,
  Database,
  Repeat,
  Sigma,
  Workflow,
} from "lucide-react";
import { useMemo, useState, useSyncExternalStore } from "react";
import { nestedAgents } from "./nested-agents";
import { stepLayout } from "./step-layout";
import type {
  GraphDefinition,
  GraphEdge,
  GraphLayout,
  GraphNode,
  NodeStatus,
  TraceEvent,
} from "../../../lib/workflow/contract";
import {
  bodyOf,
  operationOf,
  portsOf,
  titleOf,
  words,
  type Context,
  type Ports,
} from "./model";

export type Mark = "added" | "removed";
export type Selection = { type: "node" | "edge"; id: string } | null;
type CardData = {
  title: string;
  kind: string;
  icon: "function" | "source" | "agent" | "graph" | "loop" | "port";
  line: string;
  ports: Ports;
  status?: NodeStatus;
  issue?: string;
  mark?: Mark;
  open?: () => void;
  boundary: boolean;
  overview?: boolean;
  agents?: ReturnType<typeof nestedAgents>;
};
type Card = Node<CardData, "card">;

const icons = {
  function: Sigma,
  source: Database,
  agent: Bot,
  graph: Workflow,
  loop: Repeat,
  port: ArrowRight,
};

export const statusLabel: Record<NodeStatus, string> = {
  planned: "Planned",
  running: "Running",
  held: "Held",
  blocked: "Blocked",
  failed: "Failed",
  complete: "Complete",
  skipped: "Not taken",
  cancelled: "Stopped",
};

export function Status({ value }: { value: NodeStatus }) {
  return (
    <span className="gs-status" data-status={value}>
      <i aria-hidden />
      {statusLabel[value]}
    </span>
  );
}

function AgentLink({ data }: { data: CardData }) {
  if (!data.agents) return null;
  const { titles, revision } = data.agents;
  const count =
    titles.length + " " + (titles.length === 1 ? "agent" : "agents");
  const text =
    (data.status ? "" : "r" + revision + " · ") + count + " · " + titles[0];
  const label =
    data.title + " · r" + revision + " · " + count + " · " + titles.join(", ");
  const content = (
    <>
      <Bot size={14} aria-hidden />
      <span>{text}</span>
    </>
  );
  if (!data.status || !data.open)
    return (
      <>
        <span className="gs-team" title={label}>
          {content}
        </span>
        {data.open && (
          <button
            className="gs-open nodrag nopan"
            aria-label={"Open latest draft of " + data.title}
            onKeyDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              data.open?.();
            }}
          >
            Open latest draft <ArrowRight size={12} aria-hidden />
          </button>
        )}
      </>
    );
  return (
    <button
      className="gs-team nodrag nopan"
      aria-label={"Open " + label}
      title={label}
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        data.open?.();
      }}
    >
      {content}
      <ArrowRight size={13} aria-hidden />
    </button>
  );
}

function CardView({ data, selected }: NodeProps<Card>) {
  const Icon = icons[data.icon];
  const { inputs, outputs } = data.ports;
  if (data.overview)
    return (
      <article
        className="gs-step"
        data-icon={data.icon}
        data-team={data.agents ? "yes" : undefined}
        data-status={data.status}
        aria-label={data.title}
      >
        <Handle type="target" position={Position.Top} id="top" />
        <Handle type="source" position={Position.Bottom} id="bottom" />
        <Handle type="source" position={Position.Right} id="fromSide" />
        <Handle type="target" position={Position.Right} id="toSide" />
        <span>
          <Icon size={19} />
        </span>
        <div>
          <small>
            {data.kind}
            {data.status && <> · {statusLabel[data.status]}</>}
          </small>
          <h3>{data.title}</h3>
          <AgentLink data={data} />
        </div>
        {data.open && !data.agents && (
          <button
            aria-label={"Open " + data.title}
            className="gs-icon gs-quiet nodrag"
            onClick={data.open}
          >
            <ArrowRight size={16} />
          </button>
        )}
      </article>
    );
  return (
    <article
      className="gs-card"
      data-status={data.status}
      data-mark={data.mark}
      data-boundary={data.boundary || undefined}
      data-selected={selected || undefined}
      aria-label={
        data.title + (data.status ? ", " + statusLabel[data.status] : "")
      }
    >
      <header>
        <span className="gs-kind">
          <Icon size={12} aria-hidden />
          {data.kind}
        </span>
        {data.mark ? (
          <span className="gs-kind">New</span>
        ) : data.status ? (
          <Status value={data.status} />
        ) : (
          data.issue && <span className="gs-kind gs-fix">Needs setup</span>
        )}
      </header>
      <h3>{data.title}</h3>
      {data.line && <p>{data.line}</p>}
      <AgentLink data={data} />
      {data.open && !data.agents && (
        <button className="gs-open nodrag" onClick={data.open}>
          Open graph <ArrowRight size={12} aria-hidden />
        </button>
      )}
      <div className="gs-ports">
        <div>
          {Object.entries(inputs).map(([name, port]) => (
            <span key={name} title={`${name}: ${port.type}`}>
              <Handle
                type="target"
                position={Position.Left}
                id={name}
                aria-label={`${data.title} input ${name}`}
              />
              {words(name)}
              {!port.required && <em> optional</em>}
            </span>
          ))}
        </div>
        <div>
          {Object.entries(outputs).map(([name, port]) => (
            <span key={name} title={`${name}: ${port.type}`}>
              {words(name)}
              <Handle
                type="source"
                position={Position.Right}
                id={name}
                aria-label={`${data.title} output ${name}`}
              />
            </span>
          ))}
        </div>
      </div>
    </article>
  );
}
const nodeTypes = { card: CardView };

function configLine(config: Record<string, unknown>): string {
  return Object.entries(config)
    .filter(([key]) => key !== "dataType")
    .map(([, v]) => v)
    .flatMap((v) => (Array.isArray(v) ? v : [v]))
    .map((v) =>
      v && typeof v === "object" ? Object.values(v).join(" ") : String(v),
    )
    .filter(Boolean)
    .join(" · ");
}

function describe(node: GraphNode, context: Context) {
  if (node.kind === "operation") {
    const operation = operationOf(node, context);
    const kinds = {
      pure: ["Function", "function"],
      read: ["Source", "source"],
      model: ["Agent", "agent"],
      write: ["Action", "source"],
    } as const;
    const [kind, icon] = kinds[operation?.effect ?? "pure"];
    return {
      kind,
      icon,
      line: node.brief || operation?.description || configLine(node.config),
    };
  }
  const name = `${bodyOf(node, context)?.name ?? node.body.graph} r${node.body.revision}`;
  if (node.kind === "loop")
    return {
      kind: "Loop",
      icon: "loop" as const,
      line: `${name}. Up to ${node.maxIterations} passes`,
    };
  if (node.kind === "foreach")
    return {
      kind: "For each",
      icon: "loop" as const,
      line: `${name}. ${node.concurrency} at a time, up to ${node.maxItems}`,
    };
  return { kind: "Subflow", icon: "graph" as const, line: name };
}

type Props = {
  definition: GraphDefinition;
  layout: GraphLayout;
  context: Context;
  issues: Record<string, string>;
  // Latest server event per node. Undefined while editing.
  events?: Record<string, TraceEvent | undefined>;
  marks: { nodes: Set<string>; added: Set<string>; removed: Set<string> };
  selected: Selection;
  locked: boolean;
  previewing: boolean;
  onReady: (flow: ReactFlowInstance<Card, Edge>) => void;
  onSelect: (selection: Selection) => void;
  onMove: (moves: GraphLayout, starting: boolean) => void;
  onConnect: (from: GraphEdge["from"], to: GraphEdge["to"]) => void;
  canConnect: (from: GraphEdge["from"], to: GraphEdge["to"]) => boolean;
  onDelete: (nodes: string[], edges: string[]) => void;
  onOpen: (node: string) => void;
};
export type Flow = ReactFlowInstance<Card, Edge>;

const ends = (c: Connection | Edge) => ({
  from: { node: c.source, port: c.sourceHandle ?? "" },
  to: { node: c.target, port: c.targetHandle ?? "" },
});

const compact = () => window.matchMedia("(max-width: 820px)").matches;
const subscribe = (update: () => void) => {
  const q = window.matchMedia("(max-width: 820px)");
  q.addEventListener("change", update);
  return () => q.removeEventListener("change", update);
};
export function GraphCanvas(props: Props) {
  const { definition, layout, context, events, marks, selected, locked } =
    props;
  const { issues, onOpen, previewing } = props;
  const [measured, setMeasured] = useState<
    Record<string, { width: number; height: number }>
  >({});
  const [dragging, setDragging] = useState(false);
  const phone = useSyncExternalStore(subscribe, compact, () => false);
  const [wiring, setWiring] = useState(false);
  const steps = useMemo(
    () =>
      locked &&
      !marks.removed.size &&
      (marks.nodes.size === definition.nodes.length ||
        definition.nodes.some(
          (n) => n.kind === "operation" && n.operation === "measure-signal",
        ))
        ? stepLayout(definition)
        : undefined,
    [locked, marks, definition],
  );

  const taken = useMemo(() => {
    const found = new Set<string>();
    if (!events) return found;
    for (const e of definition.edges) {
      const source = events[e.from.node];
      if (
        e.from.node === "input" ||
        (source?.status === "complete" && source.port === e.from.port)
      )
        found.add(e.id);
    }
    return found;
  }, [definition.edges, events]);

  const nodes = useMemo<Card[]>(() => {
    const ids = ["input", ...definition.nodes.map((n) => n.id)];
    if (Object.keys(definition.outputs).length) ids.push("output");
    return ids.map((id) => {
      const node = definition.nodes.find((n) => n.id === id);
      const about = node
        ? describe(node, context)
        : {
            kind: id === "input" ? "Starts here" : "Returns",
            icon: "port" as const,
            line: "",
          };
      const event = events?.[id];
      const arrived =
        id === "input" ||
        definition.edges.some((e) => e.to.node === id && taken.has(e.id));
      return {
        id,
        type: "card",
        position: layout[id] ?? { x: 0, y: 0 },
        measured: measured[id],
        selected: selected?.type === "node" && selected.id === id,
        draggable: !locked,
        connectable: !locked,
        deletable: !!node && !locked,
        data: {
          ...about,
          agents: node && nestedAgents(node, context),
          title: titleOf(id, definition),
          ports: portsOf(id, definition, context.ports),
          line: event?.summary || about.line,
          status: events
            ? node
              ? (event?.status ?? "planned")
              : arrived
                ? "complete"
                : "planned"
            : undefined,
          issue: issues[id],
          mark: marks.nodes.has(id) ? "added" : undefined,
          boundary: !node,
          open:
            node && node.kind !== "operation" && !previewing
              ? () => onOpen(id)
              : undefined,
        },
      };
    });
  }, [
    definition,
    layout,
    context,
    events,
    issues,
    locked,
    marks,
    measured,
    onOpen,
    previewing,
    selected,
    taken,
  ]);

  const edges = useMemo<Edge[]>(
    () =>
      definition.edges.flatMap((e) => {
        const out = portsOf(e.from.node, definition, context.ports).outputs;
        const into = portsOf(e.to.node, definition, context.ports).inputs;
        if (!out[e.from.port] || !into[e.to.port]) return [];
        return {
          id: e.id,
          type: "smoothstep",
          source: e.from.node,
          sourceHandle: e.from.port,
          target: e.to.node,
          targetHandle: e.to.port,
          selected: selected?.type === "edge" && selected.id === e.id,
          deletable: !locked,
          ariaLabel: `${titleOf(e.from.node, definition)} ${e.from.port} to ${titleOf(e.to.node, definition)} ${e.to.port}`,
          className: marks.removed.has(e.id)
            ? "gs-removed"
            : marks.added.has(e.id)
              ? "gs-added"
              : taken.has(e.id)
                ? "gs-taken"
                : undefined,
        };
      }),
    [context.ports, definition, locked, marks, selected, taken],
  );

  const overview = steps && !wiring;
  const shown = overview
    ? nodes.flatMap((n) => {
        const level = steps.positions.get(n.id);
        if (!level) return [];
        const narrow = !!level.column;
        return [
          {
            ...n,
            measured: undefined,
            style: { width: phone ? (narrow ? 162 : 244) : 340 },
            position: {
              x:
                level.column * (phone ? 174 : 370) -
                (phone && !narrow ? 122 : phone ? 81 : 170),
              y: level.row * (phone ? 53 : 106),
            },
            data: { ...n.data, overview: true },
          },
        ];
      })
    : nodes;
  const paths: Edge[] = overview
    ? [...steps.links].flatMap(([target, parents]) =>
        [...parents].map((source) => {
          const side =
            steps.positions.get(target)!.row >
            steps.positions.get(source)!.row + 1;
          return {
            id: source + "-" + target,
            source,
            target,
            type: "smoothstep",
            sourceHandle: side ? "fromSide" : "bottom",
            targetHandle: side ? "toSide" : "top",
            className: "gs-step-path",
            selectable: false,
            deletable: false,
          };
        }),
      )
    : edges;
  return (
    <ReactFlow<Card, Edge>
      key={overview ? (phone ? "small" : "steps") : "ports"}
      nodes={shown}
      edges={paths}
      nodeTypes={nodeTypes}
      onInit={props.onReady}
      fitView
      fitViewOptions={{
        padding: overview ? (phone ? 0.08 : 0.15) : 0.12,
        maxZoom: 1,
      }}
      minZoom={0.25}
      maxZoom={1.6}
      panOnScroll
      zoomOnDoubleClick={false}
      connectionRadius={28}
      deleteKeyCode={locked ? null : ["Backspace", "Delete"]}
      multiSelectionKeyCode={null}
      selectionKeyCode={null}
      onNodesChange={(list) => {
        const sizes: typeof measured = {};
        const moves: GraphLayout = {};
        let done = false;
        for (const c of list) {
          if (!overview && c.type === "dimensions" && c.dimensions)
            sizes[c.id] = c.dimensions;
          if (c.type === "position") {
            if (c.position)
              moves[c.id] = {
                x: Math.round(c.position.x),
                y: Math.round(c.position.y),
              };
            if (!c.dragging) done = true;
          }
          if (c.type === "select" && c.selected)
            props.onSelect({ type: "node", id: c.id });
        }
        if (Object.keys(sizes).length)
          setMeasured((old) => ({ ...old, ...sizes }));
        if (!locked && Object.keys(moves).length) {
          props.onMove(moves, !dragging);
          setDragging(!done);
        } else if (done) setDragging(false);
      }}
      onEdgeClick={(_, e) => props.onSelect({ type: "edge", id: e.id })}
      onPaneClick={() => props.onSelect(null)}
      onDelete={(gone) =>
        props.onDelete(
          gone.nodes.map((n) => n.id),
          gone.edges.map((e) => e.id),
        )
      }
      isValidConnection={(c) => {
        const { from, to } = ends(c);
        return props.canConnect(from, to);
      }}
      onConnect={(c) => {
        const { from, to } = ends(c);
        props.onConnect(from, to);
      }}
      onConnectEnd={(_, state) => {
        const { fromHandle: a, toHandle: b } = state;
        if (state.isValid || !a || !b || a.type === b.type) return;
        const [source, target] = a.type === "source" ? [a, b] : [b, a];
        props.onConnect(
          { node: source.nodeId, port: source.id ?? "" },
          { node: target.nodeId, port: target.id ?? "" },
        );
      }}
    >
      <Background gap={19} size={1.2} color="var(--dot)" />
      {steps && (
        <Panel
          position={events ? "bottom-left" : "top-left"}
          className="gs-diagram-switch"
        >
          <button onClick={() => setWiring(!wiring)}>
            {wiring ? "Show steps" : "Show connections"}
          </button>
        </Panel>
      )}
      <Controls showInteractive={false} position="top-right" />
    </ReactFlow>
  );
}
