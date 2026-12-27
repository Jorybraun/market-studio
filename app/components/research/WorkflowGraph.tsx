import {
  Controls,
  MarkerType,
  Position,
  useReactFlow,
  useStore,
  type Viewport,
  type XYPosition,
} from "@xyflow/react";
import { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  Globe2,
  Lock,
  Plus,
  Search,
  Sparkles,
} from "lucide-react";
import { Canvas } from "../ai-elements/canvas";
import { nodeTypes } from "../../flow";
import { activeStages, GTM_STAGE_ORDER } from "../../../lib/ingest/ops";
import {
  connectors,
  GTM_STAGE_TEMPLATES,
  searchQueries,
  type GtmStage,
  type GtmStageId,
  type Plan,
  type IngestRun,
} from "../../../lib/ingest/plan";

const cardSize = { width: 246, height: 166 };
const fit = { padding: 0.1, maxZoom: 1.08 };
const columnGap = cardSize.width + 154;
const rowGap = cardSize.height + 76;

function FitOnResize({ focus }: { focus: string }) {
  const width = useStore((state) => state.width);
  const height = useStore((state) => state.height);
  const { fitView, getEdges } = useReactFlow();
  useEffect(() => {
    if (!width || !height) return;
    if (!focus) {
      void fitView(fit);
      return;
    }
    const neighbors = getEdges().flatMap(({ source, target }) =>
      source === focus ? [target] : target === focus ? [source] : [],
    );
    void fitView({
      ...fit,
      padding: 0.04,
      nodes: [focus, ...neighbors].map((id) => ({ id })),
      minZoom: 0.86,
    });
  }, [width, height, fitView, getEdges, focus]);
  return null;
}

function clampToFrame(
  value: number,
  offset: number,
  zoom: number,
  size: number,
  card: number,
) {
  const min = (8 - offset) / zoom;
  const max = (size - 8 - offset) / zoom - card;
  return min <= max ? Math.min(max, Math.max(min, value)) : value;
}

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
    return stage.model ? "Agent · " + stage.model.split("/").pop() : "Agent";
  if (stage.kind === "gate") return "Human gate";
  return "Function";
}

export function WorkflowGraph({
  config,
  selection,
  select,
  run,
  dirty = false,
  template = false,
  drafting = false,
  onGenerate,
  onAddSource,
  onAddStage,
  offsets,
  setOffsets,
}: {
  config: Plan;
  selection: string;
  select: (s: string) => void;
  run?: IngestRun;
  dirty?: boolean;
  template?: boolean;
  drafting?: boolean;
  onGenerate?: () => void;
  onAddSource?: (kind: "search" | "website" | "search-agent") => void;
  onAddStage?: (id: GtmStageId) => void;
  offsets: Record<string, XYPosition>;
  setOffsets: (
    next: (current: Record<string, XYPosition>) => Record<string, XYPosition>,
  ) => void;
}) {
  const [drag, setDrag] = useState<Record<string, XYPosition>>({});
  const frame = useRef<HTMLDivElement>(null);
  const viewport = useRef<() => Viewport>(null);
  const menu = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const selected = strip.current?.querySelector('[aria-pressed="true"]');
    selected?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selection]);
  const { brief, sources } = config;
  const status =
    run?.status ??
    (template ? "Template" : drafting ? "Drafting" : dirty ? "Draft" : "Idle");
  const reading = run?.status === "running" || run?.status === "stepping";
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
      info:
        brief.thesis?.segment ||
        brief.question ||
        "Describe the market to investigate",
      caption: "Edit market",
    },
  ]);

  if (brief.thesis) {
    rows.push(
      [
        {
          id: "buyer",
          tag: "Hypothesis",
          title: "ICP & buyer",
          info: brief.thesis.buyer + " · " + brief.thesis.icp,
          caption: "Edit buyer",
        },
      ],
      [
        {
          id: "signal",
          tag: "Evidence test",
          title: "Signal & holds",
          info: brief.thesis.trigger,
          caption: "Edit signal",
        },
      ],
    );
  }
  const planner = byId.get("source-planner");
  if (planner)
    rows.push([
      {
        id: planner.id,
        tag:
          brief.planner === "local-rules-v1"
            ? "Local rules"
            : stageTag(planner),
        title: planner.title,
        info: planner.objective,
        caption: "Edit source planner",
      },
    ]);

  rows.push(
    sources.map((s) => ({
      id: s.id,
      tag: s.kind === "search" && s.agent ? "Search agent" : "Source",
      title:
        s.kind === "search" && s.agent
          ? s.agent.name || "Search agent"
          : connectors[s.kind].title,
      info:
        s.kind === "search"
          ? searchQueries(config, s).join(" · ") || "Add search queries"
          : s.kind === "website"
            ? s.seeds.join(" · ") || "Add website addresses"
            : "Requires separate access",
      caption:
        "Edit " +
        (s.kind === "search" && s.agent
          ? s.agent.name
          : connectors[s.kind].title.toLowerCase()),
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
        !brief.clues.length && !brief.against.length
          ? "Define supporting and contrary evidence"
          : (brief.clues.join(" · ") || "Add clues") +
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

  const linear = sources.length === 1;
  const focus =
    !linear && rows.length > 4
      ? (cards.find((c) => c.id === selection)?.id ?? sources[0].id)
      : "";
  const columns = cards.length <= 4 ? 2 : 3;
  const anchors = new Map<string, XYPosition>();
  const nodes = cards.map((c, i) => {
    const row = Math.floor(i / columns);
    const col = i % columns;
    const reversed = row % 2 === 1;
    const fallback = linear
      ? { x: (reversed ? columns - col - 1 : col) * columnGap, y: row * rowGap }
      : {
          x: (c.col - (c.cols - 1) / 2) * (cardSize.width + 60),
          y: c.row * rowGap,
        };
    anchors.set(c.id, fallback);
    const offset = offsets[c.id];
    const position = offset
      ? { x: fallback.x + offset.x, y: fallback.y + offset.y }
      : fallback;
    const input =
      !linear || col === 0
        ? Position.Top
        : reversed
          ? Position.Right
          : Position.Left;
    const output =
      !linear || col === columns - 1
        ? Position.Bottom
        : reversed
          ? Position.Left
          : Position.Right;
    const branch = run?.branches.find(
      (b) => b.run === run.id && b.source === c.id,
    );
    const compare = c.id === "qualification" || c.id === "criteria";
    const packet = c.id === "packet";
    const reviewable = !reading && run?.documents;
    const caption = branch
      ? "Inspect " + c.id
      : compare && reviewable
        ? "Compare rules"
        : packet
          ? "View findings"
          : "View config";
    const state =
      branch?.state.status ??
      (["market", "buyer", "signal", "source-planner"].includes(c.id)
        ? "Saved"
        : compare || packet
          ? reading
            ? "Pending"
            : reviewable
              ? "Review"
              : "Empty"
          : "Planned");
    return {
      id: c.id,
      type: "tile",
      position: drag[c.id] ?? position,
      // Keep dimensions and handle bounds across controlled position updates.
      ...cardSize,
      measured: cardSize,
      targetPosition: input,
      sourcePosition: output,
      data: {
        id: c.id,
        tag: c.tag,
        title: c.title,
        info: c.info,
        index: i,
        selected: selection === c.id,
        caption: run ? caption : c.caption,
        state: run ? state : status,
        open: () => select(c.id),
        input,
        output,
      },
    };
  });

  const edgeLabel = (from: string, to: string) => {
    if (from === "market") return "MarketSpec";
    if (from === "buyer") return "BuyerHypothesis";
    if (from === "signal") return "SignalTest";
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

  const canAddSource = onAddSource && sources.length < 8;
  const canAddStage = onAddStage && missingStages.length > 0;
  return (
    <div className="canvas study-canvas">
      <div className="canvas-topbar">
        <span className="canvas-pill">
          <i className={drafting || reading ? "busy" : ""} />
          {status} · {nodes.length} nodes
        </span>
        <div className="line canvas-actions">
          {run && (
            <span className="canvas-pill">
              {run.documents} saved · {sources.length}{" "}
              {sources.length === 1 ? "source" : "sources"}
            </span>
          )}
          {(canAddSource || canAddStage) && (
            <>
              <button
                type="button"
                disabled={drafting}
                popoverTarget="card-picker"
              >
                <Plus size={14} /> Add card <ChevronDown size={12} />
              </button>
              <div
                role="group"
                id="card-picker"
                className="card-picker"
                popover="auto"
                ref={menu}
                aria-label="Add card"
              >
                {canAddSource && (
                  <>
                    <small>Data sources</small>
                    {(["search-agent", "search", "website"] as const).map(
                      (kind) => (
                        <button
                          type="button"
                          key={kind}
                          onClick={() => {
                            menu.current?.hidePopover();
                            onAddSource(kind);
                          }}
                        >
                          {kind !== "website" ? (
                            <Search size={15} />
                          ) : (
                            <Globe2 size={15} />
                          )}
                          {kind === "search-agent"
                            ? "Search agent"
                            : kind === "search"
                              ? "Search"
                              : "Website"}
                        </button>
                      ),
                    )}
                  </>
                )}
                {canAddStage && (
                  <>
                    <small>Research steps</small>
                    {missingStages.map((id) => (
                      <button
                        type="button"
                        key={id}
                        onClick={() => {
                          menu.current?.hidePopover();
                          onAddStage(id);
                        }}
                      >
                        {GTM_STAGE_TEMPLATES[id].title}
                        <span className="push micro">
                          {GTM_STAGE_TEMPLATES[id].kind}
                        </span>
                      </button>
                    ))}
                  </>
                )}
              </div>
            </>
          )}
          {onGenerate && (
            <button type="button" disabled={drafting} onClick={onGenerate}>
              <Sparkles size={13} /> Generate
            </button>
          )}
        </div>
      </div>
      <div className="ordered" ref={strip}>
        {nodes.map(({ data }) => (
          <button
            key={data.id}
            aria-pressed={data.selected}
            onClick={data.open}
          >
            <span className="micro">{data.index + 1}</span>
            {data.title}
            <small>{run ? data.state : data.info}</small>
          </button>
        ))}
      </div>
      <div className="workflow-viewport" ref={frame}>
        <Canvas
          fitView={!focus}
          panOnDrag
          panOnScroll={false}
          selectionOnDrag={false}
          fitViewOptions={fit}
          key={sources.length + "-" + stages.map((s) => s.id).join(",")}
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          nodesConnectable={false}
          deleteKeyCode={null}
          autoPanOnNodeDrag={false}
          multiSelectionKeyCode={null}
          onInit={(flow) => {
            viewport.current = flow.getViewport;
          }}
          minZoom={0.18}
          onNodeClick={(_, node) => select(node.id)}
          onPaneClick={() => select("")}
          onNodesChange={(changes) => {
            const view = viewport.current?.();
            const bounds = frame.current;
            if (!view || !bounds) return;
            for (const change of changes) {
              if (change.type !== "position" || !change.position) continue;
              const position = {
                x: clampToFrame(
                  change.position.x,
                  view.x,
                  view.zoom,
                  bounds.clientWidth,
                  cardSize.width,
                ),
                y: clampToFrame(
                  change.position.y,
                  view.y,
                  view.zoom,
                  bounds.clientHeight,
                  cardSize.height,
                ),
              };
              if (change.dragging) {
                setDrag((prev) => ({ ...prev, [change.id]: position }));
              } else {
                setDrag({});
                // Keep manual offsets relative to the card's slot when a step is inserted.
                const anchor = anchors.get(change.id);
                if (!anchor) continue;
                const offset = {
                  x: position.x - anchor.x,
                  y: position.y - anchor.y,
                };
                setOffsets((prev) => ({ ...prev, [change.id]: offset }));
              }
            }
          }}
        >
          <FitOnResize focus={focus} />
          <Controls
            orientation="horizontal"
            fitViewOptions={fit}
            showInteractive={false}
          />
        </Canvas>
      </div>
      <div className="canvas-badge">
        <Lock size={12} />{" "}
        {run
          ? "Run #" + run.id + " · Read-only workflow"
          : "No searches until approved"}
      </div>
    </div>
  );
}
