import { Bot, ChevronRight } from "lucide-react";
import type {
  GraphDefinition,
  GraphNode,
} from "../../../lib/workflow/contract";
import { operationOf, type Workspace } from "./model";

type Agent = Extract<GraphNode, { kind: "operation" }>;
type Card = {
  node: Agent;
  inside: string[];
  path: string[];
  description: string;
};

export function AgentRoster({
  graph,
  workspace,
  resolve,
  open,
  viewing,
}: {
  graph: GraphDefinition;
  workspace: Workspace;
  resolve: (id: string, revision: number) => GraphDefinition | undefined;
  open: (path: string[], id: string) => void;
  viewing: boolean;
}) {
  const cards: Card[] = [];
  const seen = new Set<string>();
  // Draft graphs can be incomplete or recursive. Show the first route to
  // each shared definition rather than expanding the entire execution tree.
  function collect(
    definition: GraphDefinition,
    path: string[],
    inside: string[],
  ) {
    for (const node of definition.nodes) {
      if (node.kind === "operation") {
        const entry = operationOf(node, workspace);
        if (entry?.effect === "model")
          cards.push({ node, path, inside, description: entry.description });
      } else {
        const key = node.body.graph + "@" + node.body.revision;
        if (seen.has(key)) continue;
        seen.add(key);
        const nested = resolve(node.body.graph, node.body.revision);
        if (nested)
          collect(nested, [...path, node.id], [...inside, node.title]);
      }
    }
  }
  collect(graph, [], []);
  return (
    <section className="gs-trace" aria-label="Agent cards">
      <div>
        <h3>Agents in this graph</h3>
        <p>
          {viewing
            ? "Pinned to the recorded run."
            : "Open a card to edit its latest draft. A saved parent keeps its pinned revision."}
        </p>
      </div>
      {!cards.length && (
        <p>No agent cards yet. Add an agent or ask Eve to design one.</p>
      )}
      {cards.map(({ node, inside, path, description }) => {
        const tools = Array.isArray(node.config.tools)
          ? node.config.tools.filter((t) => typeof t === "string")
          : [];
        return (
          <button
            key={[...path, node.id].join("/")}
            className="gs-roster-card"
            onClick={() => open(path, node.id)}
          >
            <small>{inside.join(" / ") || graph.name}</small>
            <strong>
              <Bot size={16} />
              {node.title}
              <ChevronRight size={15} />
            </strong>
            <span>
              {typeof node.config.prompt === "string"
                ? node.config.prompt
                : node.brief || description}
            </span>
            {tools.length > 0 && <small>{tools.join(" · ")}</small>}
          </button>
        );
      })}
    </section>
  );
}
