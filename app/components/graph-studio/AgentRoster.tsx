import { Bot, ChevronRight } from "lucide-react";
import type {
  GraphDefinition,
  GraphNode,
} from "../../../lib/workflow/contract";
import { operationOf, words, type RunSnapshot, type Workspace } from "./model";

type Agent = Extract<GraphNode, { kind: "operation" }>;
type Card = {
  node: Agent;
  inside: string[];
  path: string[];
  description: string;
};

export function AgentRoster({
  graph,
  run,
  companyKey,
  workspace,
  resolve,
  open,
  viewing,
}: {
  graph: GraphDefinition;
  run?: RunSnapshot;
  companyKey?: string | null;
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
  const all = run?.specialistHandoffs ?? [];
  const handoffs =
    companyKey === undefined
      ? all
      : all.filter((h) => companyKey !== null && h.accountId === companyKey);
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
      {handoffs.length > 0 && (
        <section aria-label="Specialist handoffs">
          <h3>Specialist handoffs</h3>
          <small>
            {run?.dataMode === "test" ? "Fictional test data · " : ""}Research
            suggestions for review
          </small>
          {handoffs.map((h, index) => (
            <details key={JSON.stringify([h.accountId, h.specialist, index])}>
              <summary>
                {h.company} · {words(h.specialist)} →{" "}
                {h.route ? words(h.route) : "Abstained"}
              </summary>
              <p>{h.reason}</p>
              <p>Unknown — {h.unknown}</p>
              <p>
                <strong>Next check</strong> · {h.nextCheck}
              </p>
              {h.citations.map((c) => (
                <div key={c.claimId}>
                  <blockquote>{c.excerpt}</blockquote>
                  <a href={c.url} target="_blank" rel="noreferrer">
                    {new URL(c.url).hostname}
                  </a>
                  <small>
                    {c.fixture && "Fixture · "}
                    {c.verdict === "contradicted"
                      ? "Contrary passage"
                      : "Supported passage"}{" "}
                    · {c.dated?.slice(0, 10) ?? "Undated"} · Observed{" "}
                    {c.observedAt.slice(0, 10)}
                  </small>
                </div>
              ))}
            </details>
          ))}
        </section>
      )}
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
            {typeof node.config.goal === "string" && (
              <span>{node.config.goal}</span>
            )}
            {tools.length > 0 && <small>{tools.join(" · ")}</small>}
            {typeof node.config.maxSteps === "number" &&
              typeof node.config.spendingLimitCents === "number" && (
                <small>
                  {node.config.maxSteps} steps · Up to $
                  {(node.config.spendingLimitCents / 100).toFixed(2)}
                </small>
              )}
          </button>
        );
      })}
    </section>
  );
}
