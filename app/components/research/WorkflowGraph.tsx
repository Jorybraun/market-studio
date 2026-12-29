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
import { ChevronDown, Globe2, Lock, Plus, Search } from "lucide-react";
import { Canvas } from "../ai-elements/canvas";
import { nodeTypes } from "../../flow";
import {
  connectors,
  searchQueries,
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

export function WorkflowGraph({
  config,
  selection,
  select,
  run,
  dirty = false,
  drafting = false,
  onAddSource,
  offsets,
  setOffsets,
}: {
  config: Plan;
  selection: string;
  select: (s: string) => void;
  run?: IngestRun;
  dirty?: boolean;
  drafting?: boolean;
  onAddSource?: (kind: "search" | "website" | "search-agent") => void;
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
    run?.status ?? (drafting ? "Saving" : dirty ? "Draft" : "Saved");
  const reading = run?.status === "running" || run?.status === "stepping";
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
      tag: "Brief",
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
  rows.push(
    sources.map((s) => ({
      id: s.id,
      tag: s.kind === "search" && s.agent ? "Paired search" : "Source",
      title:
        s.kind === "search" && s.agent
          ? s.agent.name || "Paired search"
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

  rows.push([
    {
      id: "criteria",
      tag: "Keyword match",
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

  const cards: CardSpec[] = rows.flatMap((row, r) =>
    row.map((card, c) => ({ ...card, row: r, col: c, cols: row.length })),
  );

  const linear = sources.length === 1;
  const focus =
    !linear &&
    sources.length > 0 &&
    (rows.length > 4 || (!run && sources.some((s) => s.id === selection)))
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
    const compare = c.id === "criteria";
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
      (["market", "buyer", "signal"].includes(c.id)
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

  const edgeLabel = (from: string) => {
    if (from === "market") return "Market brief";
    if (from === "buyer") return "Buyer hypothesis";
    if (from === "signal") return "Signal criteria";
    if (from === "criteria") return "Cited passages";
    return "Saved pages";
  };

  const rawEdges: { source: string; target: string; label: string }[] = [];
  for (let r = 0; r < rows.length - 1; r++) {
    for (const from of rows[r]) {
      for (const to of rows[r + 1]) {
        rawEdges.push({
          source: from.id,
          target: to.id,
          label: edgeLabel(from.id),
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
  return (
    <div className="canvas study-canvas">
      <div className="canvas-topbar">
        <span className="canvas-pill">
          <i className={drafting || reading ? "busy" : ""} />
          Source map · {status}
        </span>
        <div className="line canvas-actions">
          {run && (
            <span className="canvas-pill">
              {run.documents} saved · {sources.length}{" "}
              {sources.length === 1 ? "source" : "sources"}
            </span>
          )}
          {canAddSource && (
            <>
              <button
                type="button"
                disabled={drafting}
                popoverTarget="card-picker"
              >
                <Plus size={14} /> Add source <ChevronDown size={12} />
              </button>
              <div
                role="group"
                id="card-picker"
                className="card-picker"
                popover="auto"
                ref={menu}
                aria-label="Add source"
              >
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
                        ? "Paired search"
                        : kind === "search"
                          ? "Search"
                          : "Website"}
                    </button>
                  ),
                )}
              </div>
            </>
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
          key={sources.map((s) => s.id).join(",")}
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
          ? "Run #" + run.id + " · Saved source map"
          : "Sources require approval"}
      </div>
    </div>
  );
}
