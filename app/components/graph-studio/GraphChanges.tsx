import type {
  GraphDefinition,
  GraphNode,
} from "../../../lib/workflow/contract";

// Compare the effective cards, not the model's description of its patch.
// A patch can replace the same card more than once.
function fields(node: GraphNode) {
  const entries = new Map<string, unknown>(Object.entries(node));
  if (node.kind === "operation") {
    entries.delete("config");
    for (const [name, value] of Object.entries(node.config))
      entries.set("config." + name, value);
  }
  return entries;
}

function cardEdits(previous: Map<string, GraphNode>, after: GraphNode[]) {
  const edited = new Map<
    string,
    { title: string; changes: { key: string; from: unknown; to: unknown }[] }
  >();
  for (const next of after) {
    const old = previous.get(next.id);
    if (!old) continue;
    const prior = fields(old);
    const proposed = fields(next);
    const changes = [];
    for (const key of new Set([...prior.keys(), ...proposed.keys()])) {
      const from = prior.get(key);
      const to = proposed.get(key);
      if (JSON.stringify(from) !== JSON.stringify(to))
        changes.push({ key, from, to });
    }
    if (changes.length) edited.set(next.id, { title: next.title, changes });
  }
  return edited;
}

export function CardEdits({
  edits,
  fromLabel = "Current",
  toLabel = "Proposed",
}: {
  edits: ReturnType<typeof cardEdits>;
  fromLabel?: string;
  toLabel?: string;
}) {
  const show = (value: unknown) =>
    value === undefined
      ? "Not set"
      : value === ""
        ? "Empty"
        : typeof value === "string"
          ? value
          : JSON.stringify(value, null, 2);
  return Array.from(edits, ([id, { title, changes }]) => (
    <details className="gs-assignment" key={id} open={edits.size === 1}>
      <summary>Changes {title}</summary>
      {changes.map(({ key, from, to }) => (
        <div className="gs-compare" key={key}>
          <h4>{key === "brief" ? "Card brief" : key}</h4>
          <div>
            <small>{fromLabel}</small>
            <p>{show(from)}</p>
          </div>
          <div>
            <small>{toLabel}</small>
            <p>{show(to)}</p>
          </div>
        </div>
      ))}
    </details>
  ));
}

export function graphEdits(before: GraphDefinition, after: GraphDefinition) {
  const old = new Map(before.nodes.map((n) => [n.id, n]));
  const next = new Set(after.nodes.map((n) => n.id));
  const wires = (d: GraphDefinition) =>
    new Map(
      d.edges.map((e) => [
        e.id,
        [e.from.node, e.from.port, e.to.node, e.to.port].join("."),
      ]),
    );
  const from = wires(before),
    to = wires(after);
  return {
    added: after.nodes.filter((n) => !old.has(n.id)),
    removed: before.nodes.filter((n) => !next.has(n.id)),
    edited: cardEdits(old, after.nodes),
    addedWires: new Set([...to.keys()].filter((id) => !from.has(id))),
    removedWires: new Set([...from.keys()].filter((id) => !to.has(id))),
    changedWires: new Set(
      [...to.keys()].filter(
        (id) => from.has(id) && to.get(id) !== from.get(id),
      ),
    ),
    renamed: before.name !== after.name,
  };
}
export type Edits = ReturnType<typeof graphEdits>;
