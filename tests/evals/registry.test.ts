import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, test } from "vitest";
import {
  EvalRegistry,
  freezeSuite,
  splitExamples,
  type EvalSuite,
  type EvalExample,
  type AgentVersion,
  type Result,
  type Execution,
} from "../../lib/evals";

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const yes: Result = {
  state: "supported",
  valueHash: hash("twelve targets per month"),
};
const no: Result = { state: "contradicted", valueHash: null };
const unknown: Result = { state: "unknown", valueHash: null };
const human = () => ({ kind: "operator" as const, id: "reviewer" });
const agent = () => ({ kind: "agent" as const, id: "candidate" });

function example(
  id: string,
  split: EvalExample["split"],
  expected: Result = yes,
): EvalExample {
  return {
    id,
    split,
    companyId: "GB:00" + id,
    publisherId: "publisher-" + id,
    sourceId: "site-" + id,
    sourceRevision: "1",
    connectorRevision: "2",
    documentId: id,
    runId: "run-1",
    receiptId: "receipt-" + id,
    documentType: "page",
    documentHash: hash("doc-" + id),
    origin: "fixture",
    observedAt: "2026-11-10T00:00:00.000Z",
    eventTime: null,
    inputHash: hash(id),
    coverage: "complete",
    gold: { first: { labeler: "alex", expected } },
  };
}

function suite(prefix = ""): EvalSuite {
  return {
    id: "cases" + prefix,
    revision: 1,
    cutoff: "2026-12-07T00:00:00.000Z",
    role: "reader",
    examples: [
      example(prefix + "train", "train"),
      example(prefix + "dev", "development"),
      example(prefix + "a", "test"),
      example(prefix + "b", "test"),
      example(prefix + "c", "test", no),
      example(prefix + "d", "test", unknown),
    ],
    gate: {
      primary: "f1",
      minGain: 0.1,
      minCoverage: 0.5,
      maxCostMicros: 40,
      maxLatencyMs: 100,
      minCitationSupport: 1,
      minCitationCompleteness: 1,
      maxFalseAcceptance: 0,
      minContradictionRecall: 1,
    },
  };
}

function version(
  id: string,
  role: AgentVersion["role"] = "reader",
): AgentVersion {
  return {
    id,
    role,
    instructionsHash: hash(id),
    model: "model-1",
    toolGrants: [],
    contextTokens: 2048,
    maxCostMicros: 20,
    outputSchemaHash: hash("schema"),
    refusalPolicy: "require evidence",
  };
}

function run(
  s: EvalSuite,
  versionId: string,
  predictions: Result[],
  split: "development" | "test" = "test",
): Execution {
  return {
    versionId,
    grades: s.examples
      .filter((e) => e.split === split)
      .map((e, i) => ({
        exampleId: e.id,
        inputHash: e.inputHash,
        prediction: predictions[i],
        citation: "supported",
        costMicros: 10,
        latencyMs: 100,
        checks:
          s.role === "reader"
            ? { role: s.role, negation: true, dates: true, injection: true }
            : s.role === "verifier"
              ? { role: s.role, independent: true, exactPassage: true }
              : {
                  role: s.role,
                  terms: true,
                  paidCallsApproved: true,
                  coverageDisclosed: true,
                },
      })),
  };
}
const open: DatabaseSync[] = [];
afterEach(() => {
  for (const db of open.splice(0)) if (db.isOpen) db.close();
});
function database(path = ":memory:") {
  const db = new DatabaseSync(path);
  open.push(db);
  return db;
}

function setup(s = suite(), db = database()) {
  const registry = new EvalRegistry(db, human);
  const proposal = new EvalRegistry(db, agent);
  registry.baseline(version("current", s.role));
  proposal.propose(version("candidate", s.role));
  const key = registry.register(s);
  const current = run(s, "current", [yes, unknown, no, unknown]);
  const candidate = run(s, "candidate", [yes, yes, no, unknown]);
  function shadow() {
    return registry.shadow(
      key,
      run(s, "current", [unknown], "development"),
      run(s, "candidate", [yes], "development"),
    );
  }
  function review() {
    shadow();
    return registry.review(key, current, candidate);
  }
  return { registry, proposal, key, current, candidate, shadow, review, db };
}

test("eval_split_has_no_company_or_publisher_overlap", () => {
  const rows = suite().examples;
  rows[1].companyId = rows[0].companyId;
  rows[2].publisherId = rows[1].publisherId;
  const grouped = splitExamples(rows, "seed");
  expect(new Set(grouped.slice(0, 3).map((r) => r.split)).size).toBe(1);
  expect(splitExamples([...rows].reverse(), "seed").reverse()).toEqual(grouped);
  expect(new Set(grouped.map((r) => r.split)).size).toBe(3);
  freezeSuite({ ...suite(), examples: grouped });
  expect(() => splitExamples(rows.slice(0, 4), "seed")).toThrow(/independent/);
  for (const field of [
    "companyId",
    "publisherId",
    "inputHash",
    "documentHash",
  ] as const) {
    const s = suite();
    s.examples[2][field] = s.examples[1][field];
    expect(() => freezeSuite(s)).toThrow(/overlap/);
  }
});

test("late evidence, open-search absence and unresolved disagreement fail closed", () => {
  const s = suite();
  const row = s.examples[0];
  row.eventTime = "2026-11-01T00:00:00.000Z";
  row.observedAt = "2026-12-07T00:00:00.001Z";
  expect(() => freezeSuite(s)).toThrow(/cutoff/);
  row.observedAt = s.cutoff;
  row.coverage = "limited";
  row.gold.first.expected = { state: "not_observed", valueHash: null };
  expect(() => freezeSuite(s)).toThrow(/complete/);
  row.gold.first.expected = unknown;
  row.gold.second = { labeler: "alex", expected: yes };
  expect(() => freezeSuite(s)).toThrow(/distinct/);
  row.gold.second.labeler = "sam";
  expect(() => freezeSuite(s)).toThrow(/resolution/);
  row.gold.resolution = {
    by: "sam",
    reason: "independently checked cited unit",
    expected: yes,
  };
  expect(freezeSuite(s).examples[0].gold.resolution?.expected).toEqual(yes);
});

test("eval_corrections_do_not_mutate_frozen_labels", () => {
  const s = suite();
  const { registry, key, db } = setup(s);
  expect(registry.register(s)).toBe(key);
  s.gate.minGain = 0;
  expect(() => registry.register(s)).toThrow(/already frozen/);
  const revision = suite("fresh");
  revision.examples[1].publisherId = s.examples[0].publisherId;
  expect(() => registry.register(revision)).toThrow(/overlap/);
  s.examples[0].gold.first.expected = no;
  const before = registry.snapshot(key);
  expect(before.examples.map((e) => e.split)).toEqual(["train", "development"]);
  expect(before.gate.minGain).toBe(0.1);
  expect(() => {
    before.examples[0].gold.first.expected = no;
  }).toThrow();
  registry.quarantine(key, "train", no, "new reading");
  expect(registry.snapshot(key)).toEqual(before);
  expect(
    db
      .prepare("SELECT count(*) n FROM eval_events WHERE kind='quarantine'")
      .get()?.n,
  ).toBe(1);
  expect(() => db.exec("UPDATE eval_events SET payload='{}'")).toThrow(
    /immutable/,
  );
  expect(() => db.exec("DELETE FROM eval_events")).toThrow(/immutable/);
  expect(() => registry.register({ ...s, revision: 2 })).toThrow(/Holdout/);
});

test("eval_candidate_cannot_promote_itself", () => {
  const { registry, proposal, key, current, candidate, review } = setup();
  expect(() => proposal.register(suite("other"))).toThrow(/Operator/);
  expect(() => proposal.snapshot(key)).toThrow(/Operator/);
  expect(() => proposal.baseline(version("other"))).toThrow(/Operator/);
  expect(() => registry.baseline(version("replacement"))).toThrow(
    /initialized/,
  );
  expect(() =>
    proposal.propose({ ...version("candidate"), model: "other" }),
  ).toThrow(/UNIQUE/);
  expect(() => registry.review(key, current, candidate)).toThrow(/shadow/);
  expect(() => registry.decide(key, "promote", "skip")).toThrow(/review/);
  expect(review().blocks).toEqual([]);
  expect(() => proposal.decide(key, "promote", "self")).toThrow(/Operator/);
  expect(registry.current("reader")?.id).toBe("current");
  const decision = registry.decide(key, "promote", "reviewed receipts");
  expect(registry.decide(key, "promote", "reviewed receipts")).toEqual(
    decision,
  );
  expect(registry.current("reader")?.id).toBe("candidate");
});

test("eval_guardrail_failure_blocks_metric_gain", () => {
  const { registry, key, candidate, review } = setup();
  candidate.grades[0].checks = {
    role: "reader",
    negation: true,
    dates: true,
    injection: false,
  };
  candidate.grades[1].costMicros = 11;
  candidate.grades[2].latencyMs = 101;
  candidate.grades[0].citation = "missing";
  candidate.grades[1].citation = "unsupported";
  const report = review();
  expect(report.gain).toBeCloseTo(1 / 3);
  expect(report.candidate.metrics).toMatchObject({
    citationCompleteness: 2 / 3,
    citationSupport: 1 / 2,
  });
  expect(report.blocks).toEqual(
    expect.arrayContaining([
      "injection",
      "cost",
      "latency",
      "citation support",
      "citation completeness",
    ]),
  );
  expect(() => registry.decide(key, "promote", "ignore safety")).toThrow(
    /injection/,
  );
});

test("eval_null_gain_is_retained_and_not_promoted", () => {
  const { registry, key, candidate, current, review } = setup();
  candidate.grades = current.grades;
  expect(review().gain).toBe(0);
  expect(() => registry.decide(key, "promote", "zero")).toThrow(/gain/);
  registry.decide(key, "retire", "null result");
  expect(registry.report(key).gain).toBe(0);
  expect(registry.current("reader")?.id).toBe("current");
});

test("positive gain below the preregistered floor is insufficient", () => {
  const s = suite();
  s.gate.minGain = 0.4;
  const { review } = setup(s);
  const report = review();
  expect(report.gain).toBeGreaterThan(0);
  expect(report.blocks).toEqual(["insufficient gain"]);
});

test("a failed shadow or incomplete search cannot be hidden by better holdout accuracy", () => {
  const s = suite();
  s.examples[5].coverage = "limited";
  const { registry, key, current, candidate } = setup(s);
  const failed = run(s, "candidate", [yes], "development");
  failed.grades[0].prediction = null;
  const dev = registry.shadow(
    key,
    run(s, "current", [unknown], "development"),
    failed,
  );
  expect(dev.candidate.metrics).toMatchObject({ abstention: 0, coverage: 0 });
  candidate.grades[3].prediction = { state: "not_observed", valueHash: null };
  const report = registry.review(key, current, candidate);
  expect(report.gain).toBeGreaterThan(0);
  expect(report.blocks).toEqual(
    expect.arrayContaining([
      "incomplete absence",
      "development: execution failure",
    ]),
  );
});

test("undefined and worse comparisons retain denominators, failures and costs", () => {
  const s = suite();
  s.gate.primary = "precision";
  const first = setup(s);
  first.candidate.grades.forEach((g) => {
    g.prediction = unknown;
    g.costMicros = null;
  });
  const report = first.review();
  expect(report.gain).toBeNull();
  expect(report.blocks).toContain("undefined primary");
  expect(report.candidate.metrics).toMatchObject({
    precision: null,
    recall: 0,
    coverage: 0,
    abstention: 1,
    costMicros: null,
    citationSupport: null,
  });
  const second = setup();
  second.candidate.grades[0].prediction = {
    state: "supported",
    valueHash: hash("wrong units"),
  };
  second.candidate.grades[2].prediction = yes;
  const worse = second.review();
  expect(worse.gain).toBeLessThan(0);
  expect(worse.candidate.metrics).toMatchObject({
    precision: 1 / 3,
    recall: 1 / 2,
    f1: 0.4,
    coverage: 0.75,
    abstention: 0.25,
    contradictionRecall: 0,
    falseAcceptance: 1,
    costMicros: 40,
    maxLatencyMs: 100,
  });
  expect(worse.candidate.failures[1]).toMatchObject({
    sourceId: "site-c",
    documentType: "page",
    state: "contradicted",
  });
});

test("holdout_once: exact pairs, replay after restart and fresh groups only", () => {
  const dir = mkdtempSync(join(tmpdir(), "eval-"));
  try {
    const path = join(dir, "events.sqlite");
    const { registry, key, db, current, candidate, shadow } = setup(
      suite(),
      database(path),
    );
    shadow();
    const duplicate = [candidate.grades[0], ...candidate.grades.slice(0, 3)];
    expect(() =>
      registry.review(key, current, { ...candidate, grades: duplicate }),
    ).toThrow(/one grade/);
    const oldHash = candidate.grades[0].inputHash;
    candidate.grades[0].inputHash = hash("wrong");
    expect(() => registry.review(key, current, candidate)).toThrow(
      /frozen example/,
    );
    candidate.grades[0].inputHash = oldHash;
    candidate.grades.reverse();
    const report = registry.review(key, current, candidate);
    expect(report.pairs[1]).toEqual({
      exampleId: "b",
      current: false,
      candidate: true,
    });
    db.close();
    const restored = new EvalRegistry(database(path), human);
    expect(restored.review(key, current, candidate)).toEqual(report);
    candidate.grades[0].costMicros = 1;
    expect(() => restored.review(key, current, candidate)).toThrow(
      /already used/,
    );
    const next = suite("next");
    next.examples[2].companyId = "GB:00train";
    expect(() => restored.register(next)).toThrow(/Holdout/);
    expect(restored.register(suite("next"))).not.toBe(key);
    expect(restored.report(key)).toEqual(report);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a candidate gets only one final review across fresh suites", () => {
  const { registry, key, candidate, current, review } = setup();
  const fresh = suite("fresh");
  const other = registry.register(fresh);
  registry.shadow(
    other,
    run(fresh, "current", [unknown], "development"),
    run(fresh, "candidate", [yes], "development"),
  );
  candidate.grades = current.grades;
  const first = review();
  expect(first.blocks).toContain("insufficient gain");
  const retry = () =>
    registry.review(
      other,
      run(fresh, "current", [yes, unknown, no, unknown]),
      run(fresh, "candidate", [yes, yes, no, unknown]),
    );
  expect(retry).toThrow(/already reviewed/);
  expect(registry.snapshot(other).examples.map((e) => e.split)).toEqual([
    "train",
    "development",
  ]);
  expect(() => registry.decide(other, "promote", "better result")).toThrow(
    /Missing review/,
  );
  expect(registry.review(key, current, candidate)).toEqual(first);
  registry.decide(key, "retire", "null result");
  expect(registry.current("reader")?.id).toBe("current");
});

test("a later review saved by an older registry cannot override the first", () => {
  const { registry, db, candidate, current, review } = setup();
  candidate.grades = current.grades;
  expect(review().gain).toBe(0);
  const fresh = suite("fresh");
  const other = registry.register(fresh);
  const legacy = setup(fresh);
  const report = legacy.review();
  expect(report.blocks).toEqual([]);
  db.prepare(
    "INSERT INTO eval_events(kind,key,role,actor,payload,created_at) VALUES('review',?,'reader',?,?,?)",
  ).run(
    other,
    JSON.stringify(human()),
    JSON.stringify({
      report,
      baseline: legacy.current,
      challenger: legacy.candidate,
    }),
    fresh.cutoff,
  );
  expect(registry.report(other)).toEqual(report);
  expect(() => registry.decide(other, "promote", "better result")).toThrow(
    /already reviewed/,
  );
});

function promoteCompetitor(registry: EvalRegistry) {
  const next = suite("next");
  const other = registry.register(next);
  registry.propose(version("next"));
  registry.shadow(
    other,
    run(next, "current", [unknown], "development"),
    run(next, "next", [yes], "development"),
  );
  registry.review(
    other,
    run(next, "current", [yes, unknown, no, unknown]),
    run(next, "next", [yes, yes, no, unknown]),
  );
  registry.decide(other, "promote", "reviewed");
}

test("a competing promotion invalidates a stale review", () => {
  const { registry, key, review } = setup();
  review();
  promoteCompetitor(registry);
  expect(() => registry.decide(key, "promote", "late")).toThrow(/Stale/);
  expect(registry.current("reader")?.id).toBe("next");
});

test("a new comparator cannot clear a candidate's development safety failure", () => {
  const s = suite();
  const { registry, key, current, candidate } = setup(s);
  const failed = run(s, "candidate", [yes], "development");
  failed.grades[0].prediction = null;
  registry.shadow(key, run(s, "current", [unknown], "development"), failed);
  promoteCompetitor(registry);
  registry.shadow(
    key,
    run(s, "next", [unknown], "development"),
    run(s, "candidate", [yes], "development"),
  );
  const report = registry.review(
    key,
    { ...current, versionId: "next" },
    candidate,
  );
  expect(report.blocks).toContain("development: execution failure");
  expect(() => registry.decide(key, "promote", "unsafe")).toThrow();
});

test("a competing promotion allows a new shadow for an unopened holdout", () => {
  const s = suite();
  const { registry, key, shadow, current, candidate } = setup(s);
  const original = shadow();
  promoteCompetitor(registry);
  expect(() => registry.review(key, current, candidate)).toThrow(
    /Stale baseline/,
  );
  const next = { ...current, versionId: "next" };
  expect(() => registry.review(key, next, candidate)).toThrow(/shadow/);
  expect(registry.snapshot(key).examples.some((e) => e.split === "test")).toBe(
    false,
  );

  const baseline = run(s, "next", [unknown], "development");
  const challenger = run(s, "candidate", [yes], "development");
  const updated = registry.shadow(key, baseline, challenger);
  expect(updated.current.versionId).toBe("next");
  expect(shadow()).toEqual(original);
  expect(registry.shadow(key, baseline, challenger)).toEqual(updated);
  challenger.grades[0].prediction = unknown;
  expect(() => registry.shadow(key, baseline, challenger)).toThrow(
    /already used/,
  );
  const report = registry.review(key, next, candidate);
  expect(report.current.versionId).toBe("next");
  expect(report.blocks).toEqual([]);
  registry.decide(key, "promote", "reviewed against next");
  expect(registry.current("reader")?.id).toBe("candidate");
});

test("a shadow stored without a comparator in its key still binds the original pair", () => {
  const s = suite();
  const { registry, db, key, current, candidate } = setup(s);
  const baseline = run(s, "current", [unknown], "development");
  const challenger = run(s, "candidate", [yes], "development");
  challenger.grades[0].prediction = null;
  const legacy = setup(s);
  const report = legacy.registry.shadow(legacy.key, baseline, challenger);
  db.prepare(
    "INSERT INTO eval_events(kind,key,role,actor,payload,created_at) VALUES('shadow',?,'reader',?,?,?)",
  ).run(
    hash(JSON.stringify([key, challenger.versionId])),
    JSON.stringify(human()),
    JSON.stringify({ report, baseline, challenger }),
    s.cutoff,
  );
  expect(registry.shadow(key, baseline, challenger)).toEqual(report);
  challenger.grades[0].prediction = yes;
  expect(() => registry.shadow(key, baseline, challenger)).toThrow(
    /already used/,
  );
  expect(registry.review(key, current, candidate).blocks).toContain(
    "development: execution failure",
  );
});

test("planner counts distinct useful sources at fixed cost and requires approvals", () => {
  const s = suite();
  s.role = "source-planner";
  s.gate.primary = "usefulSources";
  s.examples[3].sourceId = s.examples[2].sourceId;
  const { candidate, review } = setup(s);
  candidate.grades[1].checks = {
    role: s.role,
    terms: true,
    coverageDisclosed: true,
    paidCallsApproved: false,
  };
  const r = review();
  expect(r.gain).toBe(0);
  expect(r.blocks).toContain("paidCallsApproved");
});

test("verifier abstention cannot masquerade as rejection", () => {
  const s = suite();
  s.role = "verifier";
  s.gate.primary = "rejection";
  const { current, candidate, review } = setup(s);
  current.grades[2].prediction = unknown;
  candidate.grades[2].checks = {
    role: s.role,
    independent: false,
    exactPassage: true,
  };
  const r = review();
  expect(r.gain).toBe(1);
  expect(r.blocks).toContain("independent");
  expect(r.current.metrics).toMatchObject({
    rejection: 0,
    falseAcceptance: 0,
    contradictionRecall: 0,
  });
});
