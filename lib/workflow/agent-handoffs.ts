import type { GraphDefinition } from "./contract";

// Each agent can emit exactly one port. A path records the port choices
// required to reach a card, including choices made by distant ancestors.
type Path = ReadonlyMap<string, string>;
export function agentHandoffProblems(graph: GraphDefinition): string[] {
  const agents = new Map(
    graph.nodes.flatMap((n) =>
      n.kind === "operation" &&
      (n.operation === "agent" || n.operation === "company-specialist")
        ? [[n.id, n] as const]
        : [],
    ),
  );
  if (!agents.size) return [];
  const pending = new Set(agents.keys());
  const paths = new Map<string, Path[]>();
  const issues = readerProblems(graph);
  let remaining = 50000;
  const compatible = (a: Path, b: Path) => {
    if (--remaining < 0)
      throw Error(
        "Too many agent route combinations. Split the handoffs into smaller graphs.",
      );
    for (const [id, route] of a)
      if (b.has(id) && b.get(id) !== route) return false;
    return true;
  };
  // Graph inputs can arrive together. Non-agent operations have their own
  // dispatch rules, so leave those to the runtime contract.
  function check(id: string) {
    const node = agents.get(id);
    const inputs = node?.config.inputs;
    const optional = new Set(
      Array.isArray(inputs)
        ? inputs.flatMap((p) =>
            p &&
            typeof p === "object" &&
            !Array.isArray(p) &&
            p.required === false
              ? [p.name]
              : [],
          )
        : [],
    );
    // Sending the same source to both a search and a plain port would
    // expose the whole input. Compare endpoints before any values exist.
    const bindings = node?.config.lookups;
    const searches = new Set(
      Array.isArray(bindings)
        ? bindings.flatMap((b) =>
            b &&
            typeof b === "object" &&
            !Array.isArray(b) &&
            typeof b.input === "string"
              ? [b.input]
              : [],
          )
        : [],
    );
    const delivery = new Map<string, boolean>();
    const groups = new Map<string, Path[]>();
    const outside = new Set<string>();
    for (const { from, to } of graph.edges) {
      if (to.node !== id) continue;
      if (searches.size) {
        const source = from.node + "." + from.port;
        const search = searches.has(to.port);
        if (delivery.has(source) && delivery.get(source) !== search)
          issues.push(
            id +
              " receives " +
              source +
              " as both a lookup and a plain input. Remove the duplicate wire.",
          );
        delivery.set(source, search);
      }
      const upstream =
        from.node === "input"
          ? [new Map<string, string>()]
          : paths.get(from.node);
      if (!upstream) {
        outside.add(to.port);
        continue;
      }
      const next = upstream.map((path) =>
        from.node === "input" ? path : new Map(path).set(from.node, from.port),
      );
      const previous = groups.get(to.port) ?? [];
      if (previous.some((a) => next.some((b) => compatible(a, b))))
        issues.push(
          id +
            "." +
            to.port +
            " can receive two values at once. Use separate inputs for parallel agents.",
        );
      groups.set(to.port, [...previous, ...next]);
    }
    if (id === "output")
      for (const [name, port] of Object.entries(graph.outputs))
        if (!port.required) optional.add(name);
    let active: Path[] = [new Map()];
    for (const [input, alternatives] of groups) {
      if (optional.has(input) || outside.has(input)) continue;
      const joined: Path[] = [];
      for (const path of active)
        for (const alternative of alternatives) {
          if (!compatible(path, alternative)) continue;
          joined.push(new Map([...path, ...alternative]));
          if (joined.length > 256)
            throw Error(
              "Too many paths into " +
                id +
                ". Split the handoffs into smaller graphs.",
            );
        }
      if (!joined.length) {
        issues.push(
          id +
            " needs mutually exclusive routes at once. Send alternatives to the same input or make the other input optional.",
        );
        active = [];
        break;
      }
      active = joined;
    }
    paths.set(id, active);
  }
  try {
    while (pending.size) {
      const id = [...pending].find(
        (target) =>
          !graph.edges.some(
            (e) => e.to.node === target && pending.has(e.from.node),
          ),
      );
      if (!id)
        return [
          ...issues,
          "Agent handoffs form a cycle. Use an explicit bounded loop.",
        ];
      pending.delete(id);
      check(id);
    }
    check("output");
  } catch (error) {
    issues.push(
      error instanceof Error
        ? error.message
        : "Could not check agent handoffs.",
    );
  }
  return issues;
}

// The same preflight applies to hand edits, nested bodies, MCP and Eve.
// Saved cards retain their schema and can still replay from their journals.
function readerProblems(graph: GraphDefinition) {
  const problems: string[] = [];
  for (const node of graph.nodes) {
    if (node.kind !== "operation" || node.operation !== "agent") continue;
    const { tools, sites, allowedPages } = node.config;
    const reads = Array.isArray(tools) && tools.includes("read-page");
    const hasInput = graph.edges.some((edge) => edge.to.node === node.id);
    if (!hasInput && node.revision >= 3 && node.config.maxSteps === 1)
      problems.push(
        node.id + " needs a step to read and a separate step to answer.",
      );
    if (
      reads &&
      Array.isArray(sites) &&
      sites.length &&
      Array.isArray(allowedPages)
    ) {
      for (const address of allowedPages) {
        const host =
          typeof address === "string" && URL.parse(address)?.hostname;
        if (
          !host ||
          !sites.some(
            (site) =>
              typeof site === "string" &&
              (host === site.toLowerCase() ||
                host.endsWith("." + site.toLowerCase())),
          )
        ) {
          problems.push(
            node.id + " has an assigned page outside its allowed sites.",
          );
          break;
        }
      }
    }
    if (
      reads &&
      !(Array.isArray(sites) && sites.length) &&
      !(Array.isArray(allowedPages) && allowedPages.length)
    )
      problems.push(
        "Scope page reads for " + node.id + " to approved sites or pages",
      );
    if (
      node.revision >= 3 &&
      !reads &&
      Array.isArray(allowedPages) &&
      allowedPages.length
    )
      problems.push("Only page readers can have page assignments");
    if (
      node.revision >= 3 &&
      !reads &&
      !(Array.isArray(tools) && tools.includes("search-companies-house")) &&
      !graph.edges.some(
        (e) =>
          e.to.node === node.id &&
          (e.from.node === "input"
            ? Object.hasOwn(graph.inputs, e.from.port)
            : e.from.port !== "unanswered"),
      )
    )
      problems.push(node.id + " needs an evidence input or a read tool");
  }
  return problems;
}
