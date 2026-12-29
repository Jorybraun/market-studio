import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import type { GraphDefinition, GraphNode, OperationCatalog } from "./contract";
import { nodePorts, type Library } from "./graph";

// Only port presence crosses the scheduler. Values, private item keys,
// decisions, failures and receipts stay in the invocation's Studio host.
const channels = Annotation.Root({
  $invocation: Annotation<number>(),
  $ports: Annotation<Record<string, string[]>>({
    reducer: (previous, update) => ({ ...previous, ...update }),
    default: () => ({}),
  }),
  $stopped: Annotation<boolean>({
    reducer: (a, b) => a || b,
    default: () => false,
  }),
});
type State = typeof channels.State;
type Update = typeof channels.Update;
type Step = (node: GraphNode, skipped: boolean) => Promise<string[]>;
type Stop = { index: number; error: unknown };

// Studio IDs cannot contain "$". LangGraph reserves object prototype keys.
const name = (id: string) =>
  Object.hasOwn(Object.prototype, id) ? "$card." + id : id;
const skipped = (id: string) => "$skip." + id;
const settled = (id: string) => "$settled." + id;

/** Compile a validated revision. A cached body can execute concurrently for
 * different items. No value or callback survives the invocation that owns it.
 */
export function compileWorkflow(
  definition: GraphDefinition,
  library: Library,
  catalog: OperationCatalog,
) {
  const builder = new StateGraph<typeof channels, State, Update, string>(
    channels,
  );
  const calls = new Map<number, { step: Step; stops: Stop[] }>();
  let serial = 0;
  const branches = new Map<string, GraphNode[]>();
  const barriers = new Set<string>();
  const required = new Map<string, string[]>();
  const incoming = new Map(
    definition.nodes.map(
      (node) =>
        [
          node.id,
          definition.edges.filter((edge) => edge.to.node === node.id),
        ] as const,
    ),
  );
  const sources = new Map(
    [...incoming].map(([id, edges]) => [
      id,
      [
        ...new Set(
          edges.map((e) => e.from.node).filter((id) => id !== "input"),
        ),
      ],
    ]),
  );
  // A barrier adds two internal steps. Align a one-parent sibling at the
  // same depth with it, so neither can suppress the other by pausing first.
  // This is static spacing only. LangGraph decides readiness and routing.
  const depths = new Map<string, number>();
  function depth(id: string): number {
    const known = depths.get(id);
    if (known !== undefined) return known;
    const value = 1 + Math.max(0, ...sources.get(id)!.map(depth));
    depths.set(id, value);
    return value;
  }
  const joined = new Set(
    [...sources].flatMap(([id, parents]) =>
      parents.length > 1 ? [depth(id)] : [],
    ),
  );
  for (const [index, node] of definition.nodes.entries()) {
    const ports = nodePorts(node, library, catalog);
    required.set(
      node.id,
      Object.keys(ports.inputs).filter((p) => ports.inputs[p].required),
    );
    const visit =
      (skip: boolean) =>
      async (state: State): Promise<Update> => {
        if (state.$stopped) return {};
        const call = calls.get(state.$invocation)!;
        try {
          const fired = await call.step(node, skip);
          return { $ports: { [node.id]: fired } };
        } catch (error) {
          // A thrown task would cancel its siblings. Let this superstep drain,
          // block successor work and return the original signal to Studio.
          call.stops.push({ index, error });
          return { $stopped: true };
        }
      };
    builder.addNode(name(node.id), visit(false));
    builder.addNode(skipped(node.id), visit(true));
  }

  // A single predecessor routes directly to each eligible card. An
  // unselected route schedules only a skipped trace, never the operation.
  // A join needs one barrier arrival from each distinct predecessor, even
  // when one path is longer or returns no value for an optional input.
  const branch = (from: string, to: GraphNode) => {
    const targets = branches.get(from) ?? [];
    targets.push(to);
    branches.set(from, targets);
  };
  for (const node of definition.nodes) {
    const parents = sources.get(node.id)!;
    if (!parents.length) branch(START, node);
    else if (parents.length === 1 && !joined.has(depth(node.id))) {
      branch(name(parents[0]), node);
      branch(skipped(parents[0]), node);
    } else {
      for (const parent of parents) {
        if (barriers.has(parent)) continue;
        barriers.add(parent);
        builder.addNode(settled(parent), () => ({}));
        builder.addEdge(name(parent), settled(parent));
        builder.addEdge(skipped(parent), settled(parent));
      }
      const join = "$join." + node.id;
      builder.addNode(join, () => ({}));
      builder.addEdge(parents.map(settled), join);
      branch(join, node);
    }
  }
  for (const [from, targets] of branches) {
    builder.addConditionalEdges(
      from,
      (state: State) => {
        if (state.$stopped) return [];
        return targets.map(({ id }) => {
          const supplied = new Set(
            incoming
              .get(id)!
              .flatMap(({ from, to }) =>
                state.$ports[from.node]?.includes(from.port) ? [to.port] : [],
              ),
          );
          return required.get(id)!.every((port) => supplied.has(port))
            ? name(id)
            : skipped(id);
        });
      },
      targets.flatMap(({ id }) => [name(id), skipped(id)]),
    );
  }
  for (const { id } of definition.nodes) {
    if (!branches.has(name(id)) && !barriers.has(id)) {
      builder.addEdge(name(id), END);
      builder.addEdge(skipped(id), END);
    }
  }
  const graph = builder.compile({ name: definition.id, checkpointer: false });
  return {
    graph,
    async invoke(inputs: string[], step: Step, maxConcurrency: number) {
      // Studio never opts in to ambient LangSmith tracing.
      if (
        [
          "LANGSMITH_TRACING",
          "LANGCHAIN_TRACING",
          "LANGSMITH_TRACING_V2",
          "LANGCHAIN_TRACING_V2",
        ].some((flag) => process.env[flag] === "true")
      )
        throw Error(
          "Disable external LangGraph tracing before running Studio.",
        );
      const key = ++serial;
      const stops: Stop[] = [];
      calls.set(key, { step, stops });
      try {
        // The host signal gates every actual operation. Cancelling invoke
        // itself could release a lease while a sibling is still committing.
        const result = await graph.invoke(
          { $invocation: key, $ports: { input: inputs }, $stopped: false },
          {
            maxConcurrency,
            recursionLimit: definition.nodes.length * 3 + 4,
            callbacks: [],
          },
        );
        if (
          !stops.length &&
          definition.nodes.some((n) => !Object.hasOwn(result.$ports, n.id))
        )
          throw Error("LangGraph did not settle every workflow card.");
        return stops;
      } finally {
        calls.delete(key);
      }
    },
  };
}
