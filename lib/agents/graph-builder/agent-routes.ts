import { agentHandoffProblems } from "../../workflow/agent-handoffs";
export { agentHandoffProblems };
import type { GraphDefinition, GraphNode } from "../../workflow/contract";
import { baseType, dataRef, listOf } from "../../workflow/data";

export function teamAgent(node: GraphNode) {
  return (
    node.kind === "operation" &&
    node.operation === "agent" &&
    (node.revision === 3 || node.revision === 4)
  );
}

// Sources and review steps can surround a team. They cannot replace a
// handoff between agents, even when two agents read the same document.
function connectionProblem(graph: GraphDefinition) {
  const agents = graph.nodes.filter(teamAgent).map((node) => node.id);
  if (agents.length < 2)
    return "Keep at least two connected agent cards from the team. Use an agent output as another agent's typed input.";

  const neighbors = new Map(
    graph.nodes.map(({ id }) => [id, new Set<string>()]),
  );
  for (const { from, to } of graph.edges) {
    if (from.port === "unanswered") continue;
    const left = neighbors.get(from.node);
    const right = neighbors.get(to.node);
    if (left && right) {
      left.add(to.node);
      right.add(from.node);
    }
  }

  function reachable(allowed: Set<string>) {
    const seen = new Set([agents[0]]);
    for (const id of seen)
      for (const other of neighbors.get(id)!)
        if (allowed.has(other)) seen.add(other);
    return seen;
  }
  const team = reachable(new Set(agents));
  const detached = agents.filter((id) => !team.has(id));
  if (detached.length)
    return (
      "No typed handoff connects " +
      detached.slice(0, 3).join(", ") +
      " to " +
      [...team].slice(0, 2).join(", ") +
      ". Target an agent ID and input in one group from a cited output in the other. Shared sources, graph outputs and unanswered exits do not link agents."
    );
  const linked = reachable(new Set(neighbors.keys()));
  const unrelated = graph.nodes.find((node) => !linked.has(node.id));
  if (unrelated)
    return (
      "Unrelated card " +
      unrelated.id +
      ". Connect its evidence or result to the team containing " +
      agents[0] +
      " or remove it."
    );
}

export function connectedAgents(graph: GraphDefinition) {
  return !connectionProblem(graph);
}

// Recheck the actual graph offered for review. A separately submitted
// patch cannot borrow the authority of a previously composed team.
export function agentGraphProblems(graph: GraphDefinition): string[] {
  const problems = agentHandoffProblems(graph);
  const issue = connectionProblem(graph);
  if (issue) problems.push(issue);
  for (const [name, { type }] of Object.entries(graph.inputs)) {
    const base = baseType(type);
    if (!dataRef(base) || (type !== base && type !== listOf(base)))
      problems.push(
        "Use a typed record or record list for graph input " + name + ".",
      );
  }
  return problems;
}
