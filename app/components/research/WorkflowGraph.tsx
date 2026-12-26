import {
  Background,
  Controls,
  MarkerType,
  Position,
  ReactFlow,
} from "@xyflow/react";
import { nodeTypes } from "../../flow";
import { connectors, searchQueries, type Plan } from "../../../lib/ingest/plan";

export function WorkflowGraph({
  config,
  selection,
  select,
}: {
  config: Plan;
  selection: string;
  select: (s: string) => void;
}) {
  const { brief, sources } = config;
  const cards = [
    {
      id: "market",
      tag: "Workflow",
      title: "Define market",
      info: brief.question,
    },
    ...sources.map((s) => ({
      id: s.id,
      tag: "Source",
      title: connectors[s.kind].title,
      info:
        s.kind === "search"
          ? searchQueries(config, s).join(" · ")
          : s.kind === "website"
            ? s.seeds.join(" · ")
            : "Requires separate access",
    })),
    {
      id: "criteria",
      tag: "Condition",
      title: "Check passages",
      info:
        brief.clues.join(" · ") + " / Against: " + brief.against.join(" · "),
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
    return {
      id: c.id,
      type: "tile",
      position: multi
        ? {
            x: source ? (i - 1) * 328 : center,
            y: i === 0 ? 0 : source ? 244 : i === n + 1 ? 488 : 732,
          }
        : {
            x: right ? 366 : 0,
            y: top ? (source ? (i - 1) * 236 : (n - 1) * 118) : n * 236,
          },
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
        state: "",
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
      ["market", s.id],
      [s.id, "criteria"],
    ]),
    ["criteria", "packet"],
  ].map(([source, target]) => ({
    id: source + "-" + target,
    source,
    target,
    type: "smoothstep",
    style: { stroke: "var(--edge)" },
    markerEnd: { type: MarkerType.ArrowClosed, color: "var(--edge)" },
  }));
  return (
    <div className="canvas study-canvas">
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
        nodesDraggable={false}
        deleteKeyCode={null}
        fitView
        fitViewOptions={{ maxZoom: 1.12, padding: 0.12 }}
        minZoom={0.18}
        onNodeClick={(_, node) => select(node.id)}
      >
        <Controls showInteractive={false} />
        <Background gap={19} size={1.2} color="var(--dot)" />
      </ReactFlow>
    </div>
  );
}
