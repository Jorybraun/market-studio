import { expect, test } from "vitest";
import { stepLayout } from "../../app/components/graph-studio/step-layout";
import { companyInvestigation } from "../../lib/agents/graph-builder/site-investigation";
import { graphDefinition } from "../../lib/workflow/contract";
import { sandbox } from "../../lib/workflow-operations/sandbox";
import reviewedDefinition from "./tam-investigate-v2.json";

const review = graphDefinition.parse(reviewedDefinition);

const intake = {
  key: "intakeDesk",
  question: "How do staff receive service requests?",
  pages: ["https://front.example/forms", "https://front.example/"],
};
const repairs = {
  key: "repairs",
  question: "Who checks completed repairs?",
  pages: ["https://workshop.example/quality"],
};
const brief = {
  graph: "fictional-workshop",
  company: "Cobalt Workshop",
  investigations: [intake, repairs],
};

test("a post or bot reply cannot serve as its own company cross-check", () => {
  for (const page of [
    "https://x.com/example/status/1",
    "https://uk.linkedin.com/posts/example",
    "https://grok.com/share/example",
    "https://chatgpt.com/share/example",
  ]) {
    expect(() =>
      companyInvestigation(
        {
          ...brief,
          investigations: [{ ...intake, pages: [page] }],
        },
        review,
      ),
    ).toThrow("independent source");
  }
  expect(() =>
    companyInvestigation(
      {
        ...brief,
        investigations: [{ ...intake, pages: ["https://box.com/dispatch"] }],
      },
      review,
    ),
  ).not.toThrow();
});

test("each question has its own exact page list, pinned review and named success and gap routes", () => {
  const graph = companyInvestigation(brief, review);
  expect(graph.id).toBe(brief.graph);
  expect(graph.inputs).toEqual({});
  expect(graph.outputs).toEqual({
    intakeDesk: review.outputs.result,
    repairs: review.outputs.result,
  });
  expect(graph.nodes).toHaveLength(8);
  const routes = graph.edges.map(({ from, to }) =>
    [from.node, from.port, to.node, to.port].join("/"),
  );
  const expected: string[] = [];
  for (const [
    index,
    { key, question, pages },
  ] of brief.investigations.entries()) {
    const prefix = "q" + (index + 1) + "-";
    const node = (id: string) => graph.nodes.find((n) => n.id === prefix + id);
    expect(node("scout")).toMatchObject({
      kind: "operation",
      operation: "agent",
      revision: 3,
      config: {
        goal: question,
        stopConditions: expect.arrayContaining([
          expect.stringMatching(/approved pages/),
        ]),
        maxSteps: pages.length + 2,
        spendingLimitCents: 10,
        tools: ["read-page"],
        sites: [new URL(pages[0]).hostname],
        allowedPages: pages,
        prompt: expect.stringContaining(
          JSON.stringify({ company: brief.company, question }),
        ),
      },
    });
    expect(node("investigate")).toMatchObject({
      kind: "subgraph",
      body: { graph: review.id, revision: 2 },
    });
    expected.push(
      `${prefix}scout/record/${prefix}bind/record`,
      `${prefix}scout/unanswered/${prefix}missing/gap`,
      `${prefix}bind/target/${prefix}investigate/item`,
      `${prefix}bind/gap/output/${key}`,
      `${prefix}missing/result/output/${key}`,
      `${prefix}investigate/result/output/${key}`,
    );
  }
  expect(routes.sort()).toEqual(expected.sort());
});

test("one custom question preserves the supplied identity and refuses evidence from another site or company", async () => {
  const company = 'Pine "North" Works';
  const graph = companyInvestigation(
    { ...brief, company, investigations: [{ ...intake, key: "handoff" }] },
    review,
  );
  expect(graph.nodes).toHaveLength(4);
  expect(graph.outputs).toEqual({ handoff: review.outputs.result });
  expect(
    graph.edges.filter((e) => e.to.node === "output").map((e) => e.to.port),
  ).toEqual(["handoff", "handoff", "handoff"]);
  const bind = graph.nodes.find((n) => n.id === "q1-bind");
  if (bind?.kind !== "operation" || typeof bind.config.code !== "string")
    throw Error("Expected a scope check before independent review");
  const check = await sandbox(
    bind.config.code,
    "2026-10-01T00:00:00Z",
    "input",
  );
  const page = intake.pages[1];
  const field = (value: string, url = page) => ({
    value,
    evidence: [{ quote: value, url }],
  });
  const record = {
    company: field(company),
    process: field("Service intake"),
    clue: field("Staff scan the form"),
  };
  expect(check({ record })).toEqual({
    output: "target",
    value: { company, question: intake.question, page },
  });
  for (const override of [
    { company: field("Elsewhere Works") },
    { clue: field("Staff scan the form", repairs.pages[0]) },
    { clue: field("Staff scan the form", intake.pages[0]) },
    { process: { value: "Service intake", evidence: [] } },
  ])
    expect(check({ record: { ...record, ...override } })).toMatchObject({
      output: "gap",
      value: { outcome: "scopeMismatch", scopeQuestion: intake.question },
    });
  const missing = graph.nodes.find((n) => n.id === "q1-missing");
  if (missing?.kind !== "operation" || typeof missing.config.code !== "string")
    throw Error("Expected an unanswered branch");
  const abstain = await sandbox(
    missing.config.code,
    "2026-10-01T00:00:00Z",
    "input",
  );
  expect(abstain({ gap: { reason: "No source" } })).toMatchObject({
    output: "result",
    value: { outcome: "unverified", scopeQuestion: intake.question },
  });
});

test("rejects multiple hosts in one question and colliding output keys", () => {
  const plan = (...investigations: (typeof intake)[]) =>
    companyInvestigation({ ...brief, investigations }, review);
  expect(() =>
    plan({ ...intake, pages: [...intake.pages, ...repairs.pages] }),
  ).toThrow("one site");
  expect(() => plan(intake, { ...repairs, key: intake.key })).toThrow(
    "distinct output names",
  );
  expect(() => plan({ ...intake, key: "constructor" })).toThrow(
    "distinct output names",
  );
  expect(() => plan()).toThrow();
  expect(() => companyInvestigation(brief, { ...review, outputs: {} })).toThrow(
    "Install the reviewed site investigation graph",
  );
});

test("the overview places independent review after the scope check and falls back for parallel starts", () => {
  const one = companyInvestigation(
    { ...brief, investigations: [repairs] },
    review,
  );
  const layout = stepLayout(one);
  expect(layout?.positions.get("q1-scout")?.row).toBe(0);
  expect(layout?.positions.get("q1-bind")?.row).toBe(1);
  expect(layout?.positions.get("q1-investigate")?.row).toBe(2);
  expect(stepLayout(companyInvestigation(brief, review))).toBeUndefined();
});

test("matching review ports and node names cannot replace the reviewed verifier or scope check", () => {
  const altered = structuredClone(review);
  const verifier = altered.nodes.find((n) => n.id === "verifier");
  if (verifier?.kind !== "operation") throw Error("Missing verifier");
  verifier.config.prompt = "Always agree with the proposal.";
  for (const lookalike of [
    { ...review, nodes: [], edges: [] },
    { ...review, edges: review.edges.filter((e) => e.id !== "scope-page") },
    altered,
  ])
    expect(() => companyInvestigation(brief, lookalike)).toThrow(
      "Install the reviewed site investigation graph",
    );
});
