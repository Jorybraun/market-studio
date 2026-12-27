"use client";
import { useEffect, useRef, useState } from "react";
import { Controls, MarkerType, type Connection } from "@xyflow/react";
import { Layers, Play, Plus, Sun, Moon } from "lucide-react";
import { Canvas } from "./components/ai-elements/canvas";
import {
  GraphCard,
  Settings,
  EveEdit,
  Trace,
  icons,
  describeCard,
} from "./components/research/GraphCards";
import { api, download } from "./client";
import {
  compile,
  connect,
  example,
  labels,
  newCard,
  ports,
  type Card,
  type Draft,
  type Catalog,
  type Graph,
  type Version,
  type Snapshot,
  type Cursor,
  type Port,
} from "../lib/ingest/graph";
import "./workflow.css";
const nodes = { operation: GraphCard };
const call = <T,>(op: string, data: object = {}) =>
  api<T>(op, data, "/api/workflow");
function issue(g: Graph) {
  try {
    compile(g);
    return "";
  } catch (e) {
    return (e as Error).message;
  }
}
function fresh(d: Draft, catalog: Catalog) {
  const names = new Set(catalog.versions.map((v) => v.name));
  let name = d.graph.name;
  for (let i = 2; names.has(name); i++) name = d.graph.name + " " + i;
  return { ...d, graph: { ...d.graph, name } };
}
export default function Home() {
  const [catalog, setCatalog] = useState<Catalog>({
    versions: [],
    runs: [],
    lists: [],
    jev: false,
  });
  const [draft, setDraft] = useState<Draft>(example);
  const [base, setBase] = useState<Version>();
  const [selected, select] = useState("input");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [run, setRun] = useState<Snapshot>();
  const [dark, setDark] = useState(false);
  const [retry, setRetry] = useState(0);
  const nonce = useRef<string | null>(null);
  const { graph: g, layout } = draft;
  const c = g.cards.find((c) => c.id === selected) ?? g.cards[0];
  const invalid = issue(g);
  const dirty = base !== draft;
  const locked = !!run || busy;
  const active = run?.rows.some((r) =>
    ["ready", "calling", "approved"].includes(r.status),
  );
  useEffect(() => {
    let cancelled = false;
    call<Catalog>("catalog")
      .then((next) => {
        if (cancelled) return;
        setDark(localStorage.getItem("studio-theme") === "dark");
        setCatalog(next);
        setDraft((d) => fresh(d, next));
        const params = new URLSearchParams(location.search);
        const list = next.lists.find(
          (l) =>
            l.run === Number(params.get("run")) &&
            l.epoch === Number(params.get("epoch")),
        );
        if (params.has("run") && !list)
          setError(
            "That employer list is unavailable. This is the fictional example.",
          );
        if (list)
          setDraft((d) => {
            const input: Card = {
              id: "input",
              kind: "source",
              title: "Saved employers",
              input: { type: "list", run: list.run, epoch: list.epoch },
            };
            return {
              ...d,
              graph: { ...d.graph, cards: [input, ...d.graph.cards.slice(1)] },
            };
          });
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    if (!run || !active || busy) return;
    let cancelled = false;
    const timer = setTimeout(
      () =>
        call<Snapshot>("snapshot", { id: run.id })
          .then((s) => {
            if (!cancelled) setRun(s);
          })
          .catch((e) => {
            if (!cancelled) setError(e.message);
          }),
      450,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [run, active, busy, retry]);
  async function task(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function load(d: Draft, v?: Version, s?: Snapshot) {
    setDraft(v ? d : fresh(d, catalog));
    setBase(v);
    setRun(s);
    select(d.graph.cards[0].id);
    nonce.current = null;
  }
  function open(value: string) {
    if (dirty && base !== undefined && !confirm("Discard unsaved edits?"))
      return;
    if (value === "example") return load(example());
    if (value === "new") {
      const card = newCard("source", "input");
      return load({
        graph: { name: "New workflow", schema: 1, cards: [card], edges: [] },
        layout: { input: { x: 0, y: 0 } },
      });
    }
    void task(async () => {
      const id = Number(value.slice(1));
      const s = value.startsWith("r")
        ? await call<Snapshot>("snapshot", { id })
        : undefined;
      const v = await call<Version>("version", { id: s?.version ?? id });
      load(v, v, s);
    });
  }
  function save(start: boolean) {
    void task(async () => {
      let v = base;
      if (!v || dirty) {
        v = await call<Version>("save", {
          graph: g,
          layout,
          expected: v?.graph.name === g.name.trim() ? v.revision : 0,
        });
        setBase(v);
        setDraft(v);
        nonce.current = null;
      }
      if (start) {
        nonce.current ??= crypto.randomUUID();
        const s = await call<Snapshot>("start", {
          version: v.id,
          nonce: nonce.current,
        });
        setRun(s);
        nonce.current = null;
      }
      setCatalog(await call<Catalog>("catalog"));
    });
  }
  function edit(graph: Graph) {
    if (!locked) setDraft({ ...draft, graph });
  }
  function link(from: string, port: Port, to: string) {
    if (!to) {
      edit({
        ...g,
        edges: g.edges.filter((e) => e.from !== from || e.port !== port),
      });
      return;
    }
    edit(connect(g, { from, port, to }));
  }
  function add(kind: Card["kind"]) {
    const id = "c" + crypto.randomUUID().slice(0, 12);
    const card = newCard(kind, id);
    const parent = layout[c.id];
    const pos = { x: parent.x + 305, y: parent.y };
    while (
      Object.values(layout).some(
        (p) => Math.abs(p.x - pos.x) < 235 && Math.abs(p.y - pos.y) < 195,
      )
    )
      pos.y += 225;
    const free = ports[c.kind].find(
      (p) => !g.edges.some((e) => e.from === c.id && e.port === p),
    );
    const graph = { ...g, cards: [...g.cards, card] };
    setDraft({
      graph: free ? connect(graph, { from: c.id, port: free, to: id }) : graph,
      layout: { ...layout, [id]: pos },
    });
    select(id);
  }
  function remove() {
    edit({
      ...g,
      cards: g.cards.filter((item) => item.id !== c.id),
      edges: g.edges.filter((e) => e.from !== c.id && e.to !== c.id),
    });
    select(g.cards.find((item) => item.kind === "source")!.id);
  }
  function resolve(row: Cursor, choice: string) {
    void task(async () =>
      setRun(
        await call<Snapshot>("resolve", {
          id: run!.id,
          node: row.node,
          position: row.position,
          choice,
        }),
      ),
    );
  }
  function wire({ source, sourceHandle, target }: Connection) {
    if (sourceHandle && source !== target)
      link(source, sourceHandle as Port, target);
  }
  const source = g.cards.find((x) => x.kind === "source")!;
  const counts = new Map<string, Set<number>>();
  for (const e of run?.events ?? []) {
    const positions = counts.get(e.node) ?? new Set<number>();
    positions.add(e.position);
    counts.set(e.node, positions);
  }
  return (
    <main className="flow-editor" data-theme={dark ? "dark" : "light"}>
      <header className="line wrap mast">
        <span className="brand">
          <Layers size={17} />
        </span>
        <strong>Market Studio</strong>
        {catalog.savedRun && (
          <a href={"/ingest?run=" + catalog.savedRun}>
            <strong>Saved research · Run #{catalog.savedRun}</strong>
          </a>
        )}
        <a href="/ingest?new">Research with Eve</a>
        <a href="/ingest?watch=research">Signal watch</a>
        <a href="/research">Demo · fictional data</a>
        <a href="/ingest?watch=sandbox">Sandbox</a>
        <select
          className="push"
          aria-label="Workflow history"
          disabled={busy}
          value={run ? "r" + run.id : base ? "v" + base.id : ""}
          onChange={(e) => open(e.target.value)}
        >
          <option disabled value="">
            Workflows & runs
          </option>
          <option value="new">New workflow</option>
          <option value="example">Load example</option>
          <optgroup label="Saved workflows">
            {catalog.versions.map((v) => (
              <option key={v.id} value={"v" + v.id}>
                {v.name} · v{v.revision}
              </option>
            ))}
          </optgroup>
          <optgroup label="Run history">
            {catalog.runs.map((r) => (
              <option key={r.id} value={"r" + r.id}>
                Run {r.id} · {r.name} · v{r.revision}
              </option>
            ))}
          </optgroup>
        </select>
        <button
          aria-label="Change theme"
          onClick={() => {
            setDark(!dark);
            localStorage.setItem("studio-theme", dark ? "light" : "dark");
          }}
        >
          {dark ? <Sun size={15} /> : <Moon size={15} />}
        </button>
      </header>
      <section className="line wrap runbar">
        <input
          aria-label="Workflow name"
          disabled={locked}
          maxLength={80}
          value={g.name}
          onChange={(e) => edit({ ...g, name: e.target.value })}
        />
        <small>
          {base ? "v" + base.revision : "Draft"} · {describeCard(source)}
        </small>
        <button className="push" onClick={() => download("workflow.json", g)}>
          Export
        </button>
        {run ? (
          <button disabled={busy} onClick={() => setRun(undefined)}>
            Back to editor
          </button>
        ) : (
          <>
            <button
              disabled={locked || !!invalid || !dirty}
              onClick={() => save(false)}
            >
              Save version
            </button>
            <button
              className="line primary"
              disabled={locked || !!invalid}
              onClick={() => save(true)}
            >
              <Play size={14} />
              {dirty ? "Save & run" : "Run workflow"}
            </button>
          </>
        )}
      </section>
      {error && (
        <div className="flow-alert" role="alert">
          {error}{" "}
          <button
            onClick={() => {
              setError("");
              setRetry(retry + 1);
            }}
          >
            Dismiss
          </button>
        </div>
      )}
      <div className="flow-body">
        <section className="flow-board" aria-label="Workflow canvas">
          <div className="line flow-tools">
            {!run && (
              <>
                <button
                  className="line"
                  popoverTarget="add-card"
                  disabled={busy || g.cards.length >= 32}
                >
                  <Plus size={16} /> Add card
                </button>
                <div popover="auto" className="flow-menu" id="add-card">
                  {(["filter", "agent", "review", "list", "stop"] as const).map(
                    (kind) => {
                      const Icon = icons[kind];
                      return (
                        <button
                          className="line"
                          key={kind}
                          onClick={(e) => {
                            e.currentTarget.parentElement?.hidePopover();
                            add(kind);
                          }}
                        >
                          <Icon size={16} />
                          {labels[kind]}
                        </button>
                      );
                    },
                  )}
                </div>
              </>
            )}
            <span role="status">
              {run
                ? active
                  ? "Running on server"
                  : "Saved trace · read only"
                : invalid || "Drag an output dot to another card’s input."}
            </span>
          </div>
          <Canvas
            key={[base?.id, g.cards.length, !!run].join("-")}
            nodeTypes={nodes}
            panOnDrag
            panOnScroll={false}
            selectionOnDrag={false}
            minZoom={0.16}
            fitViewOptions={{ padding: 0.11, maxZoom: 1 }}
            deleteKeyCode={null}
            nodes={g.cards.map((card) => ({
              id: card.id,
              type: "operation",
              position: layout[card.id],
              data: {
                card,
                focus: card.id === c.id,
                editable: !locked,
                count: run ? (counts.get(card.id)?.size ?? 0) : undefined,
              },
              ariaLabel: card.title,
            }))}
            edges={g.edges.map((e) => ({
              id: e.from + ":" + e.port,
              source: e.from,
              target: e.to,
              sourceHandle: e.port,
              type: "smoothstep",
              markerEnd: { type: MarkerType.ArrowClosed, color: "var(--edge)" },
              style: {
                stroke: e.from === c.id ? "var(--ink)" : "var(--edge)",
                strokeWidth: 1.6,
              },
            }))}
            nodesDraggable={!locked}
            nodesConnectable={!locked}
            onConnect={wire}
            onEdgeClick={(_, edge) => select(edge.source)}
            onNodeClick={(_, n) => select(n.id)}
            onNodesChange={(changes) => {
              if (locked) return;
              const moved = changes.filter(
                (change) => change.type === "position",
              );
              if (moved.length)
                setDraft((d) => {
                  const next = { ...d.layout };
                  for (const move of moved)
                    if (move.position) next[move.id] = move.position;
                  return { ...d, layout: next };
                });
            }}
          >
            <Controls showInteractive={false} />
          </Canvas>
        </section>
        <aside aria-label="Card inspector">
          {run ? (
            <Trace
              snapshot={run}
              draft={draft}
              resolve={resolve}
              jev={catalog.jev}
              busy={busy}
            />
          ) : (
            <>
              <div className="line">
                <small>CONFIG</small>
                <select
                  className="push"
                  aria-label="Selected card"
                  value={c.id}
                  onChange={(e) => select(e.target.value)}
                >
                  {g.cards.map((card, i) => (
                    <option key={card.id} value={card.id}>
                      {i + 1}. {card.title}
                    </option>
                  ))}
                </select>
              </div>
              <fieldset disabled={locked}>
                <Settings
                  card={c}
                  lists={catalog.lists}
                  change={(card) =>
                    edit({
                      ...g,
                      cards: g.cards.map((x) => (x.id === card.id ? card : x)),
                    })
                  }
                />
                {ports[c.kind].length > 0 && <h3>Connections</h3>}
                {ports[c.kind].map((port) => (
                  <label key={port} className="flow-link">
                    {port}
                    <select
                      aria-label={port + " destination"}
                      value={
                        g.edges.find((e) => e.from === c.id && e.port === port)
                          ?.to ?? ""
                      }
                      onChange={(e) => link(c.id, port, e.target.value)}
                    >
                      <option value="">Not connected</option>
                      {g.cards.map(
                        (to, i) =>
                          to.id !== c.id &&
                          to.kind !== "source" && (
                            <option key={to.id} value={to.id}>
                              {i + 1}. {to.title}
                            </option>
                          ),
                      )}
                    </select>
                  </label>
                ))}
                <EveEdit key={c.id} card={c} draft={draft} apply={setDraft} />
                {c.kind !== "source" && (
                  <button onClick={remove}>Remove card</button>
                )}
              </fieldset>
            </>
          )}
        </aside>
      </div>
    </main>
  );
}
