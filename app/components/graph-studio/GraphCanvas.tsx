"use client";
import {
  Background,
  BaseEdge,
  type EdgeProps,
  getSmoothStepPath,
  Controls,
  Handle,
  Panel,
  Position,
  ReactFlow,
  useUpdateNodeInternals,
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
  Plus,
  Radio,
  Repeat,
  Sigma,
  Workflow,
} from "lucide-react";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { nestedAgents } from "./nested-agents";
import { toolNames } from "./AgentTools";
import { currentRecord } from "./agent-connections";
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
  eventTrigger,
  operationOf,
  nativeCard,
  teamCanvas,
  showGraphInputs,
  typeLabel,
  place,
  portsOf,
  titleOf,
  words,
  type Context,
  type Ports,
} from "./model";

export type Mark = "added" | "edited";
export type Selection = { type: "node" | "edge"; id: string } | null;
type CardData = {
  title: string;
  kind: string;
  icon: keyof typeof icons;
  line: string;
  ports: Ports;
  status?: NodeStatus;
  issue?: string;
  mark?: Mark;
  open?: () => void;
  handoffs?: Record<string, () => void>;
  boundary: boolean;
  overview?: boolean;
  agents?: ReturnType<typeof nestedAgents>;
  assignment?: {
    tools: string[];
    steps: number;
    cap: number;
    sources: string[];
  };
  types?: Record<string, string>;
  team?: boolean;
};
type Card = Node<CardData, "card">;

const icons = {
  event: Radio,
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

function CardView({ id, data, selected, width, height }: NodeProps<Card>) {
  const Icon = icons[data.icon];
  const { inputs, outputs } = data.ports;
  // Ports arrive asynchronously. React Flow measures card size, but a
  // new handle or restored port name can leave its dimensions unchanged.
  const updateHandles = useUpdateNodeInternals();
  const handles = data.overview
    ? "overview"
    : JSON.stringify([Object.keys(inputs), Object.keys(outputs)]);
  useEffect(() => {
    if (width && height) updateHandles(id);
  }, [id, handles, width, height, updateHandles]);
  if (data.overview)
    return (
      <article
        className="gs-step"
        data-icon={data.icon}
        data-team={data.agents ? "yes" : undefined}
        data-mark={data.mark}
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
            {data.mark === "edited" && " · Edited"}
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
      data-agent={data.assignment ? "true" : undefined}
      data-roster={data.team ? "true" : undefined}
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
          <span className="gs-kind">
            {data.mark === "edited" ? "Edited" : "New"}
          </span>
        ) : data.status ? (
          <Status value={data.status} />
        ) : (
          data.issue && <span className="gs-kind gs-fix">Needs setup</span>
        )}
      </header>
      <h3>{data.title}</h3>
      {data.line && <p title={data.line}>{data.line}</p>}
      {data.assignment && (
        <div className="gs-card-authority">
          <span title={data.assignment.tools.join(" · ")}>
            {data.assignment.tools.length
              ? data.assignment.tools.join(" · ")
              : "Inputs only"}
          </span>
          {data.assignment.sources.length > 0 && (
            <span
              className="gs-card-scope"
              title={data.assignment.sources.join("\n")}
            >
              {data.assignment.sources[0]}
              {data.assignment.sources.length > 1
                ? " +" + (data.assignment.sources.length - 1)
                : ""}
            </span>
          )}
          <span>
            {data.assignment.steps} steps · $
            {(data.assignment.cap / 100).toFixed(2)}
          </span>
        </div>
      )}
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
              {data.types && data.types[port.type] !== words(name) && (
                <small>{data.types[port.type]}</small>
              )}
            </span>
          ))}
        </div>
        <div>
          {Object.entries(outputs).map(([name, port]) => (
            <span key={name} title={`${name}: ${port.type}`}>
              {data.handoffs && Object.hasOwn(data.handoffs, name) ? (
                <button
                  className="gs-port-agent gs-quiet nodrag nopan"
                  title={`Send ${words(name)} to a new agent`}
                  aria-label={`Add agent after ${data.title} via ${words(name)}`}
                  onKeyDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    data.handoffs?.[name]();
                  }}
                >
                  <Plus size={12} aria-hidden /> {words(name)}
                </button>
              ) : (
                words(name)
              )}
              {data.types && data.types[port.type] !== words(name) && (
                <small>{data.types[port.type]}</small>
              )}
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

// A direct return can skip several agents. For a left-to-right layout, take
// it outside those cards instead of drawing through their typed ports.
function ReturnEdge(props: EdgeProps) {
  const {
    id,
    sourceX: x,
    sourceY: y,
    targetX: tx,
    targetY: ty,
    data,
    style,
  } = props;
  const lane = data?.lane;
  if (typeof lane !== "number" || tx - x < 90) {
    return (
      <BaseEdge id={id} path={getSmoothStepPath(props)[0]} style={style} />
    );
  }
  const offset = typeof data?.offset === "number" ? data.offset : 16;
  const left = x + offset,
    right = tx - offset;
  const first = Math.sign(lane - y) * Math.min(7, Math.abs(lane - y) / 2);
  const last = Math.sign(ty - lane) * Math.min(7, Math.abs(ty - lane) / 2);
  const path = [
    "M",
    x,
    y,
    "H",
    left - 7,
    "Q",
    left,
    y,
    left,
    y + first,
    "V",
    lane - first,
    "Q",
    left,
    lane,
    left + 7,
    lane,
    "H",
    right - 7,
    "Q",
    right,
    lane,
    right,
    lane + last,
    "V",
    ty - last,
    "Q",
    right,
    ty,
    right + 7,
    ty,
    "H",
    tx,
  ].join(" ");
  return <BaseEdge id={id} path={path} style={style} />;
}
const edgeTypes = { return: ReturnEdge };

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
    if (nativeCard(node)) {
      const c = node.config;
      const specialist = node.operation === "company-specialist";
      return {
        kind: specialist ? "Eve specialist" : "Eve agent",
        icon: "agent" as const,
        line: String(c.goal ?? node.brief),
        assignment: {
          tools: toolNames(c),
          sources:
            Array.isArray(c.tools) && c.tools.includes("read-page")
              ? Array.isArray(c.allowedPages) && c.allowedPages.length
                ? c.allowedPages.map(String)
                : Array.isArray(c.sites) && c.sites.length
                  ? c.sites.map(String)
                  : ["Any public site"]
              : [],
          steps: Number(c.maxSteps ?? (specialist ? 5 : 6)),
          cap: Number(c.spendingLimitCents ?? (specialist ? 20 : 10)),
        },
      };
    }
    if (eventTrigger(node))
      return {
        kind: "Event trigger",
        icon: "event" as const,
        line: String(node.config.event || "Choose an event"),
      };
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
  marks: {
    nodes: Set<string>;
    edited: Set<string>;
    added: Set<string>;
    removed: Set<string>;
  };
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
  onHandoff?: (from: GraphEdge["from"]) => void;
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
  const { definition, context, events, marks, selected, locked } = props;
  const { issues, onOpen, onHandoff, previewing } = props;
  const [measured, setMeasured] = useState<
    Record<string, { width: number; height: number }>
  >({});
  // A mixed workflow can place two reviewers closer than the height of
  // their typed inputs. Space only untouched automatic columns after React
  // Flow measures them. Never write a layout change just for viewing a run.
  const layout = useMemo(() => {
    const original = props.layout;
    if (!definition.nodes.some(nativeCard)) return original;
    const defaults = place(definition, {});
    const next = { ...original };
    const cursor = new Map<number, number>();
    const manual = new Set<number>();
    for (const [id, { x, y }] of Object.entries(original)) {
      if (defaults[id]?.x !== x || defaults[id]?.y !== y) manual.add(x);
    }
    for (const [id, { x, y }] of Object.entries(original).sort(
      ([, a], [, b]) => a.y - b.y,
    )) {
      if (manual.has(x)) continue;
      const top = Math.max(y, cursor.get(x) ?? y);
      if (top > y) next[id] = { x, y: top };
      const size = measured[id];
      if (size) cursor.set(x, top + Math.ceil(size.height) + 24);
    }
    return next;
  }, [definition, props.layout, measured]);
  const [dragging, setDragging] = useState(false);
  const phone = useSyncExternalStore(subscribe, compact, () => false);
  const [wiring, setWiring] = useState(false);
  const steps = useMemo(
    () =>
      locked &&
      !teamCanvas(definition) &&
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
    const team = teamCanvas(definition);
    const ids = [
      ...(showGraphInputs(definition) ? ["input"] : []),
      ...definition.nodes.map((n) => n.id),
    ];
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
      const ports = portsOf(id, definition, context.ports);
      const types =
        team || (node && (nativeCard(node) || eventTrigger(node)))
          ? Object.fromEntries(
              [
                ...Object.values(ports.inputs),
                ...Object.values(ports.outputs),
              ].map(({ type }) => [type, typeLabel(type, context)]),
            )
          : undefined;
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
          handoffs:
            !locked &&
            onHandoff &&
            node &&
            (nativeCard(node) || eventTrigger(node))
              ? Object.fromEntries(
                  Object.entries(ports.outputs).flatMap(([port, { type }]) =>
                    currentRecord(
                      definition,
                      { node: id, port },
                      "outputs",
                      type,
                    ) &&
                    !definition.edges.some(
                      ({ from }) => from.node === id && from.port === port,
                    )
                      ? [[port, () => onHandoff({ node: id, port })]]
                      : [],
                  ),
                )
              : undefined,
          agents: node && nestedAgents(node, context),
          title: titleOf(id, definition),
          ports,
          types,
          team,
          line:
            node && nativeCard(node)
              ? about.line
              : event?.summary || about.line,
          status: events
            ? node
              ? (event?.status ?? "planned")
              : arrived
                ? "complete"
                : "planned"
            : undefined,
          issue: issues[id],
          mark: marks.nodes.has(id)
            ? "added"
            : marks.edited.has(id)
              ? "edited"
              : undefined,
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
    onHandoff,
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
        const team = teamCanvas(definition);
        const start = layout[e.from.node],
          end = layout[e.to.node];
        const between =
          team && e.to.node === "output" && start && end
            ? definition.nodes.filter(
                (n) =>
                  layout[n.id]?.x > start.x + 100 &&
                  layout[n.id]?.x < end.x - 100,
              )
            : [];
        const index = Object.keys(into).indexOf(e.to.port);
        const margin = 24 + 10 * (index % 5);
        const lane = between.length
          ? start.y <= end.y
            ? Math.min(start.y, ...between.map((n) => layout[n.id].y)) - margin
            : Math.max(
                ...[e.from.node, ...between.map((n) => n.id)].map(
                  (id) => layout[id].y + (measured[id]?.height ?? 220),
                ),
              ) + margin
          : undefined;
        return {
          id: e.id,
          type: lane === undefined ? "smoothstep" : "return",
          ...(lane !== undefined && {
            data: { lane, offset: 13 + (index % 4) * 5 },
          }),
          ...(team &&
            e.from.port === "unanswered" &&
            !taken.has(e.id) && { style: { strokeDasharray: "5 4" } }),
          ...(team &&
            e.from.node !== "input" &&
            e.to.node !== "output" &&
            start &&
            end &&
            end.x - start.x > 266 + words(e.from.port).length * 7 + 14 && {
              label: words(e.from.port),
              labelStyle: { fontSize: 12, fontWeight: 550 },
              labelBgStyle: { fill: "var(--card)", stroke: "var(--line)" },
              labelBgPadding: [6, 3] as [number, number],
              labelBgBorderRadius: 5,
            }),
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
    [
      context.ports,
      definition,
      locked,
      marks,
      selected,
      taken,
      layout,
      measured,
    ],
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
      edgeTypes={edgeTypes}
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
      onEdgesChange={(list) => {
        for (const change of list)
          if (change.type === "select" && change.selected)
            props.onSelect({ type: "edge", id: change.id });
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
