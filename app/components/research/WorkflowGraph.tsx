import {
  Background,
  Controls,
  MarkerType,
  Position,
  ReactFlow,
} from "@xyflow/react";
import { Lock, Plus, Sparkles } from "lucide-react";
import { nodeTypes } from "../../flow";
import { activeStages, GTM_STAGE_ORDER } from "../../../lib/ingest/ops";
import {
  connectors,
  GTM_STAGE_TEMPLATES,
  searchQueries,
  type GtmStage,
  type GtmStageId,
  type Plan,
} from "../../../lib/ingest/plan";

type CardSpec = {
  id: string;
  tag: string;
  title: string;
  info: string;
  caption: string;
  row: number;
  col: number;
  cols: number;
};

function stageTag(stage: GtmStage) {
  if (stage.kind === "agent")
    return "Agent · " + (stage.model?.split("/").pop() || "gateway");
  if (stage.kind === "gate") return "Human gate";
  return "Function";
}

export function WorkflowGraph({
  config,
  selection,
  select,
  dirty = false,
  drafting = false,
  onGenerate,
  onAddSource,
  onAddStage,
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
  onAddStage?: (id: GtmStageId) => void;
  positions: Record<string, { x: number; y: number }>;
  setPositions: (
    next: (
      current: Record<string, { x: number; y: number }>,
    ) => Record<string, { x: number; y: number }>,
  ) => void;
}) {
  const { brief, sources } = config;
  const status = drafting ? "Drafting" : dirty ? "Draft" : "Idle";
  const stages = activeStages(config);
  const byId = new Map(stages.map((s) => [s.id, s]));
  const missingStages = GTM_STAGE_ORDER.filter((id) => !byId.has(id));

  const rows: {
    id: string;
    tag: string;
    title: string;
    info: string;
    caption: string;
  }[][] = [];

  rows.push([
    {
      id: "market",
      tag:
        brief.planner === "vercel-ai-gateway" && brief.plannerModel
          ? "Agent · " + brief.plannerModel.split("/").pop()
          : "Workflow",
      title: "Define market",
      info: brief.question || "Describe the market to investigate",
      caption: "Edit market",
    },
  ]);

  const planner = byId.get("source-planner");
  if (planner)
    rows.push([
      {
        id: planner.id,
        tag: stageTag(planner),
        title: planner.title,
        info: planner.objective,
        caption: "Edit source planner",
      },
    ]);

  rows.push(
    sources.map((s) => ({
      id: s.id,
      tag: "Source",
      title: connectors[s.kind].title,
      info:
        s.kind === "search"
          ? searchQueries(config, s).join(" · ") || "Add search queries"
          : s.kind === "website"
            ? s.seeds.join(" · ") || "Add website addresses"
            : "Requires separate access",
      caption: "Edit " + connectors[s.kind].title.toLowerCase(),
    })),
  );

  const identity = byId.get("identity");
  if (identity)
    rows.push([
      {
        id: identity.id,
        tag: stageTag(identity),
        title: identity.title,
        info: identity.objective,
        caption: "Edit identity & cohort",
      },
    ]);

  const enrichment = byId.get("enrichment");
  if (enrichment)
    rows.push([
      {
        id: enrichment.id,
        tag: stageTag(enrichment),
        title: enrichment.title,
        info: enrichment.objective,
        caption: "Edit enrichment",
      },
    ]);

  rows.push([
    {
      id: "criteria",
      tag: "Condition",
      title: "Check passages",
      info:
        (brief.clues.join(" · ") || "Add clues") +
        " / Against: " +
        (brief.against.join(" · ") || "Add contrary evidence"),
      caption: "Edit criteria",
    },
  ]);

  const qualification = byId.get("qualification");
  if (qualification)
    rows.push([
      {
        id: qualification.id,
        tag: stageTag(qualification),
        title: qualification.title,
        info: qualification.objective,
        caption: "Edit qualification rule",
      },
    ]);

  rows.push([
    {
      id: "packet",
      tag: "Review",
      title: "Research packet",
      info:
        brief.reviewQuestion ?? "Review quotes, contrary evidence and gaps.",
      caption: "Edit research packet",
    },
  ]);

  const outcome = byId.get("outcome");
  if (outcome)
    rows.push([
      {
        id: outcome.id,
        tag: stageTag(outcome),
        title: outcome.title,
        info: outcome.objective,
        caption: "Edit outcome evaluation",
      },
    ]);

  const cards: CardSpec[] = rows.flatMap((row, r) =>
    row.map((card, c) => ({ ...card, row: r, col: c, cols: row.length })),
  );

  const compact = stages.length === 0 && sources.length === 1;
  const maxCols = Math.max(...rows.map((r) => r.length), 1);
  const center = ((maxCols - 1) * 328) / 2;

  const nodes = cards.map((c, i) => {
    const fallback = compact
      ? {
          x: i === 1 || i === 2 ? 366 : 0,
          y: i < 2 ? 0 : 236,
        }
      : {
          x: c.cols > 1 ? c.col * 328 : center,
          y: c.row * 236,
        };
    return {
      id: c.id,
      type: "tile",
      position: positions[c.id] ?? fallback,
      data: {
        id: c.id,
        tag: c.tag,
        title: c.title,
        info: c.info,
        index: i,
        selected: selection === c.id,
        caption: c.caption,
        state: status,
        open: () => select(c.id),
        input: compact
          ? i < 2
            ? Position.Left
            : i === 2
              ? Position.Top
              : Position.Right
          : Position.Top,
        output: compact
          ? i === 0
            ? Position.Right
            : i === 1
              ? Position.Bottom
              : Position.Left
          : Position.Bottom,
      },
    };
  });

  const edgeLabel = (from: string, to: string) => {
    if (from === "market") return "MarketSpec";
    if (from === "source-planner") return "SourcePlan";
    if (from === "identity") return "FrozenCohort";
    if (from === "enrichment") return "CohortEnrichment";
    if (from === "criteria") return "CitedPassages";
    if (from === "qualification") return "RuleComparison";
    if (from === "packet") return "ReviewedPacket";
    if (to === "identity" || to === "enrichment" || to === "criteria")
      return "SavedPages";
    return "Handoff";
  };

  const rawEdges: { source: string; target: string; label: string }[] = [];
  for (let r = 0; r < rows.length - 1; r++) {
    for (const from of rows[r]) {
      for (const to of rows[r + 1]) {
        rawEdges.push({
          source: from.id,
          target: to.id,
          label: edgeLabel(from.id, to.id),
        });
      }
    }
  }

  const edges = rawEdges.map(({ source, target, label }) => ({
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
          {onAddStage &&
            missingStages.map((id) => (
              <button
                key={id}
                type="button"
                disabled={drafting}
                onClick={() => onAddStage(id)}
              >
                <Plus size={13} /> {GTM_STAGE_TEMPLATES[id].title}
              </button>
            ))}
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
        key={sources.length + "-" + stages.map((s) => s.id).join(",")}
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
