import { expect, test } from "vitest";
import { compare, type Execution } from "../../lib/evals/metrics";
import {
  digest,
  freezeSuite,
  type AgentVersion,
  type EvalExample,
  type EvalSuite,
  type Result,
} from "../../lib/evals/suite";

const supported: Result = { state: "supported", valueHash: digest("fixture") };
const unknown: Result = { state: "unknown", valueHash: null };

function example(
  id: string,
  split: EvalExample["split"] = "test",
): EvalExample {
  return {
    id,
    split,
    companyId: "company-" + id,
    publisherId: "publisher-" + id,
    sourceId: "source-" + id,
    sourceRevision: "1",
    connectorRevision: "1",
    documentId: id,
    runId: "run",
    receiptId: "receipt-" + id,
    documentType: "page",
    documentHash: digest("document-" + id),
    origin: "fixture",
    observedAt: "2026-11-01T00:00:00.000Z",
    eventTime: null,
    inputHash: digest(id),
    coverage: "complete",
    gold: { first: { labeler: "alex", expected: supported } },
  };
}

function evaluate(
  examples: EvalExample[],
  checks: Execution["grades"][number]["checks"],
  primary: EvalSuite["gate"]["primary"],
  minGain: number,
  currentHits: number,
  candidateHits: number,
) {
  const suite = freezeSuite({
    id: "fixture",
    revision: 1,
    role: checks.role,
    cutoff: "2026-12-01T00:00:00.000Z",
    examples: [
      example("train", "train"),
      example("dev", "development"),
      ...examples,
    ],
    gate: {
      primary,
      minGain,
      minCoverage: 0,
      maxCostMicros: 100,
      maxLatencyMs: 10,
      minCitationSupport: 1,
      minCitationCompleteness: 1,
      maxFalseAcceptance: 0,
      minContradictionRecall: 1,
    },
  });
  function version(id: string): AgentVersion {
    return {
      id,
      role: checks.role,
      instructionsHash: digest(id),
      model: "fixture",
      toolGrants: [],
      contextTokens: 100,
      maxCostMicros: 10,
      outputSchemaHash: digest("schema"),
      refusalPolicy: "abstain",
    };
  }
  function run(versionId: string, hits: number): Execution {
    return {
      versionId,
      grades: examples.map((row, index) => ({
        exampleId: row.id,
        inputHash: row.inputHash,
        prediction: index < hits ? supported : unknown,
        citation: "supported",
        costMicros: 1,
        latencyMs: 1,
        checks,
      })),
    };
  }
  return compare(
    suite,
    "test",
    version("current"),
    version("candidate"),
    run("current", currentHits),
    run("candidate", candidateHits),
  );
}

test("a planner only gains from a new independent publisher", () => {
  const original = example("original");
  const copy = { ...example("copy"), publisherId: original.publisherId };
  const rows = [original, copy, example("independent")];
  const checks = {
    role: "source-planner",
    terms: true,
    paidCallsApproved: true,
    coverageDisclosed: true,
  } as const;
  const syndicated = evaluate(rows, checks, "usefulSources", 1, 1, 2);
  expect(syndicated.current.metrics.usefulSources).toBe(1);
  expect(syndicated.candidate.metrics.usefulSources).toBe(1);
  expect(syndicated.gain).toBe(0);
  expect(syndicated.blocks).toEqual(["insufficient gain"]);

  const independent = evaluate(rows, checks, "usefulSources", 1, 1, 3);
  expect(independent.gain).toBe(1);
  expect(independent.blocks).toEqual([]);

  // A second publisher on the original source doesn't make a copy novel.
  const shared = { ...example("shared"), sourceId: original.sourceId };
  const mixed = evaluate(
    [original, shared, copy],
    checks,
    "usefulSources",
    1,
    2,
    3,
  );
  expect(mixed.gain).toBe(0);
  expect(mixed.blocks).toEqual(["insufficient gain"]);
});

test("recall from eight to nine of ten meets an exact ten-point floor", () => {
  const rows = Array.from({ length: 10 }, (_, index) => example(String(index)));
  const checks = {
    role: "reader",
    negation: true,
    dates: true,
    injection: true,
  } as const;
  const exact = evaluate(rows, checks, "recall", 0.1, 8, 9);
  expect(exact.current.metrics.recall).toBe(0.8);
  expect(exact.candidate.metrics.recall).toBe(0.9);
  expect(exact.blocks).toEqual([]);
  expect(exact.gain).toBe(0.1);

  const higher = evaluate(rows, checks, "recall", 0.10000000000000002, 8, 9);
  expect(higher.blocks).toEqual(["insufficient gain"]);
});
