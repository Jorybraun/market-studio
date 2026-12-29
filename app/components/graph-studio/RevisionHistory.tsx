"use client";
import { useState } from "react";
import type { GraphDefinition } from "../../../lib/workflow/contract";
import { graphEdits, CardEdits } from "./GraphChanges";
import {
  digest,
  graphKey,
  grantsFor,
  nodeKey,
  titleOf,
  type Context,
  type SavedGraph,
} from "./model";

// Only follow pinned bodies. A newer child or an unsaved child draft has no
// bearing on which permissions this historical workflow needs.
function dependencies(root: GraphDefinition, context: Context) {
  const grants = new Set<string>();
  const pins = new Set<string>();
  const incomplete = new Set<string>();
  function visit(graph: GraphDefinition) {
    for (const node of graph.nodes) {
      if (node.kind === "operation") {
        if (!context.ports[nodeKey(node)]?.grants) incomplete.add(node.title);
        else for (const grant of grantsFor(node, context)) grants.add(grant);
        continue;
      }
      const ref = graphKey(node.body.graph, node.body.revision);
      if (pins.has(ref)) continue;
      pins.add(ref);
      const body = context.revisions[ref];
      if (body) visit(body);
      else incomplete.add(ref);
    }
  }
  visit(root);
  return { grants, pins, incomplete };
}

export function eventSources(definition: GraphDefinition) {
  return definition.nodes.flatMap((node) =>
    node.kind === "operation" && node.operation === "event"
      ? [
          String(node.config.event || "Unnamed event") +
            " · " +
            String(node.config.data || "Missing type"),
        ]
      : [],
  );
}

function details(definition: GraphDefinition) {
  return [
    ...Object.entries(definition.inputs).map(
      ([name, port]) =>
        "In · " +
        name +
        " · " +
        port.type +
        (port.required ? "" : " (optional)"),
    ),
    ...Object.entries(definition.outputs).map(
      ([name, port]) =>
        "Out · " +
        name +
        " · " +
        port.type +
        (port.required ? "" : " (optional)"),
    ),
  ].sort();
}

function wires(definition: GraphDefinition, ids: Set<string>) {
  const label = ({ node, port }: { node: string; port: string }) =>
    titleOf(node, definition) + " · " + port;
  return definition.edges
    .filter((edge) => ids.has(edge.id))
    .map((edge) => label(edge.from) + " → " + label(edge.to));
}

function Lines({ title, lines }: { title: string; lines: string[] }) {
  if (!lines.length) return null;
  return (
    <div>
      <h4>{title}</h4>
      <ul>
        {lines.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
    </div>
  );
}

export function RevisionHistory({
  saved,
  context,
  blocked,
  load,
}: {
  saved: SavedGraph;
  context: Context;
  blocked?: string;
  load: (revision: number) => void;
}) {
  const { definition: latest, revision } = saved;
  const { revisions } = context;
  const choices = Object.entries(revisions)
    .flatMap(([key, definition]) => {
      if (definition.id !== latest.id) return [];
      const n = Number(key.slice(latest.id.length + 1));
      return n > 0 && n < revision && graphKey(latest.id, n) === key ? [n] : [];
    })
    .sort((a, b) => b - a);
  const [selection, setSelection] = useState(choices[0]);
  const prior = revisions[graphKey(latest.id, selection)];
  if (!prior || !choices.includes(selection))
    return (
      <p className="gs-note">
        Save a second revision to compare versions of this graph.
      </p>
    );
  const same = digest(latest) === digest(prior);
  const edits = graphEdits(latest, prior);
  const from = eventSources(latest),
    to = eventSources(prior);
  const before = dependencies(latest, context),
    after = dependencies(prior, context);
  const added = (a: Set<string>, b: Set<string>) =>
    [...a].filter((item) => !b.has(item)).sort();
  const pin = (ref: string) =>
    (revisions[ref]?.name ?? ref.split("@")[0]) + " r" + ref.split("@")[1];
  const current = details(latest),
    earlier = details(prior);
  const reason =
    blocked || (same ? "These revisions have the same workflow." : undefined);
  return (
    <section className="gs-config gs-versions" aria-label="Saved versions">
      <label>
        Compare latest r{revision} with
        <select
          value={selection}
          onChange={(e) => setSelection(Number(e.target.value))}
        >
          {choices.map((n) => (
            <option key={n} value={n}>
              r{n} · {revisions[graphKey(latest.id, n)].name}
            </option>
          ))}
        </select>
      </label>
      <div>
        <h4>Changes if you load r{selection}</h4>
        <p>
          Cards · {edits.added.length} added · {edits.edited.size} edited ·{" "}
          {edits.removed.length} removed
        </p>
        <p>
          Connections · {edits.addedWires.size} added ·{" "}
          {edits.changedWires.size} rewired · {edits.removedWires.size} removed
        </p>
      </div>
      {!same && (from.length > 0 || to.length > 0) && (
        <div className="gs-listener-warning">
          <h4>Check event listeners before saving</h4>
          <p>Saving changes how Studio handles future events.</p>
          <p>
            Latest r{revision} · {from.join(", ") || "No listener"}
          </p>
          <p>
            Draft from r{selection} · {to.join(", ") || "No listener"}
          </p>
        </div>
      )}
      <Lines
        title="Use child revisions"
        lines={added(after.pins, before.pins).map(pin)}
      />
      <Lines
        title="Stop using child revisions"
        lines={added(before.pins, after.pins).map(pin)}
      />
      {before.incomplete.size || after.incomplete.size ? (
        <p>
          Some steps could not be checked. Review permissions again before
          running.
        </p>
      ) : (
        <>
          <Lines
            title="Additional access needed"
            lines={added(after.grants, before.grants)}
          />
          <Lines
            title="Access no longer needed"
            lines={added(before.grants, after.grants)}
          />
        </>
      )}
      {edits.renamed && (
        <p>
          Name · {latest.name} → {prior.name}
        </p>
      )}
      <Lines
        title="Added cards"
        lines={edits.added.map((node) => node.title)}
      />
      <Lines
        title="Removed cards"
        lines={edits.removed.map((node) => node.title)}
      />
      <CardEdits
        key={selection}
        edits={edits.edited}
        fromLabel={"Latest r" + revision}
        toLabel={"From r" + selection}
      />
      <Lines
        title="Current connections"
        lines={wires(latest, edits.changedWires)}
      />
      <Lines
        title={"Connections from r" + selection}
        lines={wires(prior, edits.changedWires)}
      />
      <Lines title="Added connections" lines={wires(prior, edits.addedWires)} />
      <Lines
        title="Removed connections"
        lines={wires(latest, edits.removedWires)}
      />
      <Lines
        title="Added ports"
        lines={earlier.filter((p) => !current.includes(p))}
      />
      <Lines
        title="Removed ports"
        lines={current.filter((p) => !earlier.includes(p))}
      />
      {JSON.stringify(latest.dashboard) !== JSON.stringify(prior.dashboard) && (
        <p>Dashboard settings or pinned sources change.</p>
      )}
      <p>
        Loading keeps the original child revisions and uses the current layout
        where possible. Previous runs stay unchanged.
      </p>
      {reason ? (
        <p role="status">{reason}</p>
      ) : (
        <p>
          Save separately to create r{revision + 1}. Nothing runs when you load
          a draft.
        </p>
      )}
      <div className="gs-version-action">
        <button
          type="button"
          disabled={!!reason}
          onClick={() => load(selection)}
        >
          Load r{selection} as draft
        </button>
      </div>
    </section>
  );
}
