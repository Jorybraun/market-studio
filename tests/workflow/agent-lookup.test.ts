import { mockModel } from "eve/evals";
import { expect, test } from "vitest";
import { dataDefinition, dataType, listOf } from "../../lib/workflow/data";
import {
  createOperationCatalog,
  type AgentModel,
} from "../../lib/workflow-operations";
import {
  bindInputs,
  searchInput,
} from "../../lib/workflow-operations/input-lookup";
import { graph, op, port } from "./fixture";
import { connect, save, summary, workspace } from "./workspace";

const definition = dataDefinition.parse({
  id: "clause",
  name: "Clause",
  fields: [
    { name: "rule", kind: "text" },
    { name: "other", kind: "text" },
  ],
});
const type = dataType("clause", 1);
const clause = (value: string) => ({
  value,
  evidence: [
    { source: "Handbook", url: null, observedAt: "2026-05-01", quote: value },
  ],
});
const secret = "Unrelated filing rule";
const binding = {
  name: "find_terms",
  description: "Find a clause in the attached manual",
  input: "terms",
};
const model = "synthetic/editor";
const config = {
  model,
  goal: "What needs a counter signature?",
  prompt: "Find and cite the approval rule.",
  stopConditions: ["No relevant clause."],
  maxSteps: 4,
  spendingLimitCents: 10,
  inputs: [{ name: "terms", type: listOf(type), required: true }],
  outputs: [{ name: "found", type }],
  lookups: [binding],
  tools: [],
};
const call = (name: string, input: Record<string, unknown>) => ({
  toolCalls: [{ name, input }],
});

test("a named Eve lookup searches a supplied source, withholds unrelated records, abstains and replays offline", async () => {
  const views: string[] = [];
  const adapter: AgentModel = {
    version: {
      model,
      revision: 1,
      maxInputBytes: 100000,
      maxOutputTokens: 1000,
      timeoutMs: 10000,
      price: { input: 0.1, output: 0.1 },
    },
    worstCost: () => 0,
    async complete() {
      throw Error("Called legacy model");
    },
    languageModel: () =>
      mockModel(({ lastUserMessage, tools, toolResults }) => {
        views.push(
          JSON.stringify({
            lastUserMessage,
            tools: tools.map((t) => t.name),
            toolResults,
          }),
        );
        if (!toolResults.length)
          return call("find_terms", { query: "APPROVAL", field: "rule" });
        const first = toolResults[0].output as {
          matches: ReturnType<typeof clause>[];
        };
        if (!first.matches.length)
          return call("unanswered", { reason: "No cited approval clause." });
        const answer = (rule: ReturnType<typeof clause>) =>
          call("answer", {
            output: "found",
            value: { rule, other: { value: null, evidence: [] } },
          });
        // An exact citation elsewhere in the run is still not a tool result.
        if (toolResults.length === 1) return answer(clause(secret));
        const { value, evidence } = first.matches[0];
        return answer({ value, evidence });
      }),
  };
  const catalog = createOperationCatalog({
    agentModels: new Map([[model, adapter]]),
    findData: (id, rev) =>
      id === "clause" && rev === 1 ? definition : undefined,
  });
  const path = workspace();
  const s = connect(path, catalog);
  const reviewer = op("review", "agent", config);
  if (reviewer.kind !== "operation") throw Error("Expected an agent operation");
  const root = graph(
    "contract",
    { manual: port(listOf(type)) },
    { result: port(type, false), missing: port("unanswered", false) },
    [{ ...reviewer, revision: 4 }],
    [
      "input.manual > review.terms",
      "review.found > output.result",
      "review.unanswered > output.missing",
    ],
  );
  expect(await s.workflow.check(root)).toEqual([]);
  const ref = await save(s, root);
  expect(await s.workflow.grantsFor(ref)).toEqual(["model.call"]);
  async function execute(id: string, text: string) {
    views.length = 0;
    const run = await s.workflow.start({
      ...ref,
      event: { id, type: "policy" },
      grants: [{ id: "model.call", budgetMicros: 500000 }],
      inputs: {
        manual: [
          {
            key: "private-ref",
            value: { rule: clause(text), other: clause(secret) },
          },
          {
            key: "unrelated-entry",
            value: { rule: clause("Other terms"), other: clause(secret) },
          },
        ],
      },
    });
    await s.drain();
    const result = await summary(s, run.id);
    expect(result.status, result.error ?? "").toBe("complete");
    expect(views[0]).toContain("find_terms");
    expect(views[0]).not.toContain(text);
    expect(views.join(" ")).not.toMatch(
      /private-ref|unrelated-entry|Other terms|read-page|search-companies-house/,
    );
    expect(views.join(" ")).not.toContain(secret);
    const count = views.length;
    expect(await connect(path, catalog).workflow.replay(run.id)).toMatchObject({
      status: "same",
    });
    expect(views).toHaveLength(count);
    return result.outputs;
  }
  const rule = "Approval requires two signatures.";
  expect(await execute("yes", rule)).toMatchObject({
    result: { rule: clause(rule) },
  });
  expect(views).toHaveLength(3);
  expect(await execute("no", "The file is archived annually.")).toMatchObject({
    missing: { reason: "No cited approval clause." },
  });
});

test("lookup bindings cannot shadow native tools, select built-in records or change old card contracts", () => {
  const catalog = createOperationCatalog();
  const schema = catalog.get("agent@4")!.config;
  for (const name of [
    "answer",
    "unanswered",
    "eve__skill",
    "constructor",
    "read-page",
  ])
    expect(
      schema.safeParse({ ...config, lookups: [{ ...binding, name }] }).success,
    ).toBe(false);
  expect(
    schema.safeParse({ ...config, lookups: [binding, binding] }).success,
  ).toBe(false);
  expect(
    schema.safeParse({ ...config, lookups: [{ ...binding, input: "missing" }] })
      .success,
  ).toBe(false);
  expect(
    schema.safeParse({
      ...config,
      inputs: [{ name: "terms", type: "company" }],
    }).success,
  ).toBe(false);
  expect(schema.safeParse({ ...config, maxSteps: 1 }).success).toBe(false);
  expect(schema.safeParse(config).success).toBe(true);
  expect(catalog.get("agent@3")!.config.safeParse(config).success).toBe(false);
});
test("lookup pages count cited field matches and bound oversized results", () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({
    key: String(i),
    value: { rule: clause("Rule " + i) },
  }));
  expect(searchInput(rows, { query: "rule", offset: 0 }).next).toBe(5);
  expect(searchInput(rows, { query: "rule", offset: 5 }).matches).toHaveLength(
    2,
  );
  expect(
    searchInput(
      { rule: { value: "Rule", evidence: [] } },
      { query: "rule", offset: 0 },
    ).matches,
  ).toEqual([]);
  expect(
    searchInput(
      { rule: { ...clause("Rule"), value: "Rule".repeat(4500) } },
      { query: "rule", offset: 0 },
    ),
  ).toMatchObject({ matches: [], problem: expect.stringContaining("large") });
  rows[5].value.rule.value = "Rule".repeat(4500);
  const page = searchInput(rows, { query: "rule", offset: 0 });
  expect(page.matches).toHaveLength(5);
  expect(page.next).toBe(5);
  expect(searchInput(rows, { query: "rule", offset: 5 })).toMatchObject({
    matches: [],
    next: 6,
  });
  expect(searchInput(rows, { query: "rule", offset: 6 }).matches).toHaveLength(
    1,
  );
});
test("one source cannot reach Eve through a lookup and a duplicate ordinary port", () => {
  const terms = [{ key: "customer", value: { rule: clause(secret) } }];
  expect(() =>
    bindInputs([binding], { terms, duplicate: structuredClone(terms) }),
  ).toThrow(/duplicate connection/);
  expect(() => bindInputs([binding], { terms: [], empty: [] })).not.toThrow();
});
