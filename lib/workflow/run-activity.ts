import { z } from "zod";
import type { Queryable } from "../db/sql";
import type { GraphDefinition, GraphNode, TraceEvent } from "./contract";
import type { Library } from "./graph";
import type { Manifest } from "./manifest";
import type { Effect } from "./storage";

export const activityPath = z
  .array(z.string().regex(/^(?:[a-z][a-z0-9-]{0,63}|item:\*|pass:\*)$/))
  .min(1)
  .max(32);

type Observation = Pick<
  TraceEvent,
  "sequence" | "attempt" | "status" | "path"
> &
  Partial<Pick<TraceEvent, "port">>;
type Effects = {
  modelCalls: number;
  sourceReads: number;
  other: number;
  done: number;
  started: number;
  unknown: number;
  reportedCostMicros: number;
  unpriced: number;
};
const empty = (): Effects => ({
  modelCalls: 0,
  sourceReads: 0,
  other: 0,
  done: 0,
  started: 0,
  unknown: 0,
  reportedCostMicros: 0,
  unpriced: 0,
});

type Group = {
  path: string;
  category: "modelCalls" | "sourceReads" | "other";
  state: Effect["state"];
  calls: number;
  retries: number;
  unpriced: number;
  reported: number;
  reserved: number;
};

// Never select effect keys, inputs, response values, notes or receipts. One
// row in the journal is one recorded attempt, including an unresolved attempt.
export async function readActivity(db: Queryable, id: string) {
  const rows = await db.many<Group>(
    `select path,case when grant_id='model.call' then 'modelCalls'
       when grant_id in ('source.read','companies-house.read') then 'sourceReads'
       else 'other' end category,state,count(*) calls,
      sum(case when attempt>1 then 1 else 0 end) retries,
      sum(case when cost is null then 1 else 0 end) unpriced,
      sum(coalesce(cost,0)) reported,
      sum(case when cost is null then reserved else 0 end) reserved
      from workflow_effects where run=? group by path,category,state`,
    id,
  );
  const effects = { ...empty(), reservedMicros: 0 };
  for (const row of rows) {
    count(effects, row);
    effects.reservedMicros += Number(row.reserved);
  }
  return { effects, rows };
}

function count(effects: Effects, row: Group) {
  effects[row.category] += Number(row.calls);
  effects[row.state] += Number(row.calls);
  effects.unpriced += Number(row.unpriced);
  effects.reportedCostMicros += Number(row.reported);
}

type Pins = {
  root: GraphDefinition;
  library: Library;
  revision: number;
  manifest: Manifest;
};
type Card = {
  path: string[];
  graph: string;
  revision: number;
  operation: string;
  operationRevision: number;
  invocations: number;
  skipped: number;
  maxAttempt: number;
  retries: number;
  effects: Effects;
  incoming: Incoming[];
  omittedIncoming: number;
};

type Incoming = {
  from: string;
  port: string;
  input: string;
  emitted: number;
  otherExit: number;
  sourceSkipped: number;
  unresolved: number;
};

// This is a trace of the source port for each recorded receiving invocation.
// A sibling may emit even if another required input causes the receiver to
// skip. Neither a read by the receiver nor a claim's provenance follows.
function incomingRoutes(
  graph: GraphDefinition,
  card: Card,
  receivers: Observation[],
  recorded: Map<string, Observation>,
) {
  const operations = new Set(
    graph.nodes.filter((n) => n.kind === "operation").map((n) => n.id),
  );
  const wiredPorts = new Map<string, Set<string>>();
  for (const { from } of graph.edges) {
    const ports = wiredPorts.get(from.node) ?? new Set<string>();
    ports.add(from.port);
    wiredPorts.set(from.node, ports);
  }
  const edges = graph.edges.filter(
    ({ from, to }) => to.node === card.path.at(-1) && operations.has(from.node),
  );
  // Bound work before joining potentially large batches.
  card.omittedIncoming = Math.max(0, edges.length - 8);
  for (const { from, to } of edges.slice(0, 8)) {
    const counts: Incoming = {
      from: from.node,
      port: from.port,
      input: to.port,
      emitted: 0,
      otherExit: 0,
      sourceSkipped: 0,
      unresolved: 0,
    };
    for (const receiver of receivers) {
      // Join on the concrete parent, including the exact item and pass.
      // Only the declared endpoints and counts leave this function.
      const source = recorded.get(
        JSON.stringify([...receiver.path.slice(0, -1), from.node]),
      );
      if (!source || source.sequence >= receiver.sequence) counts.unresolved++;
      else if (source.status === "skipped" && source.port === null)
        counts.sourceSkipped++;
      else if (
        source.status !== "complete" ||
        !source.port ||
        !wiredPorts.get(from.node)?.has(source.port)
      )
        counts.unresolved++;
      else if (source.port === from.port) counts.emitted++;
      else counts.otherExit++;
    }
    card.incoming.push(counts);
  }
}

// A parent never inherits its child's effects. Follow the specific body at
// every occurrence, including when two different parents use the same graph.
function locate(pins: Pins, concrete: readonly string[]) {
  const path: string[] = [];
  let graph = pins.root,
    revision = pins.revision;
  for (let i = 0; i < concrete.length; i++) {
    const nodes: GraphNode[] = graph.nodes.filter((n) => n.id === concrete[i]);
    if (nodes.length !== 1) return;
    const node = nodes[0];
    path.push(node.id);
    if (node.kind === "operation") {
      if (i !== concrete.length - 1) return;
      const key = graph.id + "@" + revision + "/" + node.id;
      if (!/^[a-f0-9]{64}$/.test(pins.manifest.operations[key] ?? "")) return;
      return {
        definition: graph,
        path,
        graph: graph.id,
        revision,
        operation: node.operation,
        operationRevision: node.revision,
      };
    }
    if (node.kind === "foreach") {
      const item = concrete[++i];
      if (!item?.startsWith("item:") || item.length <= 5 || item.length > 205)
        return;
      path.push("item:*");
    }
    if (node.kind === "loop") {
      const pass = concrete[++i];
      if (
        !/^pass:[1-9][0-9]*$/.test(pass) ||
        Number(pass.slice(5)) > node.maxIterations
      )
        return;
      path.push("pass:*");
    }
    const matches = pins.library.filter(
      ({ definition, revision }) =>
        definition.id === node.body.graph && revision === node.body.revision,
    );
    if (matches.length !== 1) return;
    graph = matches[0].definition;
    revision = matches[0].revision;
  }
}

function pathKey(raw: string) {
  try {
    const path: unknown = JSON.parse(raw);
    if (Array.isArray(path) && path.every((p) => typeof p === "string"))
      return JSON.stringify(path);
  } catch {
    /* A malformed path must not put its text into a response. */
  }
  return "";
}

export function cardActivity(
  pins: Pins,
  events: readonly Observation[],
  groups: readonly Group[],
  focus: readonly string[] = [],
) {
  const latest = new Map<string, Observation>();
  const tied = new Set<string>();
  for (const event of events) {
    const key = JSON.stringify(event.path);
    const previous = latest.get(key);
    if (!previous || event.sequence > previous.sequence) {
      latest.set(key, event);
      tied.delete(key);
    } else if (event.sequence === previous.sequence) tied.add(key);
  }
  const cards = new Map<string, Card>();
  const byInvocation = new Map<string, Card>();
  const recorded = new Map<string, Observation>();
  const instances = new Map<
    Card,
    { graph: GraphDefinition; events: Observation[] }
  >();
  for (const [key, event] of latest) {
    if (tied.has(key)) continue;
    const location = locate(pins, event.path);
    if (!location) continue;
    const { definition, ...pin } = location;
    recorded.set(key, event);
    const group = JSON.stringify(pin.path);
    const card: Card = cards.get(group) ?? {
      ...pin,
      incoming: [],
      omittedIncoming: 0,
      invocations: 0,
      skipped: 0,
      maxAttempt: 0,
      retries: 0,
      effects: empty(),
    };
    card.invocations++;
    if (event.status === "skipped") card.skipped++;
    else {
      card.maxAttempt = Math.max(card.maxAttempt, event.attempt);
      byInvocation.set(key, card);
    }
    cards.set(group, card);
    const batch = instances.get(card) ?? {
      graph: definition,
      events: [] as Observation[],
    };
    batch.events.push(event);
    instances.set(card, batch);
  }
  // Join before masking keys. An orphan from one item cannot borrow the
  // identity of another, even when their grouped paths are identical.
  const unattributed = empty();
  for (const row of groups) {
    const card = byInvocation.get(pathKey(row.path));
    count(card?.effects ?? unattributed, row);
    if (card) card.retries += Number(row.retries);
  }

  const rank = (card: Card) => {
    const e = card.effects;
    const matches = focus.every((part, i) => part === card.path[i]);
    return (matches ? 0 : 4) + (e.unknown ? 0 : e.started ? 1 : e.done ? 2 : 3);
  };
  const rows = [...cards.values()].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      a.path.join("/").localeCompare(b.path.join("/"), "en"),
  );
  const visible: Card[] = [];
  const omitted = empty();
  // Bound the serialized payload independently of the trace's route limit.
  // Keep counting all remaining effects, even if a single path is too deep.
  let available = 11000;
  for (const row of rows) {
    const size = () => Buffer.byteLength(JSON.stringify(row)) + 1;
    if (visible.length < 40 && size() <= available) {
      const batch = instances.get(row)!;
      incomingRoutes(batch.graph, row, batch.events, recorded);
      while (row.incoming.length && size() > available) {
        row.incoming.pop();
        row.omittedIncoming++;
      }
    }
    const bytes = size();
    if (visible.length < 40 && bytes <= available) {
      visible.push(row);
      available -= bytes;
    } else
      for (const key of Object.keys(omitted) as (keyof Effects)[])
        omitted[key] += row.effects[key];
  }
  return {
    scope:
      "Operation attempts grouped across items and passes, including retries. Incoming counts describe direct operation exits per recorded receiving step, even when skipped. Limits can stop a card before a journal entry. Input use, delivery and evidence quality are unverified.",
    cards: visible,
    omittedCards: rows.length - visible.length,
    omitted,
    unattributed,
    ambiguousInvocations: tied.size,
  };
}
export type RunActivity = ReturnType<typeof cardActivity>;
