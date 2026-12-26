import {
  Background,
  Controls,
  ReactFlow,
  Handle,
  Position,
  MarkerType,
  type Viewport,
} from "@xyflow/react";
import { useState } from "react";
import {
  ScanText,
  Network,
  FileCheck2,
  Search,
  Globe2,
  BriefcaseBusiness,
  Blocks,
  ChartNoAxesCombined,
  Building2,
  GitBranch,
  Workflow,
  ShieldCheck,
} from "lucide-react";
import {
  titles,
  ordered,
  type Step,
  type Definition,
  type Card,
} from "../lib/contracts";
import type { Run } from "../lib/store";
type TileData = {
  id?: string;
  title: string;
  tag: string;
  input?: Position;
  output?: Position;
  selected: boolean;
  info: string;
  caption: string;
  state: string;
  index: number;
  open: () => void;
};
function Tile({ data: d }: { data: TileData }) {
  const cardIcons: Record<string, typeof Building2> = {
    market: BriefcaseBusiness,
    "source-planner": Blocks,
    identity: Building2,
    enrichment: Network,
    criteria: ScanText,
    qualification: GitBranch,
    packet: FileCheck2,
    outcome: ChartNoAxesCombined,
  };
  const Icon =
    (d.id && cardIcons[d.id]) ||
    (d.tag === "Source"
      ? d.id?.startsWith("search")
        ? Search
        : Globe2
      : d.tag === "Workflow"
        ? Building2
        : d.tag === "Review"
          ? ShieldCheck
          : d.tag === "Condition"
            ? GitBranch
            : Workflow);
  return (
    <section
      className={
        "node " +
        (d.selected ? "selected " : "") +
        (d.state === "complete" ? "done" : d.state)
      }
    >
      <Handle type="target" position={d.input ?? Position.Left} />
      <div className="line top">
        <span className="num">{String(d.index + 1).padStart(2, "0")}</span>
        {d.tag}
        {d.state && (
          <span className="push status">
            <i />
            {d.state}
          </span>
        )}
      </div>
      <div className="line nodename">
        <span className="iconbox">
          <Icon size={19} />
        </span>
        {d.title}
      </div>
      <div className="line tools">
        <span className="pill">{d.info}</span>
      </div>
      <button
        className="line nodefoot nodrag"
        onClick={(e) => {
          e.stopPropagation();
          d.open();
        }}
      >
        {d.caption}
        <span className="push">→</span>
      </button>
      <Handle type="source" position={d.output ?? Position.Right} />
    </section>
  );
}
export const nodeTypes = { tile: Tile };
export function Flow({
  config: d,
  child,
  select,
  run,
  selection,
  open,
}: {
  config: Definition;
  child: boolean;
  select: (id: string) => void;
  run?: Run;
  selection: string;
  open: () => void;
}) {
  const [positions, move] = useState<Record<string, { x: number; y: number }>>(
    {},
  );
  const [views, setViews] = useState<Record<string, Viewport>>({});
  const view = child ? "child" + d.card.nodes.length : "parent";
  const c = d.card,
    chain = ordered(c);
  const nodes = child
    ? [...chain, ...c.nodes.filter((s) => !chain.includes(s))].map((n, i) => {
        const row = Math.floor(i / 3),
          col = row % 2 ? 2 - (i % 3) : i % 3;
        return {
          id: n.id,
          type: "tile",
          position: positions[n.id] ?? {
            x: col * 310,
            y: row * 224,
          },
          data: {
            index: i,
            title: titles[n.operation],
            selected: selection === n.id,
            tag: n.condition
              ? "Condition"
              : n.operation === "review.identity"
                ? "Review"
                : "Function",
            state: "v1",
            info: n.condition ? n.condition.rules.length + " rules" : n.id,
            caption: "Inspect step",
            open: () => select(n.id),
          },
        };
      })
    : [
        {
          id: "parent",
          type: "tile",
          position: positions.parent ?? { x: 0, y: 0 },
          data: {
            title: "Discover companies",
            index: 0,
            selected: true,
            state: run?.status || "Draft",
            tag: "Workflow",
            info:
              (d.market.source === "csv" ? "CSV" : "Companies House") +
              " · " +
              d.market.sic.length +
              " industries",
            caption: "Open workflow",
            open,
          },
        },
      ];
  const edges = child
    ? c.nodes.flatMap((n) =>
        Object.entries(n.exits).map(([label, target]) => ({
          id: n.id + label,
          source: n.id,
          target: target!,
          label,
          type: "smoothstep",
          hidden:
            label !== "pass" && selection !== n.id && selection !== target,
          style: { stroke: "var(--edge)" },
          labelStyle: { fill: "var(--ink)" },
          labelBgStyle: { fill: "var(--card)" },
          markerEnd: { type: MarkerType.ArrowClosed, color: "var(--edge)" },
        })),
      )
    : [];
  return (
    <>
      <div className="ordered">
        {nodes.map(({ id, data }) => (
          <button key={id} aria-pressed={data.selected} onClick={data.open}>
            <span className="micro">{data.index + 1}</span>
            {data.title}
            <small className="push">{data.state} →</small>
          </button>
        ))}
      </div>
      <ReactFlow
        key={view}
        nodeTypes={nodeTypes}
        nodes={nodes}
        edges={edges}
        nodesConnectable={false}
        deleteKeyCode={null}
        fitView={!views[view]}
        defaultViewport={views[view]}
        fitViewOptions={{ maxZoom: 1.1, padding: 0.18 }}
        minZoom={0.18}
        onMoveEnd={(_, v) => setViews((prev) => ({ ...prev, [view]: v }))}
        onNodeClick={(_, n) => select(n.id)}
        onNodeDrag={(_, n) => move((p) => ({ ...p, [n.id]: n.position }))}
      >
        <Controls showInteractive={false} />
        <Background gap={19} size={1.2} color="var(--dot)" />
      </ReactFlow>
    </>
  );
}
export function Editor({
  card,
  change,
  selection,
  select,
}: {
  card: Card;
  change: (c: Card) => void;
  selection: string;
  select: (id: string) => void;
}) {
  const n = card.nodes.find((s) => s.id === selection) ?? card.nodes[0];
  const path = ordered(card),
    i = path.indexOf(n);
  const patch = (edit: Partial<Step>) =>
    change({
      ...card,
      nodes: card.nodes.map((t) => (t === n ? { ...n, ...edit } : t)),
    });
  function rewire(chain: Step[]) {
    const steps = chain.map((s, i) =>
      i === chain.length - 1
        ? s
        : { ...s, exits: { ...s.exits, pass: chain[i + 1].id } },
    );
    change({
      ...card,
      nodes: [...steps, ...card.nodes.filter((s) => !path.includes(s))],
    });
  }
  function insert() {
    const id = "segment_" + crypto.randomUUID().slice(0, 8);
    const index = path.findIndex((s) => s.operation === "list.commitReviewed");
    path.splice(index, 0, {
      id,
      operation: "segment.filter",
      revision: 1,
      exits: {
        unknown: card.nodes.find((s) => s.operation === "review.identity")!.id,
        fail: card.nodes.find((s) => s.operation === "exit.stop")!.id,
      },
      condition: {
        mode: "all",
        rules: [{ field: "company_name", op: "present", value: "" }],
      },
    });
    rewire([...path]);
    select(id);
  }
  const condition = n.condition;
  function swap(offset: number) {
    const copy = [...path];
    [copy[i], copy[i + offset]] = [copy[i + offset], copy[i]];
    rewire(copy);
  }
  return (
    <div className="form">
      <label>
        Step
        <select value={n.id} onChange={(e) => select(e.target.value)}>
          {card.nodes.map((s, i) => (
            <option key={s.id} value={s.id}>
              {i + 1} · {titles[s.operation]}
            </option>
          ))}
        </select>
      </label>
      <div className="micro">{n.operation} · revision 1</div>
      <label>
        Operator instructions
        <textarea
          value={n.note ?? ""}
          onChange={(e) => patch({ note: e.target.value })}
        />
      </label>
      <small>
        Notes explain this step. Only typed rules change its behaviour.
      </small>
      {n.operation === "source.read" && (
        <label>
          Rows per batch
          <input
            type="number"
            min={1}
            max={100}
            value={card.limits.pageRows}
            onChange={(e) =>
              change({
                ...card,
                limits: { ...card.limits, pageRows: Number(e.target.value) },
              })
            }
          />
        </label>
      )}
      {condition && (
        <>
          <label>
            Match
            <select
              value={condition.mode}
              onChange={(e) =>
                patch({
                  condition: {
                    ...condition,
                    mode: e.target.value as "all" | "any",
                  },
                })
              }
            >
              <option>all</option>
              <option>any</option>
            </select>
          </label>
          {condition.rules.map((r, j) => {
            const edit = (k: string, value: string) =>
              patch({
                condition: {
                  ...condition,
                  rules: condition.rules.map((q, l) =>
                    l === j ? { ...q, [k]: value } : q,
                  ),
                },
              });
            return (
              <div className="surface form" key={j}>
                <select
                  aria-label="Field"
                  value={r.field}
                  onChange={(e) => edit("field", e.target.value)}
                >
                  {[
                    "company_name",
                    "registration_number",
                    "region",
                    "status",
                    "industry_code",
                  ].map((k) => (
                    <option key={k}>{k}</option>
                  ))}
                </select>
                <select
                  aria-label="Operator"
                  value={r.op}
                  onChange={(e) => edit("op", e.target.value)}
                >
                  {["present", "equals", "contains", "in", "<", ">"].map(
                    (k) => (
                      <option key={k}>{k}</option>
                    ),
                  )}
                </select>
                {r.op !== "present" && (
                  <input
                    placeholder="Compare text"
                    value={r.value}
                    onChange={(e) => edit("value", e.target.value)}
                  />
                )}
                {condition.rules.length > 1 && (
                  <button
                    onClick={() =>
                      patch({
                        condition: {
                          ...condition,
                          rules: condition.rules.filter((_, l) => l !== j),
                        },
                      })
                    }
                  >
                    Remove rule
                  </button>
                )}
              </div>
            );
          })}
          <small>
            Case-insensitive text. Use commas for membership. Missing facts go
            to review.
          </small>
          <button
            onClick={() =>
              patch({
                condition: {
                  ...condition,
                  rules: [
                    ...condition.rules,
                    { field: "region", op: "present", value: "" },
                  ],
                },
              })
            }
          >
            Add rule
          </button>
          <div className="line">
            <button disabled={!path[i - 1]?.condition} onClick={() => swap(-1)}>
              Earlier
            </button>
            <button disabled={!path[i + 1]?.condition} onClick={() => swap(1)}>
              Later
            </button>
            <button
              onClick={() => {
                rewire(path.filter((s) => s !== n));
                select(card.entry);
              }}
            >
              Remove
            </button>
          </div>
        </>
      )}
      <h4>Routes</h4>
      {Object.entries(n.exits).map(([label, id]) => (
        <button key={label} onClick={() => select(id!)}>
          {label} → {titles[card.nodes.find((t) => t.id === id)!.operation]}
        </button>
      ))}
      <button disabled={card.nodes.length >= 20} onClick={insert}>
        + Insert segment before save
      </button>
    </div>
  );
}
