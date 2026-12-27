import { z } from "zod";

const id = z.string().regex(/^[a-z][a-z0-9-]{0,49}$/);
const title = z.string().trim().min(1).max(80);
const prompt = z.string().trim().min(1).max(500);
const base = { id, title };
const positive = z.int().positive();
export const input = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("example") }),
  z.strictObject({ type: z.literal("list"), run: positive, epoch: positive }),
  z.strictObject({
    type: z.literal("paste"),
    text: z.string().trim().min(1).max(24000),
  }),
]);
export const card = z.discriminatedUnion("kind", [
  z.strictObject({ ...base, kind: z.literal("source"), input }),
  z.strictObject({
    ...base,
    kind: z.literal("filter"),
    field: z.enum(["name", "evidence", "identity", "decision"]),
    operator: z.enum(["contains", "equals"]),
    value: title,
  }),
  z.strictObject({ ...base, kind: z.literal("agent"), prompt }),
  z.strictObject({ ...base, kind: z.literal("review"), prompt }),
  z.strictObject({ ...base, kind: z.literal("list") }),
  z.strictObject({ ...base, kind: z.literal("stop") }),
]);
export type Card = z.infer<typeof card>;
export const ports = {
  source: ["next"],
  filter: ["yes", "no", "unknown"],
  agent: ["yes", "no", "unknown"],
  review: ["accept", "reject"],
  list: [],
  stop: [],
} as const;
export const labels = {
  source: "Employer input",
  filter: "Filter",
  agent: "Jev decision",
  review: "Human review",
  list: "Result list",
  stop: "Stop",
};
export type Port = (typeof ports)[Card["kind"]][number];
const edge = z.strictObject({
  from: id,
  port: z.enum(["next", "yes", "no", "unknown", "accept", "reject"]),
  to: id,
});
export type Edge = z.infer<typeof edge>;
export const graph = z.strictObject({
  schema: z.literal(1),
  name: title,
  cards: z.array(card).min(1).max(32),
  edges: z.array(edge).max(96),
});
export type Graph = z.infer<typeof graph>;
export const layout = z.record(
  id,
  z.strictObject({
    x: z.number().min(-10000).max(10000),
    y: z.number().min(-10000).max(10000),
  }),
);
export type Layout = z.infer<typeof layout>;
export type Draft = { graph: Graph; layout: Layout };
export type Version = Draft & { id: number; revision: number };
export type Employer = {
  name: string;
  evidence: string;
  identity: "verified" | "unresolved" | "example" | "unverified";
  decision?: string;
  accountId?: string;
  documents?: number[];
};
export type Step = {
  id: number;
  position: number;
  node: string;
  route: Port | null;
  detail: string;
  at: string;
};
export type Cursor = {
  position: number;
  employer: Employer;
  node: string;
  status:
    | "approved"
    | "ready"
    | "review"
    | "permission"
    | "calling"
    | "listed"
    | "stopped"
    | "failed";
};
export type Snapshot = {
  id: number;
  version: number;
  rows: Cursor[];
  events: Step[];
};
export type Catalog = {
  versions: { name: string; id: number; revision: number }[];
  runs: { id: number; version: number; name: string; revision: number }[];
  lists: { run: number; epoch: number; frozenAt: string }[];
  jev: boolean;
  savedRun?: number;
};

export function compile(raw: Graph) {
  const parsed = graph.safeParse(raw);
  if (!parsed.success)
    throw Error(
      parsed.error.issues[0].path.join(".") +
        " · " +
        parsed.error.issues[0].message,
    );
  const g = parsed.data;
  const cards = new Map(g.cards.map((c) => [c.id, c]));
  if (cards.size !== g.cards.length) throw Error("Duplicate card ID.");
  const sources = g.cards.filter((c) => c.kind === "source");
  if (sources.length !== 1) throw Error("Choose exactly one employer input.");
  const targets = new Map<string, string>();
  for (const e of g.edges) {
    const from = cards.get(e.from),
      to = cards.get(e.to);
    if (
      !from ||
      !to ||
      to.kind === "source" ||
      !ports[from.kind].some((p) => p === e.port)
    )
      throw Error(
        "Invalid connection. Connect an employer output to an input.",
      );
    const key = e.from + ":" + e.port;
    if (targets.has(key))
      throw Error(from.title + " · choose one destination for " + e.port + ".");
    targets.set(key, e.to);
  }
  const seen = new Set<string>(),
    active = new Set<string>();
  function visit(node: string) {
    const c = cards.get(node)!;
    if (active.has(node))
      throw Error("Cycle at " + c.title + ". Connect to a later step.");
    if (seen.has(node)) return;
    active.add(node);
    for (const p of ports[c.kind]) {
      const dest = targets.get(node + ":" + p);
      if (!dest) throw Error(c.title + " · connect the " + p + " exit.");
      visit(dest);
    }
    active.delete(node);
    seen.add(node);
  }
  visit(sources[0].id);
  for (const c of g.cards)
    if (!seen.has(c.id))
      throw Error(c.title + " is not connected to the input.");
  return { graph: g, source: sources[0], cards, targets };
}

export function connect(g: Graph, edge: Edge) {
  return {
    ...g,
    edges: [
      ...g.edges.filter((e) => e.from !== edge.from || e.port !== edge.port),
      edge,
    ],
  };
}

export function newCard(kind: Card["kind"], id: string): Card {
  const base = { id, title: labels[kind] };
  switch (kind) {
    case "source":
      return { ...base, kind, input: { type: "example" } };
    case "filter":
      return {
        ...base,
        kind,
        field: "evidence",
        operator: "contains",
        value: "forward deployed",
      };
    case "review":
      return {
        ...base,
        kind,
        prompt: "Keep this employer for further research?",
      };
    case "agent":
      return {
        ...base,
        kind,
        prompt:
          "Does the excerpt explicitly describe an open forward deployed engineering role?",
      };
    default:
      return { ...base, kind };
  }
}

export function example(): Draft {
  return {
    graph: {
      schema: 1,
      name: "Employer research",
      cards: [
        { ...newCard("source", "input"), title: "Find employers" },
        { ...newCard("filter", "role"), title: "Check hiring signal" },
        { ...newCard("list", "keep"), title: "Research further" },
        { ...newCard("review", "check"), title: "Check missing evidence" },
        { ...newCard("stop", "end"), title: "Set aside" },
      ],
      edges: [
        { from: "input", port: "next", to: "role" },
        { from: "role", port: "yes", to: "keep" },
        { from: "role", port: "no", to: "end" },
        { from: "role", port: "unknown", to: "check" },
        { from: "check", port: "accept", to: "keep" },
        { from: "check", port: "reject", to: "end" },
      ],
    },
    layout: {
      input: { x: 0, y: 0 },
      role: { x: 295, y: 0 },
      keep: { x: 900, y: -130 },
      check: { x: 595, y: 300 },
      end: { x: 900, y: 110 },
    },
  };
}

// Eve and manual edits produce the same portable definition; neither can authorize a run.
export function proposal(
  draft: Draft,
  from: string,
  port: Port,
  kind: "agent" | "filter" | "review",
  text: string,
  id: string,
): Draft {
  const { graph: g, layout } = draft;
  const edge = g.edges.find((e) => e.from === from && e.port === port);
  if (!edge) throw Error("Choose a connected exit first.");
  const c = newCard(kind, id);
  if (c.kind === "filter") c.value = text;
  if (c.kind === "agent" || c.kind === "review") c.prompt = text;
  const a = layout[from],
    b = layout[edge.to];
  const changed = connect(
    { ...g, cards: [...g.cards, c] },
    { ...edge, to: id },
  );
  for (const p of ports[kind]) {
    const positive = p === "yes" || p === "accept";
    let to = edge.to;
    if (!positive) {
      to = id + "-" + p;
      changed.cards.push(newCard(p === "unknown" ? "review" : "stop", to));
      if (p === "unknown")
        changed.edges.push(
          { from: to, port: "accept", to: edge.to },
          { from: to, port: "reject", to: id + "-no" },
        );
    }
    changed.edges.push({ from: id, port: p, to });
  }
  const positions = { ...layout };
  for (const [key, pos] of Object.entries(layout))
    if (pos.x >= b.x && key !== from)
      positions[key] = { ...pos, x: pos.x + 310 };
  positions[id] = { x: b.x, y: b.y };
  positions[id + "-" + (kind === "review" ? "reject" : "no")] = {
    x: b.x + 310,
    y: Math.max(a.y, b.y) + 500,
  };
  if (kind !== "review")
    positions[id + "-unknown"] = { x: b.x, y: Math.max(a.y, b.y) + 265 };
  return { graph: compile(changed).graph, layout: positions };
}
