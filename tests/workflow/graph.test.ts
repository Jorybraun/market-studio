import { describe, expect, test } from "vitest";
import type { GraphDefinition } from "../../lib/workflow/contract";
import { checkGraph, nodePorts } from "../../lib/workflow/graph";
import {
  add,
  body,
  both,
  catalogOf,
  climb,
  graph,
  maybe,
  number,
  op,
  port,
  review,
  threshold,
} from "./fixture";

const catalog = catalogOf(add, both, review, threshold);
const at = (...definitions: GraphDefinition[]) =>
  definitions.map((definition) => ({ revision: 1, definition }));
const score = graph(
  "score",
  { item: number, bonus: number },
  { result: number },
  [op("sum", "both")],
  ["input.item > sum.a", "input.bonus > sum.b", "sum.out > output.result"],
);
const each = { maxItems: 10, concurrency: 2, onItemFailure: "collect" };

describe("nodePorts", () => {
  test("derives loop ports from its body", () => {
    const node = body("climb", "loop", "climb", { maxIterations: 3 });
    expect(nodePorts(node, at(climb), catalog)).toEqual({
      inputs: { state: number },
      outputs: { complete: maybe, exhausted: maybe },
    });
  });

  test("wraps foreach items and results and passes constants through", () => {
    const node = body("scores", "foreach", "score", each);
    expect(nodePorts(node, at(score), catalog)).toEqual({
      inputs: { items: port("Item<number>[]"), bonus: number },
      outputs: { results: port("ItemResult<number>[]") },
    });
  });

  test.each([
    ["loop", score, { maxIterations: 2 }, 'loop body needs a "state" input'],
    ["foreach", climb, each, 'foreach body needs an "item" input'],
  ] as const)("rejects an unsuitable %s body", (kind, child, rest, message) => {
    const node = body("bad", kind, child.id, rest);
    expect(() => nodePorts(node, at(child), catalog)).toThrow(message);
  });
});

describe("checkGraph", () => {
  const branch = (
    edges: string[],
    nodes = [op("check", "threshold", { min: 1 })],
  ) => graph("branch", { in: number }, { out: number }, nodes, edges);
  const valid = [
    "input.in > check.in",
    "check.high > output.out",
    "check.low > output.out",
  ];
  const issues = (definition: GraphDefinition) =>
    checkGraph(definition, [], catalog);

  test("accepts exclusive branches that merge on one input", () => {
    expect(issues(branch(valid))).toEqual([]);
    expect(issues(climb)).toEqual([]);
  });

  test.each([
    [valid.slice(0, 2), 'Node "check": connect route "low"'],
    [valid.slice(1), 'Node "check": connect required input "in"'],
    [
      [...valid, "check.maybe > output.out"],
      'Edge "e3": unknown output "check.maybe"',
    ],
    [[...valid, "input.in > gone.in"], 'Edge "e3": unknown input "gone.in"'],
    [[...valid, valid[0]], 'Edge "e3": duplicate connection'],
  ])("names the node or edge at fault: %j", (edges, message) => {
    expect(issues(branch(edges))).toEqual([message]);
  });

  test("rejects mismatched types, configs and unknown pins", () => {
    const typed = branch(valid);
    typed.inputs.in = port("text");
    expect(issues(typed)).toEqual(['Edge "e0": cannot connect text to number']);
    expect(issues(branch(valid, [op("check", "missing")]))).toEqual([
      'Node "check": unknown operation missing@1',
    ]);
    expect(issues(branch(valid, [op("check", "threshold")]))).toEqual([
      expect.stringMatching(/^Node "check": .*expected number/s),
    ]);
    expect(issues(branch(valid, [body("check", "subgraph", "gone")]))).toEqual([
      'Node "check": unknown graph gone@1',
    ]);
  });

  test("rejects cycles without blaming the steps after them", () => {
    const definition = graph(
      "cycle",
      { in: number },
      { out: number },
      [op("a", "both"), op("b", "add", { by: 1 }), op("c", "add", { by: 1 })],
      [
        "input.in > a.a",
        "a.out > b.in",
        "b.out > a.b",
        "b.out > c.in",
        "c.out > output.out",
      ],
    );
    expect(issues(definition)).toEqual([
      'Node "a": cycle; use a loop node for feedback',
      'Node "b": cycle; use a loop node for feedback',
    ]);
  });

  test("rejects direct and indirect recursion", () => {
    const wrap = (id: string, child: string) =>
      graph(
        id,
        { in: number },
        { out: number },
        [body("child", "subgraph", child)],
        ["input.in > child.in", "child.out > output.out"],
      );
    const check = (...definitions: GraphDefinition[]) =>
      checkGraph(definitions[0], at(...definitions), catalog);
    expect(check(wrap("a", "a"))).toEqual([
      'Node "child": recursive graph a → a',
    ]);
    expect(check(wrap("a", "b"), wrap("b", "c"), wrap("c", "a"))).toEqual([
      'Node "child": recursive graph a → b → c → a',
    ]);
    expect(check(wrap("a", "b"), wrap("b", "c"), wrap("c", "b"))).toEqual([
      'Node "child": recursive graph a → b → c → b',
    ]);
  });

  test("lets siblings share a body", () => {
    const definition = graph(
      "twice",
      { in: number },
      { out: number },
      ["one", "two"].map((id) =>
        body(id, "loop", "climb", { maxIterations: 2 }),
      ),
      [
        "input.in > one.state",
        "one.complete > two.state",
        "one.exhausted > two.state",
        "two.complete > output.out",
        "two.exhausted > output.out",
      ],
    );
    expect(checkGraph(definition, at(climb), catalog)).toEqual([]);
  });
});
