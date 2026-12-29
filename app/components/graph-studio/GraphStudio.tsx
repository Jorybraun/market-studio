"use client";
import { ChevronRight, Play, Plus, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  GraphDefinition,
  GraphEdge,
  GraphLayout,
  GraphNode,
} from "../../../lib/workflow/contract";
import type { DataDefinition, SavedData } from "../../../lib/workflow/data";
import { AddStep, authoringAgent, type Container } from "./AddStep";
import { currentRecord } from "./agent-connections";
import { AccountHistory } from "./AccountHistory";
import { AgentRoster } from "./AgentRoster";
import type { AccountEntry } from "./account-history";
import { errorText, send } from "./client";
import { Config } from "./Config";
import { ReviewDashboard } from "./ReviewDashboard";
import { BusinessBrief } from "./BusinessBrief";
import { agentGraphProblems } from "../../../lib/agents/graph-builder/agent-routes";
import { EveBar, RunReview } from "./EveBar";
import { graphEdits } from "./GraphChanges";
import { RevisionHistory, eventSources } from "./RevisionHistory";
import { GraphCanvas, Status, type Flow, type Selection } from "./GraphCanvas";
import {
  changes,
  connect,
  digest,
  graphKey,
  nodeKey,
  place,
  portsOf,
  reusable,
  runsUnder,
  statusAt,
  type CatalogEntry,
  type Checked,
  type Draft,
  type Issue,
  type Ports,
  type Proposal,
  type RunSnapshot,
  type SavedGraph,
  type StartValues,
  type Workspace,
  terminal,
} from "./model";
import { RunPanel } from "./RunPanel";
import { changePart, companyPart, recordedPart, type Crumb } from "./run-trail";
import { pathTitles, Trace } from "./Trace";

type History = { now: Draft; past: Draft[]; merge?: string };
type Review = Pick<RunSnapshot, "id" | "revision" | "number"> & {
  selected?: string;
};
type Notice = {
  text: string;
  restoredGraph?: string;
  action?: { label: string; run: () => void };
};

const noMarks = {
  nodes: new Set<string>(),
  edited: new Set<string>(),
  added: new Set<string>(),
  removed: new Set<string>(),
};
const isRun = (part: string) => /^(pass|item):/.test(part);

function blankGraph(): SavedGraph {
  return {
    definition: {
      schemaVersion: 1,
      id: "graph-" + crypto.randomUUID(),
      name: "Untitled workflow",
      inputs: {},
      outputs: {},
      nodes: [],
      edges: [],
    },
    layout: {},
    revision: 0,
    layoutRevision: 0,
  };
}

export function GraphStudio() {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [accounts, setAccounts] = useState<AccountEntry[] | null>(null);
  const [fetching, setFetching] = useState(false);
  const [histories, setHistories] = useState<Record<string, History>>({});
  const [issues, setIssues] = useState<Record<string, Issue[]>>({});
  const [root, setRoot] = useState("");
  const [trail, setTrail] = useState<Crumb[]>([]);
  const [selected, setSelected] = useState<Selection>(null);
  const [tab, setTab] = useState<"config" | "agents" | "trace" | "versions">(
    "config",
  );
  const [drawer, setDrawer] = useState(true);
  const details = useRef<HTMLElement>(null);
  useEffect(() => {
    details.current?.scrollTo({ top: 0 });
  }, [selected?.id, selected?.type]);
  const [runId, setRunId] = useState<string | null>(null);
  const [viewing, setViewing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [proposal, setProposal] = useState<
    (Proposal & { review?: Review }) | null
  >(null);
  const planningTurn = useRef(0);
  // A pending reply belongs to the exact run and graph on screen.
  useEffect(() => {
    planningTurn.current++;
  }, [root, runId, viewing, trail]);
  const [reply, setReply] = useState("");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [saving, setSaving] = useState(false);
  const flow = useRef<Flow | null>(null);
  const checks = useRef<Record<string, number>>({});

  const fail = useCallback(
    (error: unknown) => setNotice({ text: errorText(error) }),
    [],
  );
  const setRun = useCallback(
    (run: RunSnapshot) =>
      setWorkspace(
        (w) =>
          w && {
            ...w,
            runs: [...w.runs.filter((r) => r.id !== run.id), run].sort(
              (a, b) => a.number - b.number,
            ),
          },
      ),
    [],
  );

  const load = useCallback(async () => {
    try {
      const initial = await send<Workspace>({ op: "open" });
      // A visit is not a write. Revision zero lives only in this tab and
      // cannot be pinned by another graph or run until explicitly saved.
      const fresh = blankGraph();
      initial.graphs.unshift(fresh);
      setRoot(fresh.definition.id);
      setDrawer(false);
      const requested = new URL(location.href).searchParams.get("run");
      setNotice(null);
      if (requested !== null) {
        // An older run may be outside the most recent twenty. A link is
        // only a lookup in this workspace, never an instruction to start.
        let linked = initial.runs.find((r) => r.id === requested);
        if (!linked && /^run-[\da-f-]{36}$/.test(requested)) {
          try {
            linked = await send<RunSnapshot>({
              op: "snapshot",
              run: requested,
            });
            initial.runs = [linked, ...initial.runs].sort(
              (a, b) => a.number - b.number,
            );
          } catch {
            // Leave the workspace usable even if the saved run has expired.
          }
        }
        if (
          linked &&
          initial.revisions[graphKey(linked.graph, linked.revision)]
        ) {
          setRoot(linked.graph);
          setDrawer(true);
          setRunId(linked.id);
          setViewing(true);
          setTab("trace");
        } else {
          setNotice({
            text: "This run is unavailable in the current workspace.",
          });
        }
      }
      setWorkspace(initial);
    } catch (error) {
      fail(error);
    }
  }, [fail]);
  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  const run = workspace?.runs.find((r) => r.id === runId);
  const opened = workspace !== null;
  const linkedRun = viewing ? run?.id : undefined;
  useEffect(() => {
    if (!opened) return;
    const url = new URL(location.href);
    if (linkedRun) url.searchParams.set("run", linkedRun);
    else url.searchParams.delete("run");
    if (url.href !== location.href)
      history.replaceState(history.state, "", url);
  }, [opened, linkedRun]);
  const live = !!run && !terminal(run);
  useEffect(() => {
    if (!live || !runId) return;
    let stopped = false;
    let timer = 0;
    const poll = async () => {
      try {
        const next = await send<RunSnapshot>({ op: "snapshot", run: runId });
        if (stopped) return;
        setRun(next);
      } catch (error) {
        if (stopped) return;
        fail(error);
      }
      timer = window.setTimeout(poll, 350);
    };
    timer = window.setTimeout(poll, 150);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [live, runId, setRun, fail]);

  const dirty =
    !!workspace &&
    Object.entries(histories).some(([id, h]) => {
      const saved = workspace.graphs.find((g) => g.definition.id === id);
      if (!saved) return false;
      const c = changes(saved, h.now);
      return c.program.length > 0 || c.moved > 0;
    });
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, [dirty]);

  const draftOf = useCallback(
    (id: string): Draft | undefined =>
      histories[id]?.now ??
      workspace?.graphs.find((g) => g.definition.id === id),
    [histories, workspace],
  );

  // The graph on screen: a draft while editing, a pinned revision in a run.
  const scope = useMemo(() => {
    if (!workspace) return null;
    const pinned = viewing && run;
    let current: Draft | undefined;
    if (pinned) {
      const definition = workspace.revisions[graphKey(run.graph, run.revision)];
      current = definition && { definition, layout: {} };
    } else current = draftOf(root);
    const path: string[] = [];
    // Only a keyed company iteration can narrow a recorded handoff. Keep
    // unresolved keys scoped, even when a nested body has no recorded work.
    let companyKey: string | null | undefined;
    const crumbs: { title: string; run?: string; options: string[] }[] = [];
    for (const c of trail) {
      const node = current?.definition.nodes.find((n) => n.id === c.node);
      if (!node || node.kind === "operation") break;
      path.push(c.node);
      const options = pinned ? runsUnder(run.trace, path) : [];
      const chosen = recordedPart(options, c.run, node.kind === "loop");
      if (pinned && node.kind !== "subgraph")
        path.push(chosen ?? (node.kind === "loop" ? "pass:1" : "item:"));
      crumbs.push({ title: node.title, run: chosen, options });
      const definition: GraphDefinition | undefined = pinned
        ? workspace.revisions[graphKey(node.body.graph, node.body.revision)]
        : undefined;
      if (node.kind === "foreach")
        companyKey = companyPart(
          companyKey,
          definition?.inputs.item?.type,
          chosen,
        );
      current = pinned
        ? definition && { definition, layout: {} }
        : draftOf(node.body.graph);
    }
    if (!current) return null;
    const graph = current.definition.id;
    const saved = workspace.graphs.find((g) => g.definition.id === graph);
    if (!saved) return null;
    const layout = place(
      current.definition,
      pinned ? (draftOf(graph)?.layout ?? {}) : current.layout,
    );
    return {
      definition: current.definition,
      layout,
      saved,
      path,
      crumbs,
      companyKey,
      graph,
    };
  }, [workspace, viewing, run, root, trail, draftOf]);

  const verify = useCallback(async (definition: GraphDefinition) => {
    const id = definition.id;
    const turn = (checks.current[id] = (checks.current[id] ?? 0) + 1);
    try {
      const result = await send<Checked>({ op: "check", definition });
      setWorkspace(
        (w) => w && { ...w, ports: { ...w.ports, ...result.ports } },
      );
      if (checks.current[id] === turn)
        setIssues((all) => ({ ...all, [id]: result.issues }));
    } catch (error) {
      if (checks.current[id] === turn)
        setIssues((all) => ({ ...all, [id]: [{ message: errorText(error) }] }));
    }
  }, []);

  const shown = scope?.definition;
  const checkedGraph = shown && !viewing && !issues[shown.id] ? shown : null;
  useEffect(() => {
    if (checkedGraph) void Promise.resolve().then(() => verify(checkedGraph));
  }, [checkedGraph, verify]);

  const commit = useCallback(
    (next: Draft, merge?: string) => {
      const id = next.definition.id;
      const before = draftOf(id);
      if (!before) return;
      setHistories((all) => {
        const h = all[id] ?? { now: before, past: [] };
        const joined = merge && h.merge === merge;
        return {
          ...all,
          [id]: {
            now: next,
            past: joined ? h.past : [...h.past, h.now].slice(-60),
            merge,
          },
        };
      });
      if (next.definition === before.definition) return;
      // Keep the old ports on a reconfigured card until the server resolves it.
      const old = new Map(before.definition.nodes.map((n) => [n.id, n]));
      setWorkspace((w) => {
        if (!w) return w;
        const waiting: Record<string, Ports> = {};
        for (const n of next.definition.nodes) {
          const prior = old.get(n.id);
          const ports = prior && w.ports[nodeKey(prior)];
          if (ports && !w.ports[nodeKey(n)]) waiting[nodeKey(n)] = ports;
        }
        return { ...w, ports: { ...waiting, ...w.ports } };
      });
      void verify(next.definition);
    },
    [draftOf, verify],
  );

  const openNode = useCallback((node: string) => {
    setTrail((t) => [...t, { node }]);
    setSelected(null);
  }, []);
  const show = useCallback((path: readonly string[]) => {
    const next: Crumb[] = [];
    const last = path.at(-1) ?? "";
    for (const part of last && !isRun(last) ? path.slice(0, -1) : path)
      if (isRun(part) && next.length) next[next.length - 1].run = part;
      else if (part) next.push({ node: part });
    setTrail(next);
    setSelected(last && !isRun(last) ? { type: "node", id: last } : null);
    setViewing(true);
  }, []);

  const events = useMemo(() => {
    if (!viewing || !run || !scope) return undefined;
    return Object.fromEntries(
      scope.definition.nodes.map((n) => [
        n.id,
        statusAt(run.trace, [...scope.path, n.id]),
      ]),
    );
  }, [viewing, run, scope]);

  const previewing =
    !viewing && proposal?.graph === scope?.graph ? proposal : null;
  useEffect(() => {
    if (!previewing) return;
    let frame = 0;
    const refit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        void flow.current?.fitView({ padding: 0.12, maxZoom: 1 });
      });
    };
    window.addEventListener("resize", refit);
    return () => {
      window.removeEventListener("resize", refit);
      cancelAnimationFrame(frame);
    };
  }, [previewing]);
  const preview = useMemo(() => {
    if (!previewing || !scope) return null;
    const { preview: next } = previewing;
    const edits = graphEdits(scope.definition, next);
    // A wire can be removed implicitly with its card, or rewired
    // with the same ID. Only draw ghosts with both endpoints intact.
    const kept = new Set(["input", "output", ...next.nodes.map((n) => n.id)]);
    const removed = new Set(
      scope.definition.edges
        .filter(
          (edge) =>
            edits.removedWires.has(edge.id) &&
            kept.has(edge.from.node) &&
            kept.has(edge.to.node),
        )
        .map((e) => e.id),
    );
    return {
      edits,
      // Removed connections stay visible until the patch is applied.
      definition: {
        ...previewing.preview,
        edges: [
          ...previewing.preview.edges,
          ...scope.definition.edges.filter((e) => removed.has(e.id)),
        ],
      },
      layout: place(previewing.preview, scope.layout),
      marks: {
        nodes: new Set(edits.added.map((n) => n.id)),
        edited: new Set(edits.edited.keys()),
        added: new Set([...edits.addedWires, ...edits.changedWires]),
        removed,
      },
    };
  }, [previewing, scope]);

  // Keep new handoffs in view, but preserve pan and zoom while typing or moving cards.
  const agentGraph = scope?.definition.nodes.some(
    (n) => n.kind === "operation" && n.operation === "agent",
  );
  const inputsVisible = !!Object.keys(scope?.definition.inputs ?? {}).length;
  const outputsVisible = !!Object.keys(scope?.definition.outputs ?? {}).length;
  useEffect(() => {
    if (!agentGraph || previewing || viewing) return;
    const frame = requestAnimationFrame(() => {
      void flow.current?.fitView({ padding: 0.12, maxZoom: 1 });
    });
    return () => cancelAnimationFrame(frame);
  }, [
    agentGraph,
    scope?.definition.nodes.length,
    inputsVisible,
    outputsVisible,
    previewing,
    viewing,
  ]);

  if (!workspace || !scope)
    return (
      <main className="gs">
        <p className="gs-loading" role="status">
          {notice?.text ?? "Opening your graphs…"}
          {notice && <button onClick={load}>Try again</button>}
        </p>
      </main>
    );

  const { definition, layout, saved, graph, path, crumbs } = scope;
  const locked = viewing || !!previewing;
  const found = issues[graph] ?? [];
  const change = viewing
    ? { program: [], moved: 0 }
    : changes(saved, { definition, layout: draftOf(graph)?.layout ?? layout });
  const rootSaved = workspace.graphs.find((g) => g.definition.id === root);
  const rootDraft = histories[root]?.now;
  const rootChanged =
    !!rootSaved &&
    !!rootDraft &&
    digest(rootSaved.definition) !== digest(rootDraft.definition);
  const rootReady =
    !!rootSaved?.revision &&
    !rootSaved.retired &&
    !rootSaved.historyOnly &&
    !rootChanged &&
    !(issues[root] ?? []).length;
  const reviewBlocked =
    !run ||
    !rootSaved ||
    run.graph !== root ||
    run.revision !== rootSaved.revision ||
    graph !== root ||
    digest(definition) !== digest(rootSaved.definition)
      ? "This run uses a different revision. Choose a run of the latest saved graph."
      : saving
        ? "Wait for the current save to finish."
        : rootChanged || (rootDraft && changes(rootSaved, rootDraft).moved)
          ? "Return to editing and save or undo the outstanding changes first."
          : proposal
            ? "Apply or dismiss the outstanding preview before asking Eve about a run."
            : undefined;
  const pin = viewing && run ? graphKey(run.graph, run.revision) : undefined;
  const rootName =
    (pin && workspace.revisions[pin]?.name) || rootSaved?.definition.name;
  const historical = viewing && run && run.revision !== rootSaved?.revision;
  // Keep the latest draft selectable while showing a historical run.
  const shownKey = historical ? graphKey(run.graph, run.revision) : root;

  const edit = (next: GraphDefinition, merge?: string) =>
    commit({ definition: next, layout: place(next, layout) }, merge);
  const go = (id: string) => {
    planningTurn.current++;
    setRoot(id);
    setDrawer(true);
    setTrail([]);
    setSelected(null);
    setViewing(false);
    setStarting(false);
    setProposal(null);
    setReply("");
    setTab("config");
    setRunId(workspace.runs.findLast((r) => r.graph === id)?.id ?? null);
  };
  const leaveRun = () => {
    planningTurn.current++;
    if (run && run.graph !== root) setRoot(run.graph);
    setTrail((t) => t.map(({ node }) => ({ node })));
    setViewing(false);
  };
  const openAccounts = async (id?: string) => {
    setFetching(true);
    setNotice(null);
    try {
      if (!id) {
        setAccounts(await send<AccountEntry[]>({ op: "accounts" }));
        return;
      }
      const snapshot =
        workspace.runs.find((r) => r.id === id) ??
        (await send<RunSnapshot>({ op: "snapshot", run: id }));
      if (!workspace.revisions[graphKey(snapshot.graph, snapshot.revision)])
        throw Error("This run’s graph revision is unavailable.");
      go(snapshot.graph);
      setRun(snapshot);
      setRunId(id);
      setTab("trace");
      setDrawer(true);
      setViewing(true);
      setAccounts(null);
    } catch (error) {
      fail(error);
    } finally {
      setFetching(false);
    }
  };

  const store = async (draft: Draft, before?: SavedGraph) => {
    const next = await send<SavedGraph>({
      op: "save",
      baseRevision: before?.revision ?? 0,
      baseLayoutRevision: before?.layoutRevision ?? 0,
      definition: draft.definition,
      layout: draft.layout,
    });
    const id = next.definition.id;
    setWorkspace(
      (w) =>
        w && {
          ...w,
          graphs: w.graphs.some((g) => g.definition.id === id)
            ? w.graphs.map((g) => (g.definition.id === id ? next : g))
            : [...w.graphs, next],
          revisions: {
            ...w.revisions,
            [graphKey(id, next.revision)]: next.definition,
          },
        },
    );
    return next;
  };

  const save = async () => {
    setSaving(true);
    try {
      const next = await store({ definition, layout }, saved);
      setNotice(null);
      const parentId = trail.length
        ? trail.slice(0, -1).reduce((id, c) => {
            const node = draftOf(id)?.definition.nodes.find(
              (n) => n.id === c.node,
            );
            return node && node.kind !== "operation" ? node.body.graph : id;
          }, root)
        : null;
      const parent = parentId ? draftOf(parentId) : undefined;
      const holder = parent?.definition.nodes.find(
        (n) => n.id === trail.at(-1)?.node,
      );
      if (
        parent &&
        holder &&
        holder.kind !== "operation" &&
        holder.body.revision < next.revision
      )
        setNotice({
          text: `Saved r${next.revision}. ${parent.definition.name} still uses r${holder.body.revision}.`,
          action: {
            label: `Use r${next.revision}`,
            run: () => {
              commit({
                definition: {
                  ...parent.definition,
                  nodes: parent.definition.nodes.map((n) =>
                    n.id === holder.id && n.kind !== "operation"
                      ? { ...n, body: { ...n.body, revision: next.revision } }
                      : n,
                  ),
                },
                layout: parent.layout,
              });
              setNotice({
                text: `${parent.definition.name} now uses r${next.revision}. Save it to run the change.`,
              });
            },
          },
        });
    } catch (error) {
      fail(error);
    }
    setSaving(false);
  };

  const loadBlocked = locked
    ? "Return to editing before loading a draft."
    : saving || starting
      ? "Finish saving or close the run form first."
      : change.program.length || change.moved
        ? "Save or undo this graph’s changes before loading a revision."
        : undefined;
  const loadRevision = (revision: number) => {
    const prior = workspace.revisions[graphKey(graph, revision)];
    if (
      loadBlocked ||
      !prior ||
      prior.id !== graph ||
      revision >= saved.revision ||
      digest(prior) === digest(saved.definition)
    )
      return;
    planningTurn.current++;
    setSelected(null);
    setReply("");
    setTab("config");
    // Only the editable definition changes. Save still compares against the
    // latest revision and the parent keeps its current child reference.
    edit(structuredClone(prior));
    const listener =
      eventSources(prior).length || eventSources(saved.definition).length;
    setNotice({
      restoredGraph: graph,
      text:
        `Loaded r${revision} as a draft. Saving creates r${saved.revision + 1}.` +
        (listener ? " Check event listeners before saving." : ""),
    });
  };
  const undo = () => {
    const h = histories[graph];
    if (!h?.past.length) return;
    const now = h.past[h.past.length - 1];
    setHistories({
      ...histories,
      [graph]: { now, past: h.past.slice(0, -1) },
    });
    setSelected(null);
    if (notice?.restoredGraph === graph) setNotice(null);
    void verify(now.definition);
  };

  const freeId = (base: string) => {
    const short = base.slice(0, 56);
    let id = short;
    for (let i = 2; definition.nodes.some((n) => n.id === id); i++)
      id = short + "-" + i;
    return id;
  };
  const add = (node: GraphNode) => {
    const beside =
      selected?.type === "node"
        ? layout[selected.id]
        : !definition.nodes.length && Object.keys(definition.inputs).length
          ? layout.input
          : undefined;
    const pane = document.querySelector(".gs-canvas")?.getBoundingClientRect();
    const centre =
      pane &&
      flow.current?.screenToFlowPosition({
        x: pane.x + pane.width / 2 - 110,
        y: pane.y + pane.height / 2 - 60,
      });
    const at = beside
      ? { x: beside.x + 285, y: beside.y }
      : { x: Math.round(centre?.x ?? 80), y: Math.round(centre?.y ?? 80) };
    while (
      Object.values(layout).some(
        (p) => Math.abs(p.x - at.x) < 235 && Math.abs(p.y - at.y) < 150,
      )
    )
      at.y += 60;
    commit({
      definition: { ...definition, nodes: [...definition.nodes, node] },
      layout: { ...layout, [node.id]: at },
    });
    setSelected({ type: "node", id: node.id });
    setTab("config");
    setDrawer(true);
  };
  const agent = authoringAgent(workspace.catalog);
  const addOperation = (entry: CatalogEntry, from?: GraphEdge["from"]) => {
    const id = freeId(entry.id);
    const next: GraphNode = {
      id,
      title: entry.title,
      brief: "",
      kind: "operation",
      operation: entry.id,
      revision: entry.revision,
      config:
        entry.id === "agent"
          ? { ...entry.defaultConfig, inputs: [] }
          : entry.defaultConfig,
    };
    if (!from) return add(next);
    const output = portsOf(from.node, definition, workspace.ports).outputs[
      from.port
    ];
    if (
      entry !== agent ||
      !output ||
      !currentRecord(definition, from, "outputs", output.type)
    )
      return;
    const port = { type: output.type, required: true };
    next.config.inputs = [{ name: from.port, ...port }];
    for (let i = 2; definition.nodes.some((n) => n.title === next.title); i++)
      next.title = entry.title + " " + i;
    const graph = { ...definition, nodes: [...definition.nodes, next] };
    // The new agent and its wire are a single undoable edit. The catalog
    // resolves the full card, including grants, on the normal draft check.
    const made = connect(
      graph,
      from,
      { node: id, port: from.port },
      {
        ...workspace.ports,
        [nodeKey(next)]: { inputs: { [from.port]: port }, outputs: {} },
      },
    );
    if ("error" in made) return setNotice({ text: made.error });
    const connected = { ...graph, edges: [...graph.edges, made.edge] };
    const positions = { ...layout };
    // Move the automatic end column along with the graph. Respect dragged positions.
    if (positions.output) {
      delete positions.output;
      const previous = place(definition, positions).output;
      if (previous?.x !== layout.output.x || previous.y !== layout.output.y)
        positions.output = layout.output;
    }
    commit({ definition: connected, layout: place(connected, positions) });
    setSelected({ type: "node", id });
    setTab("config");
    setDrawer(true);
  };
  const onHandoff =
    agent && ((from: GraphEdge["from"]) => addOperation(agent, from));
  const addGraph = (
    { definition: body, revision }: Pick<SavedGraph, "definition" | "revision">,
    kind: Container,
  ) => {
    const base = {
      id: freeId(kind === "foreach" ? "each" : kind),
      title: body.name,
      brief: "",
      body: { graph: body.id, revision },
    };
    add(
      kind === "subgraph"
        ? { ...base, kind }
        : kind === "loop"
          ? { ...base, kind, maxIterations: 3 }
          : {
              ...base,
              kind,
              maxItems: 250,
              concurrency: 3,
              onItemFailure: "collect",
            },
    );
  };
  const extractFunction = async (node: GraphNode & { kind: "operation" }) => {
    const id = `${reusable(node)}-` + crypto.randomUUID().slice(0, 8);
    const bodyNode = { ...node, id: "function" };
    const ports = workspace.ports[nodeKey(node)];
    if (!ports || !Object.keys(ports.outputs).length)
      return setNotice({
        text: `Give this ${reusable(node)} an output first.`,
      });
    const routes = Object.entries(ports.outputs);
    const body: GraphDefinition = {
      schemaVersion: 1,
      id,
      name: node.title,
      inputs: ports.inputs,
      // Each run uses one output, so several are optional.
      outputs: Object.fromEntries(
        routes.map(([name, port]) => [
          name,
          { ...port, required: routes.length === 1 },
        ]),
      ),
      nodes: [bodyNode],
      edges: [
        ...Object.keys(ports.inputs).map((port) => ({
          from: { node: "input", port },
          to: { node: "function", port },
        })),
        ...routes.map(([port]) => ({
          from: { node: "function", port },
          to: { node: "output", port },
        })),
      ].map((edge, i) => ({ id: "wire-" + (i + 1), ...edge })),
    };
    try {
      const saved = await store({
        definition: body,
        layout: place(body, {}),
      });
      commit({
        definition: {
          ...definition,
          nodes: definition.nodes.map((current) =>
            current.id === node.id
              ? {
                  id: node.id,
                  title: node.title,
                  brief: node.brief,
                  kind: "subgraph" as const,
                  body: { graph: id, revision: saved.revision },
                }
              : current,
          ),
        },
        layout,
      });
      setNotice({
        text: `Saved ${body.name} r${saved.revision} under Your ${reusable(node)}s. Save this graph to keep the reference.`,
      });
    } catch (error) {
      fail(error);
    }
  };

  const saveData = async (definition: DataDefinition, baseRevision: number) => {
    try {
      const saved = await send<SavedData>({
        op: "saveData",
        definition,
        baseRevision,
      });
      setWorkspace(
        (w) =>
          w && {
            ...w,
            data: [
              ...w.data.filter(
                (d) =>
                  d.definition.id !== saved.definition.id ||
                  d.revision !== saved.revision,
              ),
              saved,
            ],
          },
      );
      return true;
    } catch (error) {
      fail(error);
      return false;
    }
  };

  const createGraph = async (kind: Container | "plan") => {
    const port = (type: string, required = true) => ({ type, required });
    const start = { subgraph: "value", loop: "state", foreach: "item" };
    const end = { subgraph: "value", loop: "complete", foreach: "result" };
    const type = kind === "subgraph" ? "company-list" : "company";
    const names = {
      plan: "New graph",
      subgraph: "New subflow",
      loop: "New loop",
      foreach: "New per-item graph",
    };
    const made: GraphDefinition = {
      schemaVersion: 1,
      id: "graph-" + crypto.randomUUID().slice(0, 8),
      name: names[kind],
      inputs: kind === "plan" ? {} : { [start[kind]]: port(type) },
      outputs:
        kind === "plan"
          ? {}
          : {
              [end[kind]]: port(type, kind !== "loop"),
              ...(kind === "loop" ? { continue: port(type, false) } : {}),
            },
      nodes: [],
      edges:
        kind === "plan"
          ? []
          : [
              {
                id: "wire-1",
                from: { node: "input", port: start[kind] },
                to: { node: "output", port: end[kind] },
              },
            ],
    };
    try {
      const next = await store({ definition: made, layout: place(made, {}) });
      if (kind === "plan") go(made.id);
      else addGraph(next, kind);
    } catch (error) {
      fail(error);
    }
  };

  const link = (from: GraphEdge["from"], to: GraphEdge["to"]) => {
    const made = connect(definition, from, to, workspace.ports);
    if ("error" in made) return setNotice({ text: made.error });
    setNotice(null);
    edit({ ...definition, edges: [...definition.edges, made.edge] });
  };

  const ask = async (
    goal: string,
    prior?: Proposal,
    agents = false,
    review?: Review,
  ) => {
    const turn = ++planningTurn.current;
    setReply("");
    try {
      const next = await send<Proposal>({
        op: "propose",
        goal: agents ? goal + "\nBuild a connected agent graph." : goal,
        ...(review &&
          !prior && { reviewRun: review.id, selected: review.selected }),
        ...(prior && {
          previous: { baseDigest: prior.baseDigest, proposal: prior.proposal },
        }),
        definition,
        layout,
        ...(!review && selected?.type === "node"
          ? { selected: selected.id }
          : {}),
      });
      if (planningTurn.current !== turn) return;
      if (agents) {
        const [problem] = agentGraphProblems(next.preview);
        if (problem) throw Error(problem);
      }
      setWorkspace((w) => w && { ...w, ports: { ...w.ports, ...next.ports } });
      setProposal({ ...next, review });
      if (review && viewing) {
        setViewing(false);
        setDrawer(true);
        setTab("config");
      }
      setSelected(null);
    } catch (error) {
      if (planningTurn.current !== turn) return;
      if (review && viewing) throw error;
      setReply(errorText(error));
    }
  };
  const apply = async () => {
    if (!proposal || proposal.graph !== graph) return;
    if (proposal.baseDigest !== digest(definition)) {
      setProposal(null);
      setReply("This graph changed. Request another preview.");
      return;
    }
    try {
      for (const d of proposal.proposal.data)
        if (!(await saveData(d, 0))) return;
      for (const g of proposal.proposal.subgraphs) {
        // A later save might have failed on the previous attempt.
        const created = workspace.graphs.find(
          (item) => item.definition.id === g.id,
        );
        if (created?.revision === 1 && digest(created.definition) === digest(g))
          continue;
        await store({ definition: g, layout: place(g, {}) });
      }
      commit({
        definition: proposal.preview,
        layout: place(proposal.preview, layout),
      });
      setProposal(null);
      setReply("");
      setDrawer(true);
    } catch (error) {
      fail(error);
    }
  };

  const start = async (
    event: string,
    grants: string[],
    values: StartValues,
  ) => {
    if (!rootSaved?.revision) return;
    try {
      const next = await send<RunSnapshot>({
        op: "start",
        requestId: crypto.randomUUID(),
        graph: root,
        revision: rootSaved.revision,
        event,
        grants,
        ...values,
      });
      setRun(next);
      setRunId(next.id);
      setTrail([]);
      setSelected(null);
      setViewing(true);
      setStarting(false);
      setTab("trace");
      setDrawer(true);
      setNotice(null);
    } catch (error) {
      fail(error);
    }
  };

  const runs = workspace.runs.filter((r) => r.graph === root);
  const mode = viewing && run ? (run.dataMode ?? "unknown") : "live";
  const empty =
    graph === root &&
    !definition.nodes.length &&
    !definition.edges.length &&
    !Object.keys(definition.inputs).length &&
    !Object.keys(definition.outputs).length;
  const node = selected?.type === "node" ? selected.id : undefined;
  const heading = node
    ? (definition.nodes.find((n) => n.id === node)?.title ??
      (node === "input" ? "Graph inputs" : "Graph outputs"))
    : selected?.type === "edge"
      ? "Connection"
      : definition.name;

  if (accounts)
    return (
      <main className="gs">
        <header className="gs-top">
          <button disabled={fetching} onClick={() => setAccounts(null)}>
            Back to graph
          </button>
          <button disabled={fetching} onClick={() => openAccounts()}>
            Refresh lists
          </button>
          {fetching && <small role="status">Loading…</small>}
          {notice && <span role="alert">{notice.text}</span>}
        </header>
        <AccountHistory
          entries={accounts}
          openRun={(id) => {
            if (!fetching) void openAccounts(id);
          }}
        />
      </main>
    );
  return (
    <main className="gs">
      <header className="gs-top">
        <select
          aria-label="Graph"
          value={shownKey}
          onChange={(e) => go(e.target.value)}
        >
          {(rootSaved?.retired || historical) && (
            <option value={shownKey} disabled={!!historical}>
              {rootSaved?.retired ? "History · " : ""}
              {rootName}
              {historical ? " · r" + run.revision : ""}
            </option>
          )}
          <optgroup label="Your graphs">
            {workspace.graphs
              .filter((g) => !g.retired)
              .map((g) => (
                <option key={g.definition.id} value={g.definition.id}>
                  {g.definition.name}
                  {g.historyOnly ? " · Historical model cards" : ""}
                </option>
              ))}
          </optgroup>
        </select>
        <button onClick={() => createGraph("plan")}>
          <Plus size={14} /> New graph
        </button>
        {!drawer && !previewing && (
          <button
            onClick={() => {
              setSelected(null);
              setTab("config");
              setDrawer(true);
            }}
          >
            Graph settings
          </button>
        )}
        <button disabled={fetching} onClick={() => openAccounts()}>
          {fetching ? "Loading…" : "Companies"}
        </button>
        <ReviewDashboard
          key={graph + "-" + (viewing ? run?.id : "edit")}
          graph={graph}
          revisions={workspace.revisions}
          localFollowUps={workspace.localFollowUps}
          mode={mode}
          initial={(preview?.definition ?? definition).dashboard}
          apply={
            locked
              ? undefined
              : (dashboard) => edit({ ...definition, dashboard })
          }
        />
        <BusinessBrief />
        <span className="gs-state" role="status" aria-label="Save state">
          {viewing && run
            ? `Showing r${run.revision} from run ${run.number}`
            : change.program.length
              ? "Program changed: " + change.program.join(", ")
              : change.moved
                ? `Layout only: ${change.moved} moved`
                : saved.revision
                  ? `Saved r${saved.revision}`
                  : "Unsaved draft"}
        </span>
        {mode !== "live" && (
          <span className="gs-state">
            {mode === "test" ? "Test data" : "Data mode unknown"}
          </span>
        )}
        <span className="push" />
        {viewing ? (
          <button onClick={leaveRun}>Back to editing</button>
        ) : (
          <>
            <button
              className="gs-icon"
              aria-label="Undo"
              disabled={!histories[graph]?.past.length || locked}
              onClick={undo}
            >
              <Undo2 size={14} />
            </button>
            <button
              disabled={
                saving || locked || (!change.program.length && !change.moved)
              }
              onClick={save}
            >
              {change.program.length || !change.moved
                ? `Save r${saved.revision + 1}`
                : "Save layout"}
            </button>
          </>
        )}
        {runs.length > 0 && (
          <select
            aria-label="Runs"
            value={viewing ? (runId ?? "") : ""}
            onChange={(e) => {
              planningTurn.current++;
              setRunId(e.target.value);
              setViewing(true);
              setTrail([]);
              setSelected(null);
              setTab("trace");
              setDrawer(true);
            }}
          >
            <option value="" disabled>
              Runs
            </option>
            {runs.map((r) => (
              <option key={r.id} value={r.id}>
                Run {r.number}
              </option>
            ))}
          </select>
        )}
        {viewing && live ? (
          <button
            onClick={() =>
              send<RunSnapshot>({ op: "stop", run: run.id }).then(setRun, fail)
            }
          >
            Stop run
          </button>
        ) : (
          <button
            className="primary"
            disabled={!rootReady || !!previewing}
            title={
              rootReady
                ? undefined
                : "Save the graph and finish its setup first"
            }
            aria-expanded={starting}
            onClick={() => setStarting(!starting)}
          >
            <Play size={13} /> Run
          </button>
        )}
      </header>
      <div className="gs-work">
        <div className="gs-canvas" data-preview={!!previewing}>
          <GraphCanvas
            key={[
              viewing ? run?.id : "edit",
              root,
              ...trail.map((c) => c.node),
              preview ? "preview" : "",
            ].join("/")}
            definition={preview?.definition ?? definition}
            layout={preview?.layout ?? layout}
            context={
              previewing
                ? {
                    ...workspace,
                    data: [
                      ...workspace.data,
                      ...previewing.proposal.data.map((definition) => ({
                        definition,
                        revision: 1,
                      })),
                    ],
                    revisions: {
                      ...workspace.revisions,
                      ...Object.fromEntries(
                        previewing.proposal.subgraphs.map((g) => [
                          graphKey(g.id, 1),
                          g,
                        ]),
                      ),
                    },
                  }
                : workspace
            }
            issues={
              viewing
                ? {}
                : Object.fromEntries(
                    found.flatMap((i) => (i.node ? [[i.node, i.message]] : [])),
                  )
            }
            events={events}
            previewing={!!previewing}
            marks={preview?.marks ?? noMarks}
            selected={selected}
            locked={locked}
            onReady={(f) => {
              flow.current = f;
            }}
            onSelect={(s) => {
              setSelected(s);
              if (s && tab === "versions") setTab("config");
              if (s) setDrawer(true);
            }}
            onMove={(moves: GraphLayout, first) =>
              commit(
                { definition, layout: { ...layout, ...moves } },
                first ? undefined : "move",
              )
            }
            onHandoff={onHandoff}
            onConnect={link}
            canConnect={(from, to) =>
              "edge" in connect(definition, from, to, workspace.ports)
            }
            onDelete={(nodes, edges) => {
              const gone = new Set(nodes);
              const cut = new Set(edges);
              edit({
                ...definition,
                nodes: definition.nodes.filter((n) => !gone.has(n.id)),
                edges: definition.edges.filter(
                  (e) =>
                    !cut.has(e.id) &&
                    !gone.has(e.from.node) &&
                    !gone.has(e.to.node),
                ),
              });
              setSelected(null);
            }}
            onOpen={openNode}
          />
          <nav
            className="gs-crumbs"
            aria-label="Graph path"
            hidden={!trail.length && !viewing}
          >
            <button
              className="gs-quiet"
              disabled={!trail.length}
              onClick={() => {
                setTrail([]);
                setSelected(null);
              }}
            >
              {rootName}
            </button>
            {crumbs.map((c, i) => (
              <span key={i}>
                <ChevronRight size={12} aria-hidden />
                <button
                  className="gs-quiet"
                  disabled={i === crumbs.length - 1}
                  onClick={() => {
                    setTrail(trail.slice(0, i + 1));
                    setSelected(null);
                  }}
                >
                  {c.title}
                </button>
                {c.options.length > 0 && (
                  <select
                    aria-label={`Shown part of ${c.title}`}
                    value={c.run}
                    onChange={(e) =>
                      setTrail(changePart(trail, i, e.target.value))
                    }
                  >
                    {c.options.map((o) => (
                      <option key={o} value={o}>
                        {pathTitles([o], undefined, {})[0]}
                      </option>
                    ))}
                  </select>
                )}
              </span>
            ))}
            {viewing && run && <Status value={run.state} />}
          </nav>
          {!locked && (
            <AddStep
              key={graph}
              workspace={workspace}
              graph={graph}
              addOperation={addOperation}
              addGraph={addGraph}
              createGraph={createGraph}
            />
          )}
          {viewing && run && !trail.length && (
            <RunReview
              key={run.id}
              number={run.number}
              revision={run.revision}
              nodes={definition.nodes}
              trace={run.trace}
              reason={reviewBlocked}
              ask={async (question, selected) => {
                if (reviewBlocked) return;
                const { number, id, revision } = run;
                await ask(question, undefined, false, {
                  number,
                  id,
                  revision,
                  selected,
                });
              }}
            />
          )}
          {!viewing && (
            <EveBar
              key={"eve-" + graph}
              empty={empty}
              addAgent={agent && (() => addOperation(agent))}
              proposal={previewing}
              edits={preview?.edits}
              reviewed={previewing?.review}
              reply={reply}
              disabled={locked}
              about={definition.nodes.find((n) => n.id === node)?.title}
              ask={ask}
              apply={apply}
              dismiss={() => {
                planningTurn.current++;
                setProposal(null);
                setReply("");
              }}
            />
          )}
          {notice &&
            (!notice.restoredGraph ||
              (notice.restoredGraph === graph && !viewing && !previewing)) && (
              <div className="gs-notice" role="alert">
                {notice.text}
                {notice.action && (
                  <button onClick={notice.action.run}>
                    {notice.action.label}
                  </button>
                )}
                <button
                  className="gs-icon"
                  aria-label="Dismiss message"
                  onClick={() => setNotice(null)}
                >
                  <X size={13} />
                </button>
              </div>
            )}
          {starting && rootSaved && (
            <RunPanel
              key={rootSaved.revision}
              saved={rootSaved}
              workspace={workspace}
              start={start}
              close={() => setStarting(false)}
            />
          )}
        </div>
        {drawer && !previewing && (
          <aside ref={details} className="gs-drawer" aria-label="Step details">
            <div className="gs-line gs-heading">
              <h2>{heading}</h2>
              <button
                className="gs-icon"
                aria-label="Close details"
                onClick={() => {
                  setSelected(null);
                  setDrawer(false);
                }}
              >
                <X size={14} />
              </button>
            </div>
            <div className="gs-tabs" role="tablist">
              <button
                role="tab"
                aria-selected={tab === "config"}
                onClick={() => setTab("config")}
              >
                Config
              </button>
              <button
                role="tab"
                aria-selected={tab === "agents"}
                onClick={() => setTab("agents")}
              >
                Agents
              </button>
              <button
                role="tab"
                aria-selected={tab === "trace"}
                onClick={() => setTab("trace")}
              >
                Live trace
              </button>
              <button
                role="tab"
                aria-selected={tab === "versions"}
                onClick={() => {
                  setSelected(null);
                  setTab("versions");
                }}
              >
                Versions
              </button>
            </div>
            {tab === "versions" ? (
              <RevisionHistory
                key={graph + "@" + saved.revision}
                saved={saved}
                context={workspace}
                blocked={loadBlocked}
                load={loadRevision}
              />
            ) : tab === "agents" ? (
              <AgentRoster
                run={viewing ? run : undefined}
                companyKey={scope.companyKey}
                graph={definition}
                workspace={workspace}
                viewing={viewing}
                resolve={(id, revision) =>
                  viewing
                    ? workspace.revisions[graphKey(id, revision)]
                    : draftOf(id)?.definition
                }
                open={(path, id) => {
                  setTrail([...trail, ...path.map((node) => ({ node }))]);
                  setSelected({ type: "node", id });
                  setTab("config");
                }}
              />
            ) : tab === "config" ? (
              <Config
                definition={definition}
                context={workspace}
                selected={selected}
                issues={
                  viewing
                    ? []
                    : empty
                      ? found.filter(
                          (i) => i.message !== "Graph: add at least one node",
                        )
                      : found
                }
                locked={
                  viewing
                    ? "This is the version the run used."
                    : previewing
                      ? "Apply or dismiss Eve’s change to keep editing."
                      : null
                }
                latest={(id) =>
                  workspace.graphs.find((g) => g.definition.id === id)
                    ?.revision ?? 0
                }
                edit={edit}
                onOpen={openNode}
                onSelect={setSelected}
                onHandoff={onHandoff}
                onExtractFunction={extractFunction}
                onSaveData={saveData}
              />
            ) : run && run.graph === root ? (
              viewing ? (
                <Trace
                  run={run}
                  runs={runs}
                  revisions={workspace.revisions}
                  prefix={path}
                  node={
                    node === "input" || node === "output" ? undefined : node
                  }
                  decide={async (hold, choice, note) => {
                    try {
                      setRun(
                        await send<RunSnapshot>({
                          op: "decide",
                          run: run.id,
                          path: [...hold.path],
                          attempt: hold.attempt,
                          choice,
                          note,
                        }),
                      );
                    } catch (error) {
                      fail(error);
                    }
                  }}
                  onShow={show}
                />
              ) : (
                <div className="gs-trace">
                  <div className="gs-line">
                    <span>
                      Run {run.number} used r{run.revision}
                    </span>
                    <Status value={run.state} />
                  </div>
                  <button
                    onClick={() => {
                      setViewing(true);
                      setTrail([]);
                      setSelected(null);
                    }}
                  >
                    Show run {run.number}
                  </button>
                </div>
              )
            ) : (
              <p className="gs-note gs-trace">No run yet.</p>
            )}
          </aside>
        )}
      </div>
    </main>
  );
}
