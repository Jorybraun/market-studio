import { agentHandoffProblems } from "../../workflow/agent-handoffs";
export { agentHandoffProblems };
import type { GraphDefinition } from "../../workflow/contract";
import { baseType, dataRef, listOf } from "../../workflow/data";

// The explicit agent-graph action promises connected cards, not independent
// model calls that happen to share a graph output.
export function connectedAgents(graph: GraphDefinition) {
  const agents = graph.nodes.filter(
    (n) =>
      n.kind === "operation" &&
      n.operation === "agent" &&
      (n.revision === 3 || n.revision === 4),
  );
  if (agents.length < 2 || agents.length !== graph.nodes.length) return false;
  const reached = new Set([agents[0].id]);
  for (const id of reached)
    for (const { from, to } of graph.edges) {
      if (
        from.node === "input" ||
        to.node === "output" ||
        from.port === "unanswered"
      )
        continue;
      if (from.node === id) reached.add(to.node);
      if (to.node === id) reached.add(from.node);
    }
  return agents.every((n) => reached.has(n.id));
}

// Recheck the actual graph offered for review. A separately submitted
// patch cannot borrow the authority of a previously composed team.
export function agentGraphProblems(graph: GraphDefinition): string[] {
  const problems = agentHandoffProblems(graph);
  if (!connectedAgents(graph))
    problems.push(
      "Link the agents with typed handoffs. Unrelated cards cannot form one agent graph.",
    );
  for (const [name, { type }] of Object.entries(graph.inputs)) {
    const base = baseType(type);
    if (!dataRef(base) || (type !== base && type !== listOf(base)))
      problems.push(
        "Use a typed record or record list for graph input " + name + ".",
      );
  }
  return problems;
}
