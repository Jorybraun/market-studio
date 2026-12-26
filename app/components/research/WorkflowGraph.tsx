import {
  Background,
  Controls,
  MarkerType,
  Position,
  ReactFlow,
} from "@xyflow/react";
import { Lock, Plus, Sparkles } from "lucide-react";
import { nodeTypes } from "../../flow";
import { connectors, searchQueries, type Plan } from "../../../lib/ingest/plan";

export function WorkflowGraph({
  config,
  selection,
  select,
  dirty = false,
  drafting = false,
  onGenerate,
  onAddSource,
  positions,
  setPositions,
}: {
  config: Plan;
  selection: string;
  select: (s: string) => void;
  dirty?: boolean;
  drafting?: boolean;
  onGenerate?: () => void;
  onAddSource?: (kind: "search" | "website") => void;
  positions: Record<string, { x: number; y: number }>;
  setPositions: (
    next: (
      current: Record<string, { x: number; y: number }>,
    ) => Record<string, { x: number; y: number }>,
  ) => void;
}) {
  const { brief, sources } = config;
  const status = drafting ? "Drafting" : dirty ? "Draft" : "Idle";
  const cards = [
    {
      id: "market",
      tag: "Workflow",
      title: "Define market",
      info: brief.question || "Describe the market to investigate",
    },
    ...sources.map((s) => ({
      id: s.id,
      tag: "Source",
      title: connectors[s.kind].title,
      info:
        s.kind === "search"
          ? searchQueries(config, s).join(" · ") || "Add search queries"
          : s.kind === "website"
            ? s.seeds.join(" · ") || "Add website addresses"
            : "Requires separate access",
    })),
    {
      id: "criteria",
      tag: "Condition",
      title: "Check passages",
      info:
        (brief.clues.join(" · ") || "Add clues") +
        " / Against: " +
        (brief.against.join(" · ") || "Add contrary evidence"),
    },
    {
      id: "packet",
      tag: "Review",
      title: "Research packet",
      info:
        brief.reviewQuestion ?? "Review quotes, contrary evidence and gaps.",
    },
  ];
  const n = sources.length;
  const nodes = cards.map((c, i) => {
    const source = i > 0 && i <= n;
    const top = i <= n;
    const multi = n > 1;
    const center = (n - 1) * 164;
    const right = source || i === n + 1;
    const fallback = multi
      ? {
          x: source ? (i - 1) * 328 : center,
          y: i === 0 ? 0 : source ? 244 : i === n + 1 ? 488 : 732,
        }
      : {
          x: right ? 366 : 0,
          y: top ? (source ? (i - 1) * 236 : (n - 1) * 118) : n * 236,
        };
    return {
      id: c.id,
      type: "tile",
      position: positions[c.id] ?? fallback,
      data: {
        ...c,
        index: i,
        selected: selection === c.id,
        caption:
          i === 0
            ? "Edit market"
            : i === n + 1
              ? "Edit criteria"
              : "Edit " + c.title.toLowerCase(),
        state: status,
        open: () => select(c.id),
        input: multi
          ? Position.Top
          : top
            ? Position.Left
            : right
              ? Position.Top
              : Position.Right,
        output: multi
          ? Position.Bottom
          : source
            ? Position.Bottom
            : top
              ? Position.Right
              : Position.Left,
      },
    };
  });
  const edges = [
    ...sources.flatMap((s) => [
      { source: "market", target: s.id, label: "MarketSpec" },
      { source: s.id, target: "criteria", label: "SavedPages" },
    ]),
    { source: "criteria", target: "packet", label: "CitedPassages" },
  ].map(({ source, target, label }) => ({
    id: source + "-" + target,
    source,
    target,
    label,
    type: "smoothstep",
    style: { stroke: "var(--edge)" },
    labelStyle: { fill: "var(--muted)", fontSize: 11, fontFamily: "monospace" },
    labelBgStyle: { fill: "var(--paper)" },
    labelBgPadding: [6, 3] as [number, number],
    markerEnd: { type: MarkerType.ArrowClosed, color: "var(--edge)" },
  }));
  const moved = Object.keys(positions).length > 0;
  return (
    <div className="canvas study-canvas">
      <div className="canvas-topbar">
        <span className="canvas-pill">
          <i className={drafting ? "busy" : ""} />
          {status} · {nodes.length} nodes
        </span>
        <div className="line wrap canvas-actions">
          {onAddSource && sources.length < 8 && (
            <>
              <button
                type="button"
                disabled={drafting}
                onClick={() => onAddSource("search")}
              >
                <Plus size={13} /> Search
              </button>
              <button
                type="button"
                disabled={drafting}
                onClick={() => onAddSource("website")}
              >
                <Plus size={13} /> Website
              </button>
            </>
          )}
          {onGenerate && (
            <button type="button" disabled={drafting} onClick={onGenerate}>
              <Sparkles size={13} /> Generate
            </button>
          )}
        </div>
      </div>
      <div className="ordered">
        {nodes.map(({ data }) => (
          <button
            key={data.id}
            aria-pressed={data.selected}
            onClick={data.open}
          >
            <span className="micro">{data.index + 1}</span>
            {data.title}
            <small>{data.info}</small>
          </button>
        ))}
      </div>
      <ReactFlow
        key={n}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        nodesConnectable={false}
        deleteKeyCode={null}
        fitView
        fitViewOptions={{ maxZoom: 1.12, padding: 0.16 }}
        minZoom={0.18}
        onNodeClick={(_, node) => select(node.id)}
        onPaneClick={() => select("")}
        onNodeDrag={(_, node) =>
          setPositions((prev) => ({ ...prev, [node.id]: node.position }))
        }
      >
        <Controls showInteractive={false} />
        <Background gap={19} size={1.2} color="var(--dot)" />
      </ReactFlow>
      <div className="canvas-badge">
        <Lock size={12} /> Local only · No searches until approved
        {moved && " · Layout adjusted"}
      </div>
    </div>
  );
}
