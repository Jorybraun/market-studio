import { mockModel } from "eve/evals";
import { expect, test } from "vitest";
import type { Proposal } from "../../app/components/graph-studio/model";
import { handle } from "../../lib/workflow-api";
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

test("approving one Eve goal edit changes the actual lookup and leaves the first run replayable", async () => {
  const queries: string[] = [];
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
      mockModel(({ lastUserMessage, toolResults }) => {
        if (!toolResults.length) {
          const { goal } = JSON.parse(lastUserMessage!);
          queries.push(goal);
          return call("find_terms", { query: goal, field: "rule" });
        }
        const { matches } = toolResults[0].output as {
          matches: ReturnType<typeof clause>[];
        };
        if (!matches.length)
          return call("unanswered", {
            reason: "No cited clause for this term.",
          });
        const { value, evidence } = matches[0];
        return call("answer", {
          output: "found",
          value: {
            rule: { value, evidence },
            other: { value: null, evidence: [] },
          },
        });
      }),
  };
  const dependencies = {
    agentModels: new Map([[model, adapter]]),
    findData: (id: string, rev: number) =>
      id === "clause" && rev === 1 ? definition : undefined,
  };
  const catalog = createOperationCatalog(dependencies);
  const s = connect(workspace(), catalog);
  await s.storage.saveData(definition, 0);
  const reviewer = op("review", "agent", {
    ...config,
    goal: "approval",
    prompt: "Search for the supplied term and quote the relevant rule.",
  });
  if (reviewer.kind !== "operation") throw Error("Expected an agent");
  const card = { ...reviewer, revision: 4 };
  const root = graph(
    "policy",
    { manual: port(listOf(type)) },
    { result: port(type, false), missing: port("unanswered", false) },
    [card],
    [
      "input.manual > review.terms",
      "review.found > output.result",
      "review.unanswered > output.missing",
    ],
  );
  const source = clause("Two signatures for authorization");
  const inputs = {
    manual: [{ key: "file", value: { rule: source, other: clause(secret) } }],
  };
  async function run(ref: { graph: string; revision: number }) {
    const { id } = await s.workflow.start({
      ...ref,
      event: { id: "same-input", type: "policy" },
      inputs,
      grants: [{ id: "model.call", budgetMicros: 500000 }],
    });
    await s.drain();
    const result = await summary(s, id);
    expect(result.status, result.error ?? "").toBe("complete");
    return { id, outputs: result.outputs };
  }
  const first = await run(await save(s, root));
  expect(first.outputs).toMatchObject({
    missing: { reason: "No cited clause for this term." },
  });
  const edited = { ...card, config: { ...card.config, goal: "authorization" } };
  const graphBuilderModel = () =>
    mockModel(({ toolResults, lastUserMessage }) => {
      expect(JSON.stringify({ toolResults, lastUserMessage })).not.toContain(
        source.value,
      );
      if (!toolResults.length) return call("inspect_workflow", {});
      if (toolResults.length === 1) return call("inspect_run", {});
      if (toolResults.length === 2) {
        expect(toolResults[1].output).toMatchObject({
          routes: expect.arrayContaining([
            expect.objectContaining({ port: "unanswered" }),
          ]),
        });
        return call("validate_workflow", {
          summary:
            "The card abstained. Test the operator's alternative term on the same manual.",
          assumptions: [
            "The original term may be missing. Compare the cited passage before relying on it.",
          ],
          changes: [{ type: "replaceNode", node: edited }],
          subgraphs: [],
          data: [],
        });
      }
      const { draft } = toolResults.at(-1)!.output as { draft: string };
      return call("propose_workflow", { draft });
    });
  const preview = (await handle(
    { ...s, catalog, dependencies, models: { missing: [], graphBuilderModel } },
    {
      op: "propose",
      workspace: crypto.randomUUID(),
      layout: {},
      definition: root,
      goal: "Try the vendor's term authorization if the first run did not answer.",
      reviewRun: first.id,
    },
    new AbortController().signal,
  )) as Proposal;
  expect(preview.preview).toEqual({ ...root, nodes: [edited] });
  expect(await s.storage.revisions(root.id)).toHaveLength(1);
  expect(await s.storage.runs()).toHaveLength(1);
  expect(queries).toEqual(["approval"]);
  const second = await run(await s.workflow.save(preview.preview, 1));
  expect(second.outputs).toMatchObject({ result: { rule: source } });
  expect(second.id).not.toBe(first.id);
  for (const { id } of [first, second])
    expect(await s.workflow.replay(id)).toMatchObject({ status: "same" });
  expect(queries).toEqual(["approval", "authorization"]);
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
